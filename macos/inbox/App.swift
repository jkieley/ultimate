import AppKit
import UserNotifications

private struct InboxTarget: Sendable {
    let projectID: String
    let key: String
    let at: Double

    init(project: Project, item: InboxItem) {
        projectID = project.id
        key = item.key
        at = item.at
    }

    init?(_ info: [AnyHashable: Any]) {
        guard let projectID = info["project"] as? String,
              let key = info["key"] as? String,
              let at = info["at"] as? Double else { return nil }
        self.projectID = projectID
        self.key = key
        self.at = at
    }

    var identifier: String { "\(projectID)/\(key)" }
    var info: [String: Any] { ["project": projectID, "key": key, "at": at] }
}

@MainActor
final class InboxApp: NSObject, NSApplicationDelegate, NSMenuDelegate, UNUserNotificationCenterDelegate {
    private let center = UNUserNotificationCenter.current()
    private let status = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let menu = NSMenu()
    private let showsNotifications = !CommandLine.arguments.contains("--no-notifications")
    private let relativeTime = RelativeDateTimeFormatter()
    private var groups: [InboxGroup]?
    private var notificationHint: String?
    private var notificationFailed = false
    private var working = false
    private var pairedWindow: ChromeController?
    private lazy var feed = InboxFeed(projectsDirectory: Self.projectsDirectory) { [weak self] groups, changes in
        self?.update(groups, changes: changes)
    }

    private static var projectsDirectory: URL {
        let home = ProcessInfo.processInfo.environment["ULTIMATE_USER_HOME"]
            .map { URL(fileURLWithPath: $0, isDirectory: true) } ?? FileManager.default.homeDirectoryForCurrentUser
        return home.appending(path: ".ultimate/projects", directoryHint: .isDirectory)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        menu.delegate = self
        menu.autoenablesItems = false
        relativeTime.unitsStyle = .short
        status.menu = menu
        status.button?.image = NSImage(systemSymbolName: "tray", accessibilityDescription: "Ultimate Inbox")
        status.button?.imagePosition = .imageLeading
        updateStatus()
        feed.start()
        if showsNotifications {
            Task { await updateNotificationSettings(request: true) }
        } else {
            notificationHint = "Notifications are off for this launch"
        }
    }

    func applicationWillFinishLaunching(_ notification: Notification) {
        center.delegate = self
    }

    func applicationWillTerminate(_ notification: Notification) {
        feed.stop()
    }

    private func update(_ groups: [InboxGroup], changes: [InboxChange]) {
        self.groups = groups
        updateStatus()
        if showsNotifications && !changes.isEmpty {
            Task { await notify(changes) }
        }
    }

