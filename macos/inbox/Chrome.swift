import AppKit
import Carbon
import CryptoKit
import Darwin

@MainActor
enum Chrome {
    static func pairing() async throws -> ChromePairing {
        let pairing = try ChromeTargets.pairing(await scan())
        try await Task.detached { try pairing.origin.requireRegisteredListener() }.value
        return pairing
    }

    static func jump(
        to target: RunningProject, key: String, at: Double, paired: ChromeController?, feed: InboxFeed
    ) async throws {
        let jump = try ChromeTargets.jump(to: target.project, paired: paired, tabs: await scan())
        let source: RunningProject?
        if jump.usesPairing {
            source = try await feed.verifyOrigin(port: jump.origin.port)
            let refreshed = try await feed.resolve(projectID: target.project.id, key: key, at: at)
            guard refreshed == target else { throw InboxLookupError.unavailable }
            try ChromeTargets.recheck(jump, to: target.project, paired: paired, tabs: await scan())
        } else {
            source = nil
        }
        let link = try jump.link(to: target.project, key: key).absoluteString
        let directory = feed.projectsDirectory
        let checkRegistration: @Sendable () throws -> Void = {
            let projects = RunningProject.discover(in: directory)
            try target.requireCurrent(in: projects)
            try source?.requireCurrent(in: projects)
            try jump.origin.requireRegisteredListener()
        }
        let process = jump.tab.controller.process
        try await Task.detached(priority: .userInitiated) {
            try ChromeEvents(process).focus(jump, checkRegistration: checkRegistration)
        }.value
        let app = try process.application()
        guard app.isActive || app.activate() else { throw ChromeError.cannotActivate }
        try await Task.detached(priority: .userInitiated) {
            try ChromeTargets.recheck(jump, to: target.project, paired: paired, tabs: snapshot())
            try ChromeEvents(process).navigate(jump.tab, to: link, checkRegistration: checkRegistration)
        }.value
    }

    private static func scan() async throws -> [ChromeTab] {
        guard NSWorkspace.shared.urlForApplication(withBundleIdentifier: ChromeProcess.bundleID) != nil else {
            throw ChromeError.notInstalled
        }
        return try await Task.detached(priority: .userInitiated) { try snapshot() }.value
    }

    private nonisolated static func snapshot() throws -> [ChromeTab] {
        let processes = try ChromeProcess.running()
        let tabs = try processes.flatMap { try ChromeEvents($0).tabs() }
        guard try ChromeProcess.running() == processes else { throw ChromeError.tabChanged }
        return tabs
    }
}

struct ChromeProcess: Hashable, Sendable {
    static let bundleID = "com.google.Chrome"

    let pid: pid_t
    let startedAt: UInt64

    static func running() throws -> Set<Self> {
        let apps = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
            .filter { $0.activationPolicy == .regular && !$0.isTerminated }
        let processes = try apps.map { try identify($0.processIdentifier) }
        guard Set(processes.map(\.pid)).count == processes.count else { throw ChromeError.invalidReply }
        return Set(processes)
    }

    static func identify(_ pid: pid_t) throws -> Self {
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard pid > 0, proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size,
              info.pbi_pid == UInt32(pid), info.pbi_start_tvsec > 0 else { throw ChromeError.tabChanged }
        return Self(pid: pid, startedAt: info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec)
    }

    func application() throws -> NSRunningApplication {
        guard let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated,
              app.bundleIdentifier == Self.bundleID, app.activationPolicy == .regular,
              try Self.identify(pid) == self else { throw ChromeError.tabChanged }
        return app
    }
}

struct ChromeController: Equatable, Sendable {
    let process: ChromeProcess
    let windowID: String
    let tabID: String
}

struct ChromeTab: Sendable {
    let controller: ChromeController
    let url: String
    let isActive: Bool

    var origin: ChromeOrigin? { ChromeOrigin(url) }

    func samePage(as other: Self) -> Bool {
        controller == other.controller && url.utf8.elementsEqual(other.url.utf8)
    }
}

struct ChromePairing: Sendable {
    let tab: ChromeTab
    let origin: ChromeOrigin
    let digest: String

    func recheck(_ current: Self) throws {
        guard tab.samePage(as: current.tab) else { throw ChromeError.tabChanged }
    }
}

struct ChromeJump: Sendable {
    let tab: ChromeTab
    let origin: ChromeOrigin
    let usesPairing: Bool

    func link(to project: Project, key: String) throws -> URL {
        if usesPairing {
            guard let destination = ChromeOrigin("http://127.0.0.1:\(project.port)") else {
                throw ChromeError.invalidPort
            }
            return try destination.inboxURL(key: key)
        }
        return try origin.inboxURL(key: key)
    }
}

