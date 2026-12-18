import AppKit
import Carbon

@MainActor
enum Chrome {
    private static let bundleID = "com.google.Chrome"

    static func jump(
        port: Int, key: String, openInstalledApp: @MainActor (String) async throws -> Void
    ) async throws {
        guard let origin = ChromeOrigin("http://ultimate.localhost:\(port)", port: port) else {
            throw ChromeError.invalidPort
        }
        let workspace = NSWorkspace.shared
        let shims = workspace.runningApplications.compactMap { app -> (NSRunningApplication, ChromeOrigin)? in
            guard let id = app.bundleIdentifier, id.hasPrefix("\(bundleID).app."),
                  let url = app.bundleURL, let bundle = Bundle(url: url),
                  let executable = app.executableURL?.standardizedFileURL,
                  executable == url.appendingPathComponent("Contents/MacOS/app_mode_loader").standardizedFileURL,
                  bundle.object(forInfoDictionaryKey: "CrBundleIdentifier") as? String == bundleID,
                  let appID = bundle.object(forInfoDictionaryKey: "CrAppModeShortcutID") as? String,
                  appID.utf8.count == 32, appID.utf8.allSatisfy({ (97...112).contains($0) }),
                  id == "\(bundleID).app.\(appID)" || id.hasSuffix("-\(appID)"),
                  let shortcut = bundle.object(forInfoDictionaryKey: "CrAppModeShortcutURL") as? String,
                  let origin = ChromeOrigin(shortcut, port: port) else { return nil }
            return (app, origin)
        }.sorted { a, b in
            if a.0.isActive != b.0.isActive { return a.0.isActive }
            if a.1.isUltimateHost != b.1.isUltimateHost { return a.1.isUltimateHost }
            return a.0.processIdentifier < b.0.processIdentifier
        }
        if let (app, origin) = shims.first {
            guard !app.isTerminated, app.isActive || app.activate() else { throw ChromeError.cannotActivate }
            try await openInstalledApp(origin.url.absoluteString)
            return
        }

        for app in NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
            where app.activationPolicy == .regular {
            let pid = app.processIdentifier
            let found = try await Task.detached(priority: .userInitiated) {
                try ChromeEvents(pid: pid).jump(port: port, key: key)
            }.value
            if found {
                guard app.isActive || app.activate() else { throw ChromeError.cannotActivate }
                return
            }
        }

        guard let chrome = workspace.urlForApplication(withBundleIdentifier: bundleID) else {
            throw ChromeError.notInstalled
        }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = true
        let url = try origin.inboxURL(key: key)
        do {
            _ = try await workspace.open([url], withApplicationAt: chrome, configuration: configuration)
        } catch {
            throw ChromeError.cannotOpen
        }
    }
}

struct ChromeOrigin {
    let url: URL
    let isUltimateHost: Bool

    init?(_ tabURL: String, port: Int) {
        guard (1...65_535).contains(port),
              let components = URLComponents(string: tabURL),
              components.scheme?.lowercased() == "http",
              let host = components.host?.lowercased(),
              ["ultimate.localhost", "127.0.0.1", "localhost", "[::1]"].contains(host),
              let separator = tabURL.range(of: "://"),
              (components.port ?? 80) == port else { return nil }
        let authority = host + (components.port.map { ":\($0)" } ?? "")
        let origin = port == 80 ? "http://\(host)" : "http://\(authority)"
        guard tabURL[separator.upperBound...].prefix(while: { !"/?#".contains($0) }).lowercased() == authority,
              let url = URL(string: origin) else { return nil }
        self.url = url
        self.isUltimateHost = host == "ultimate.localhost"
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

private enum ChromeError: LocalizedError {
    case invalidPort, notInstalled, automationDenied, invalidReply, tabChanged, cannotActivate, cannotOpen
    case script(Int)

    var errorDescription: String? {
        switch self {
        case .invalidPort: "The Ultimate project has an invalid port. Restart Ultimate for this project and try again."
        case .notInstalled: "Google Chrome was not found. Install Google Chrome to open the Ultimate Inbox."
        case .automationDenied: "Ultimate Inbox cannot control Google Chrome. Allow Google Chrome under Ultimate Inbox in System Settings → Privacy & Security → Automation, then try again."
        case .invalidReply: "Google Chrome did not return its windows or tabs. Open the project in Chrome and try again."
        case .tabChanged: "The matching Chrome tab changed while opening the Inbox. Try again."
        case .cannotActivate: "The matching Chrome window could not be brought forward. Open the window manually and try again."
        case .cannotOpen: "The Ultimate Inbox could not be opened in Google Chrome. Open the project in Chrome and try again."
        case .script(let code): "Google Chrome could not open the Ultimate Inbox (Apple Event error \(code)). Open the project in Chrome and try again."
        }
    }
}

private typealias Descriptor = NSAppleEventDescriptor

private struct ChromeEvents {
    let target: Descriptor

    init(pid: pid_t) throws {
        target = Descriptor(processIdentifier: pid)
        let permission = AEDeterminePermissionToAutomateTarget(target.aeDesc, typeWildCard, typeWildCard, true)
        guard permission == noErr else { throw Self.error(Int(permission)) }
    }

    func jump(port: Int, key: String) throws -> Bool {
        let urlCode = code("URL ")
        for window in try elements(cWindow, in: .null()) {
            for tab in try elements(code("CrTb"), in: window) {
                guard let url = try tabURL(urlCode, of: tab), let origin = ChromeOrigin(url, port: port) else { continue }
                guard try tabURL(urlCode, of: tab) == url else { throw ChromeError.tabChanged }
                let active = try property(code("acTa"), of: window)
                guard let tabID = try get(code("ID  "), of: tab).stringValue else {
                    throw ChromeError.invalidReply
                }
                if try get(code("ID  "), of: active).stringValue != tabID {
                    try set(active, to: tab)
                    guard try get(code("ID  "), of: active).stringValue == tabID else { throw ChromeError.tabChanged }
                }
                if try get(code("pmnd"), of: window).booleanValue {
                    try set(property(code("pmnd"), of: window), to: Descriptor(boolean: false))
                }
                try set(property(code("pidx"), of: window), to: Descriptor(int32: 1))
                guard try tabURL(urlCode, of: tab) == url else { throw ChromeError.tabChanged }
                let link = try origin.inboxURL(key: key)
                try set(property(urlCode, of: tab), to: Descriptor(string: link.absoluteString))
                return true
            }
        }
        return false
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

    private func tabURL(_ code: DescType, of tab: Descriptor) throws -> String? {
        let url = try get(code, of: tab)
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