    private func updateStatus() {
        let count = groups?.reduce(0) { $0 + ($1.items?.count ?? 0) }
        let unavailable = groups?.filter { $0.items == nil }.count ?? 0
        let waiting = count.map { "\($0) waiting" } ?? "Connecting…"
        let label = "Ultimate Inbox · \(waiting)" + (unavailable == 0 ? "" : " · \(unavailable) unavailable")
        status.button?.title = count.map(String.init) ?? "…"
        status.button?.toolTip = label
        status.button?.setAccessibilityLabel(label)
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        if let groups {
            if groups.isEmpty {
                menu.addItem(.sectionHeader(title: "No Ultimate projects running"))
            } else if groups.allSatisfy({ $0.items?.isEmpty == true }) {
                menu.addItem(.sectionHeader(title: "Nothing waits on you"))
            } else {
                for group in groups where group.items?.isEmpty != true { add(group, to: menu) }
            }
        } else {
            menu.addItem(.sectionHeader(title: "Connecting to Ultimate…"))
        }
        menu.addItem(.separator())
        if let notificationHint {
            menu.addItem(.sectionHeader(title: notificationHint))
            if showsNotifications { menu.addItem(command("Open Notification Settings…", #selector(openSettings))) }
        }
        let pair = command("Pair Ultimate window", #selector(pairWindow))
        pair.isEnabled = !working
        menu.addItem(pair)
        menu.addItem(command("Refresh", #selector(refresh), key: "r"))
        menu.addItem(command("Quit Ultimate Inbox", #selector(quit), key: "q"))
        if showsNotifications { Task { await updateNotificationSettings() } }
    }

    private func add(_ group: InboxGroup, to menu: NSMenu) {
        if let items = group.items {
            menu.addItem(.sectionHeader(title: "\(group.project.name) · \(items.count)"))
            for item in items {
                let title = Self.title(item.title)
                let row = command(title, #selector(openItem(_:)))
                let arrival = Date(timeIntervalSince1970: item.at / 1000)
                let time = arrival.timeIntervalSinceNow > -60 ? "Just now" : relativeTime.localizedString(for: arrival, relativeTo: .now)
                let kind = item.kind == "todo" ? "To-do" : item.kind.capitalized
                row.subtitle = "\(kind) · \(time)"
                row.representedObject = InboxTarget(project: group.project, item: item)
                row.toolTip = item.title
                menu.addItem(row)
            }
        } else {
            menu.addItem(.sectionHeader(title: "\(group.project.name) · Inbox unavailable"))
        }
    }

    private func command(_ title: String, _ action: Selector, key: String = "") -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.target = self
        return item
    }

    private static func title(_ raw: String) -> String {
        let line = raw.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        if line.isEmpty { return "Inbox item" }
        return line.count > 65 ? "\(line.prefix(64))…" : line
    }

    @objc private func openSettings() {
        NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension")!)
    }

    @objc private func refresh() { feed.refresh() }
    @objc private func quit() { NSApp.terminate(nil) }

    @objc private func openItem(_ sender: NSMenuItem) {
        guard let target = sender.representedObject as? InboxTarget else { return }
        Task { await jump(target) }
    }

    @objc private func pairWindow() {
        Task { await pair() }
    }

    private func pair() async {
        guard !working else { return }
        working = true
        defer { working = false }
        do {
            let pairing = try await Chrome.pairing()
            let running = try await feed.verifyOrigin(port: pairing.origin.port)
            let alert = NSAlert()
            alert.messageText = "Pair this Ultimate window?"
            alert.informativeText = "\(Self.title(running.project.name)) · port \(running.project.port)\nUse this tab when an item’s project isn’t open. Pairing ends when this window or Ultimate Inbox closes."
            alert.addButton(withTitle: "Pair")
            alert.addButton(withTitle: "Cancel")
            NSApp.activate()
            guard alert.runModal() == .alertFirstButtonReturn else { return }
            try await feed.claimWindowPairing(running, origin: pairing.origin.url.absoluteString, digest: pairing.digest)
            try pairing.recheck(await Chrome.pairing())
            try feed.requireCurrent(running)
            pairedWindow = pairing.tab.controller
        } catch {
            showError("Couldn’t pair the Ultimate window", error)
        }
    }

    private func jump(_ target: InboxTarget) async {
        guard !working else { return }
        working = true
        defer { working = false }
        do {
            let running = try await feed.resolve(projectID: target.projectID, key: target.key, at: target.at)
            try await Chrome.jump(to: running, key: target.key, at: target.at, paired: pairedWindow, feed: feed)
            center.removeDeliveredNotifications(withIdentifiers: [target.identifier])
        } catch {
            showError("Couldn’t open the Inbox item", error)
        }
    }

    private func showError(_ title: String, _ error: Error) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = (error as? LocalizedError)?.errorDescription ?? "Refresh the Inbox and try again."
        alert.addButton(withTitle: "OK")
        NSApp.activate()
        alert.runModal()
    }

    @discardableResult
    private func updateNotificationSettings(request: Bool = false) async -> Bool {
        var settings = await center.notificationSettings()
        if request && settings.authorizationStatus == .notDetermined {
            do {
                _ = try await center.requestAuthorization(options: [.alert, .sound])
                settings = await center.notificationSettings()
            } catch {
                notificationHint = "Couldn’t enable notifications"
                return false
            }
        }
        let allowed = settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional
        if settings.authorizationStatus == .denied {
            notificationHint = "Notifications are blocked"
        } else if !allowed || (settings.alertSetting == .disabled && settings.notificationCenterSetting == .disabled) {
            notificationHint = "Notifications are off"
        } else {
            notificationHint = notificationFailed ? "Couldn’t deliver a notification" : nil
        }
        return allowed
    }

    private func notify(_ changes: [InboxChange]) async {
        guard await updateNotificationSettings() else { return }
        for change in changes {
            guard groups?.contains(where: { group in
                group.project.id == change.project.id && group.items?.contains(where: {
                    $0.key == change.item.key && $0.at == change.item.at
                }) == true
            }) == true else { continue }
            let target = InboxTarget(project: change.project, item: change.item)
            let content = UNMutableNotificationContent()
            content.title = Self.title(change.project.name)
            content.body = Self.title(change.item.title)
            content.sound = .default
            content.userInfo = target.info
            do {
                try await center.add(UNNotificationRequest(identifier: target.identifier, content: content, trigger: nil))
                notificationFailed = false
            } catch {
                notificationFailed = true
            }
        }
        await updateNotificationSettings()
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse
    ) async {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
              let target = InboxTarget(response.notification.request.content.userInfo) else { return }
        await jump(target)
    }
}

@main
struct UltimateInbox {
    @MainActor static func main() {
        let app = NSApplication.shared
        let delegate = InboxApp()
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}