enum ChromeTargets {
    static func pairing(_ tabs: [ChromeTab]) throws -> ChromePairing {
        let prefix = "ultimate-inbox-pair="
        let marked = tabs.compactMap { tab -> (ChromeTab, Substring)? in
            guard let hash = tab.url.firstIndex(of: "#") else { return nil }
            let fragment = tab.url[tab.url.index(after: hash)...]
            guard fragment.hasPrefix(prefix) else { return nil }
            return (tab, fragment.dropFirst(prefix.count))
        }
        guard marked.count <= 1 else { throw ChromeError.multipleMarkers }
        guard let (tab, nonce) = marked.first, tab.isActive, let origin = tab.origin,
              nonce.utf8.count == 48,
              nonce.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
            throw ChromeError.noMarker
        }
        let digest = SHA256.hash(data: Data(nonce.utf8)).map { String(format: "%02x", $0) }.joined()
        return ChromePairing(tab: tab, origin: origin, digest: digest)
    }

    static func jump(to project: Project, paired: ChromeController?, tabs: [ChromeTab]) throws -> ChromeJump {
        let exact = tabs.compactMap { tab -> ChromeJump? in
            guard let origin = tab.origin, origin.port == project.port else { return nil }
            return ChromeJump(tab: tab, origin: origin, usesPairing: false)
        }
        guard exact.count <= 1 else { throw ChromeError.multipleWindows(project.name, project.port, exact.count) }
        if let exact = exact.first { return exact }
        if let paired {
            let matches = tabs.filter { $0.controller == paired }
            guard matches.count == 1, let tab = matches.first, tab.isActive, let origin = tab.origin else {
                throw ChromeError.pairedTabUnavailable
            }
            return ChromeJump(tab: tab, origin: origin, usesPairing: true)
        }
        throw ChromeError.noWindow(project.name, project.port)
    }

    static func recheck(
        _ jump: ChromeJump, to project: Project, paired: ChromeController?, tabs: [ChromeTab]
    ) throws {
        let current = try self.jump(to: project, paired: paired, tabs: tabs)
        guard current.usesPairing == jump.usesPairing, jump.tab.samePage(as: current.tab) else { throw ChromeError.tabChanged }
    }
}

struct ChromeOrigin: Sendable {
    let port: Int
    let url: URL

    init?(_ tabURL: String) {
        guard let components = URLComponents(string: tabURL),
              components.scheme?.lowercased() == "http",
              let host = components.host?.lowercased(),
              ["ultimate.localhost", "127.0.0.1", "localhost", "[::1]"].contains(host),
              let separator = tabURL.range(of: "://") else { return nil }
        let port = components.port ?? 80
        let authority = host + (components.port.map { ":\($0)" } ?? "")
        guard (1...65_535).contains(port),
              tabURL[separator.upperBound...].prefix(while: { !"/?#".contains($0) }).lowercased() == authority,
              let url = URL(string: port == 80 ? "http://\(host)" : "http://\(authority)") else {
            return nil
        }
        self.port = port
        self.url = url
    }

    func requireRegisteredListener() throws {
        if url.host() == "127.0.0.1" { return }
        guard url.host() != "::1", ipv6LoopbackRefused(port: port) else {
            throw InboxLookupError.unusableOrigin
        }
    }

    private func ipv6LoopbackRefused(port: Int) -> Bool {
        let socket = Darwin.socket(AF_INET6, SOCK_STREAM, IPPROTO_TCP)
        guard socket >= 0 else { return false }
        defer { _ = close(socket) }
        guard fcntl(socket, F_SETFL, O_NONBLOCK) == 0 else { return false }
        var address = sockaddr_in6()
        address.sin6_len = UInt8(MemoryLayout<sockaddr_in6>.size)
        address.sin6_family = sa_family_t(AF_INET6)
        address.sin6_port = UInt16(port).bigEndian
        address.sin6_addr = in6addr_loopback
        let connected = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                connect(socket, $0, socklen_t(MemoryLayout<sockaddr_in6>.size))
            }
        }
        guard connected != 0 else { return false }
        if errno == ECONNREFUSED { return true }
        guard errno == EINPROGRESS else { return false }
        var pending = pollfd(fd: socket, events: Int16(POLLOUT), revents: 0)
        var error: Int32 = 0
        var size = socklen_t(MemoryLayout<Int32>.size)
        return poll(&pending, 1, 100) == 1 &&
            getsockopt(socket, SOL_SOCKET, SO_ERROR, &error, &size) == 0 && error == ECONNREFUSED
    }

    func inboxURL(key: String) throws -> URL {
        guard var link = URLComponents(url: url, resolvingAgainstBaseURL: false) else { throw ChromeError.cannotOpen }
        link.path = "/"
        link.queryItems = [URLQueryItem(name: "inbox", value: key)]
        link.percentEncodedQuery = link.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        guard let url = link.url else { throw ChromeError.cannotOpen }
        return url
    }
}

enum ChromeError: LocalizedError {
    case invalidPort, notInstalled, automationDenied, invalidReply, tabChanged, cannotActivate, cannotOpen
    case noMarker, multipleMarkers, pairedTabUnavailable
    case script(Int)
    case noWindow(String, Int)
    case multipleWindows(String, Int, Int)

    var errorDescription: String? {
        switch self {
        case .invalidPort: "The Ultimate project has an invalid port. Restart Ultimate for this project and try again."
        case .notInstalled: "Google Chrome was not found. Install Google Chrome to open the Ultimate Inbox."
        case .automationDenied: "Ultimate Inbox cannot control Google Chrome. Allow Google Chrome under Ultimate Inbox in System Settings → Privacy & Security → Automation, then try again."
        case .invalidReply: "Google Chrome did not return its windows or tabs. Open the project in Chrome and try again."
        case .tabChanged: "Chrome changed while checking for an Ultimate window. Try again."
        case .noMarker: "Run “Pair this window with native Inbox” in Ultimate and leave that tab active."
        case .multipleMarkers: "More than one Chrome tab is marked. Close the extra marked tabs and try again."
        case .pairedTabUnavailable: "The paired tab isn’t active on a local Ultimate project. Return to it or pair again."
        case .cannotActivate: "The matching Chrome window could not be brought forward. Open the window manually and try again."
        case .cannotOpen: "The Ultimate Inbox could not be opened in Google Chrome. Open the project in Chrome and try again."
        case .script(let code): "Google Chrome could not open the Ultimate Inbox (Apple Event error \(code)). Open the project in Chrome and try again."
        case .noWindow(let project, let port):
            "No Google Chrome window is open for \(project). Open http://ultimate.localhost:\(port) in Google Chrome or pair an Ultimate window, then try again."
        case .multipleWindows(let project, let port, let count):
            "Google Chrome has \(count) windows or tabs open for \(project) on port \(port). Close the extra ones, then try again."
        }
    }
}

private typealias Descriptor = NSAppleEventDescriptor

private struct ChromeEvents {
    let process: ChromeProcess
    let target: Descriptor

    init(_ process: ChromeProcess) throws {
        _ = try process.application()
        self.process = process
        target = Descriptor(processIdentifier: process.pid)
        let permission = AEDeterminePermissionToAutomateTarget(target.aeDesc, typeWildCard, typeWildCard, true)
        guard permission == noErr else { throw Self.error(Int(permission)) }
    }

    func tabs() throws -> [ChromeTab] {
        var windowIDs: Set<String> = []
        var tabs: [ChromeTab] = []
        for window in try elements(cWindow, in: .null()) {
            let windowID = try identifier(of: window)
            guard windowIDs.insert(windowID).inserted else { throw ChromeError.invalidReply }
            let window = try identified(cWindow, windowID, in: .null())
            let elements = try elements(code("CrTb"), in: window)
            if elements.isEmpty { continue }
            let activeID = try identifier(of: property(code("acTa"), of: window))
            var tabIDs: Set<String> = []
            for element in elements {
                let tabID = try identifier(of: element)
                guard tabIDs.insert(tabID).inserted else { throw ChromeError.invalidReply }
                let tab = try identified(code("CrTb"), tabID, in: window)
                guard let url = try tabURL(of: tab) else { continue }
                tabs.append(ChromeTab(
                    controller: ChromeController(process: process, windowID: windowID, tabID: tabID),
                    url: url, isActive: activeID == tabID
                ))
            }
            guard tabIDs.contains(activeID) else { throw ChromeError.tabChanged }
        }
        _ = try process.application()
        return tabs
    }

    func focus(_ jump: ChromeJump, checkRegistration: () throws -> Void) throws {
        let candidate = jump.tab
        let window = try identified(cWindow, candidate.controller.windowID, in: .null())
        let tab = try identified(code("CrTb"), candidate.controller.tabID, in: window)
        let active = try property(code("acTa"), of: window)
        if try identifier(of: active) != candidate.controller.tabID {
            guard !jump.usesPairing else { throw ChromeError.tabChanged }
            try checkRegistration()
            try checkTab(candidate, window: window, tab: tab, requireActive: false)
            try set(active, to: tab)
        }
        try checkRegistration()
        try checkTab(candidate, window: window, tab: tab, requireActive: true)
        try set(property(code("pidx"), of: window), to: Descriptor(int32: 1))
    }

    func navigate(_ candidate: ChromeTab, to link: String, checkRegistration: () throws -> Void) throws {
        let window = try identified(cWindow, candidate.controller.windowID, in: .null())
        let tab = try identified(code("CrTb"), candidate.controller.tabID, in: window)
        try checkRegistration()
        try checkTab(candidate, window: window, tab: tab, requireActive: true)
        try set(property(code("URL "), of: tab), to: Descriptor(string: link))
    }

    private func checkTab(
        _ candidate: ChromeTab, window: Descriptor, tab: Descriptor, requireActive: Bool
    ) throws {
        _ = try process.application()
        guard try identifier(of: window) == candidate.controller.windowID,
              try identifier(of: tab) == candidate.controller.tabID,
              try !requireActive || identifier(of: property(code("acTa"), of: window)) == candidate.controller.tabID,
              let url = try tabURL(of: tab), url.utf8.elementsEqual(candidate.url.utf8) else { throw ChromeError.tabChanged }
    }

    private func identified(_ kind: DescType, _ id: String, in container: Descriptor) throws -> Descriptor {
        try object(kind, in: container, form: UInt32(formUniqueID), key: Descriptor(string: id))
    }

    private func identifier(of element: Descriptor) throws -> String {
        guard let value = try get(code("ID  "), of: element).stringValue, !value.isEmpty else { throw ChromeError.invalidReply }
        return value
    }

    private func elements(_ kind: DescType, in container: Descriptor) throws -> [Descriptor] {
        let ordinal = Descriptor(enumCode: UInt32(kAEAll))
        guard let all = Descriptor(descriptorType: typeAbsoluteOrdinal, data: ordinal.data) else {
            throw ChromeError.invalidReply
        }
        let specifier = try object(kind, in: container, form: UInt32(formAbsolutePosition), key: all)
        let list = try result(for: specifier)
        guard list.descriptorType == typeAEList else { throw ChromeError.invalidReply }
        return try (0..<list.numberOfItems).map { index in
            guard let item = list.atIndex(index + 1), item.descriptorType == typeObjectSpecifier else {
                throw ChromeError.invalidReply
            }
            return item
        }
    }

    private func tabURL(of tab: Descriptor) throws -> String? {
        let url = try get(code("URL "), of: tab)
        if url.descriptorType == typeNull || (url.descriptorType == typeType && url.typeCodeValue == self.code("msng")) {
            return nil
        }
        guard let value = url.stringValue else { throw ChromeError.invalidReply }
        return value
    }

    private func get(_ field: DescType, of container: Descriptor) throws -> Descriptor {
        try result(for: property(field, of: container))
    }

    private func result(for specifier: Descriptor) throws -> Descriptor {
        let reply = try send(kAEGetData, to: specifier)
        guard let value = reply.paramDescriptor(forKeyword: keyDirectObject) else { throw ChromeError.invalidReply }
        return value
    }

    private func set(_ specifier: Descriptor, to value: Descriptor) throws {
        _ = try process.application()
        _ = try send(kAESetData, to: specifier, data: value)
    }

    private func property(_ field: DescType, of container: Descriptor) throws -> Descriptor {
        try object(cProperty, in: container, form: UInt32(formPropertyID), key: Descriptor(typeCode: field))
    }

    private func object(_ kind: DescType, in container: Descriptor, form: DescType, key: Descriptor) throws -> Descriptor {
        let record = Descriptor.record()
        record.setDescriptor(Descriptor(typeCode: kind), forKeyword: UInt32(keyAEDesiredClass))
        record.setDescriptor(container, forKeyword: UInt32(keyAEContainer))
        record.setDescriptor(Descriptor(enumCode: form), forKeyword: UInt32(keyAEKeyForm))
        record.setDescriptor(key, forKeyword: UInt32(keyAEKeyData))
        guard let specifier = record.coerce(toDescriptorType: typeObjectSpecifier) else { throw ChromeError.invalidReply }
        return specifier
    }

    private func send(_ command: AEEventID, to specifier: Descriptor, data: Descriptor? = nil) throws -> Descriptor {
        let event = Descriptor(eventClass: kAECoreSuite, eventID: command, targetDescriptor: target,
                               returnID: AEReturnID(kAutoGenerateReturnID), transactionID: AETransactionID(kAnyTransactionID))
        event.setParam(specifier, forKeyword: keyDirectObject)
        if let data { event.setParam(data, forKeyword: keyAEData) }
        let reply: Descriptor
        do {
            reply = try event.sendEvent(options: [.waitForReply, .neverInteract], timeout: 5)
        } catch {
            throw Self.error((error as NSError).code)
        }
        if let error = reply.paramDescriptor(forKeyword: keyErrorNumber), error.int32Value != 0 {
            throw Self.error(Int(error.int32Value))
        }
        return reply
    }

    private static func error(_ code: Int) -> ChromeError {
        if code == errAEEventNotPermitted || code == errAEEventWouldRequireUserConsent { return .automationDenied }
        return .script(code)
    }

    private func code(_ text: StaticString) -> UInt32 {
        text.withUTF8Buffer { $0.reduce(0) { ($0 << 8) | UInt32($1) } }
    }
}
