import Darwin
import Foundation

@main
struct ChromeTests {
    static func main() throws {
        let port = 4747
        for (page, expectedOrigin) in [
            ("http://ultimate.localhost:4747/?conversation=5#chat", "http://ultimate.localhost:4747"),
            ("http://127.0.0.1:4747/conversation/4?inbox=stale", "http://127.0.0.1:4747"),
            ("HTTP://LOCALHOST:4747/path", "http://localhost:4747"),
            ("http://[::1]:4747/?x=y", "http://[::1]:4747"),
        ] {
            let origin = try expectOrigin(page, port: port)
            precondition(origin.url.absoluteString == expectedOrigin)
            let url = try origin.inboxURL(key: "message:42")
            precondition(url.absoluteString == "\(expectedOrigin)/?inbox=message:42")
        }
        precondition(ChromeOrigin("http://ultimate.localhost/")?.url.absoluteString == "http://ultimate.localhost")
        precondition(ChromeOrigin("http://ultimate.localhost:80/")?.url.absoluteString == "http://ultimate.localhost")
        precondition(ChromeOrigin("https://ultimate.localhost/") == nil)

        for other in [
            "http://ultimate.localhost.evil.example:4747/", "http://other.localhost:4747/",
            "http://127.0.0.10:4747/", "http://127.0.0.1.evil.example:4747/",
            "http://example.org:4747/?next=http://ultimate.localhost:4747",
            "http://ultimate.localhost:4747@evil.example:4747/", "http://evil.example@ultimate.localhost:4747/",
            "http://@ultimate.localhost:4747/", "http://ultimate.localhost:4747\\@evil.example/",
            "http://%75ltimate.localhost:4747/", "http://ultimate.localhost.:4747/",
            "https://ultimate.localhost:4747/", "file://ultimate.localhost:4747/",
            "chrome://ultimate.localhost:4747/", "//ultimate.localhost:4747/",
            "http://[::2]:4747/", "http://2130706433:4747/", "http://127.0.0.1:04747/",
        ] {
            precondition(ChromeOrigin(other) == nil, "Accepted \(other)")
        }
        precondition(ChromeOrigin("http://localhost:0/") == nil)
        precondition(ChromeOrigin("http://localhost:65536/") == nil)

        let key = "tool:+a b&inbox=wrong#fragment%\"\\\n🚀"
        let origin = try expectOrigin("http://ultimate.localhost:4747/", port: port)
        let url = try origin.inboxURL(key: key)
        let parsed = URLComponents(url: url, resolvingAgainstBaseURL: false)
        precondition(parsed?.queryItems == [URLQueryItem(name: "inbox", value: key)])
        precondition(parsed?.fragment == nil && parsed?.path == "/")
        precondition(parsed?.percentEncodedQuery?.contains("%2B") == true)
        precondition(parsed?.percentEncodedQuery?.contains("+") == false)

        let process = try ChromeProcess.identify(getpid())
        precondition(process.pid == getpid() && process.startedAt > 0)
        let sameProcess = try ChromeProcess.identify(getpid())
        precondition(sameProcess == process)

        try jumps()
        try pairing()
        try refuseUnverifiedListener()
        print("Chrome origin, Inbox URL, exact and paired-window tests passed")
    }

    private static func jumps() throws {
        let project = Project(id: "items", name: "My App", root: "/items", port: 4747)
        let source = tab("http://ultimate.localhost:4748/?projectPort=6553#chat")
        let pair = source.controller
        let unrelated = tab("http://127.0.0.1:4748/", window: "regular")
        let matching = tab("http://localhost:4747/?conversation=5", window: "exact", active: false)
        let duplicate = tab("http://[::1]:4747/", pid: 200)

        let exact = try ChromeTargets.jump(to: project, paired: pair, tabs: [source, matching])
        precondition(exact.tab.controller == matching.controller && !exact.usesPairing)
        expectFailure({ try ChromeTargets.jump(to: project, paired: pair, tabs: [source, matching, duplicate]) }) {
            guard case .multipleWindows("My App", 4747, 2) = $0 else { return false }
            return true
        }
        expectFailure({ try ChromeTargets.jump(to: project, paired: nil, tabs: [source, unrelated]) }) {
            guard case .noWindow("My App", 4747) = $0 else { return false }
            return $0.errorDescription?.contains("http://ultimate.localhost:4747") == true
        }

        let reused = try ChromeTargets.jump(to: project, paired: pair, tabs: [source, unrelated])
        precondition(reused.tab.controller == source.controller && reused.usesPairing)
        let url = try reused.link(to: project, key: "message:42")
        precondition(url.absoluteString == "http://127.0.0.1:4747/?inbox=message:42")
        try ChromeTargets.recheck(reused, to: project, paired: pair, tabs: [source, unrelated])
        expectFailure({ try ChromeTargets.recheck(reused, to: project, paired: pair, tabs: [source, matching]) }) {
            guard case .tabChanged = $0 else { return false }
            return true
        }
        expectFailure({ try ChromeTargets.recheck(reused, to: project, paired: pair, tabs: [source, matching, duplicate]) }) {
            guard case .multipleWindows = $0 else { return false }
            return true
        }

        for stale in [
            tab(source.url, launch: 200),
            tab(source.url, window: "replacement"),
            tab(source.url, id: "replacement"),
            tab(source.url, active: false),
            tab("https://127.0.0.1:4748/"),
            tab("http://127.0.0.1:4748@evil.example/"),
        ] {
            expectFailure({ try ChromeTargets.jump(to: project, paired: pair, tabs: [stale, unrelated]) }) {
                guard case .pairedTabUnavailable = $0 else { return false }
                return true
            }
        }

        let original = tab("http://127.0.0.1:4748/?label=caf\u{e9}")
        let changed = tab("http://127.0.0.1:4748/?label=cafe\u{301}")
        precondition(original.url == changed.url)
        let sameTab = try ChromeTargets.jump(to: project, paired: pair, tabs: [original])
        expectFailure({ try ChromeTargets.recheck(sameTab, to: project, paired: pair, tabs: [changed]) }) {
            guard case .tabChanged = $0 else { return false }
            return true
        }
    }

    private static func pairing() throws {
        let marker = "#ultimate-inbox-pair=0123456789abcdef0123456789abcdef0123456789abcdef"
        let marked = tab("http://ultimate.localhost:4748/?conversation=5" + marker)
        let ordinary = tab("http://ultimate.localhost:4748/", window: "other")
        let candidate = try ChromeTargets.pairing([marked, ordinary])
        precondition(candidate.tab.controller == marked.controller)
        precondition(candidate.origin.url.absoluteString == "http://ultimate.localhost:4748")
        precondition(candidate.digest == "34c26e154bab5ff544f29f8747a691d0fedd3b8a51655f27d0f585b1b2753970")
        try candidate.recheck(ChromeTargets.pairing([marked, ordinary]))

        for duplicate in [tab(marked.url, pid: 200), tab("https://example.org/" + marker, window: "other")] {
            expectFailure({ try ChromeTargets.pairing([marked, duplicate]) }) {
                guard case .multipleMarkers = $0 else { return false }
                return true
            }
        }
        for invalid in [
            ordinary, tab(marked.url, active: false), tab("https://localhost:4748/" + marker),
            tab(marked.url + "0"), tab(marked.url.replacingOccurrences(of: "abcdef", with: "ABCDEF")),
            tab(marked.url.replacingOccurrences(of: "=0", with: "=%30")),
        ] {
            expectFailure({ try ChromeTargets.pairing([invalid]) }) {
                guard case .noMarker = $0 else { return false }
                return true
            }
        }
        for moved in [tab(marked.url, launch: 200), tab("http://ultimate.localhost:4748/" + marker)] {
            expectFailure({ try candidate.recheck(ChromeTargets.pairing([moved])) }) {
                guard case .tabChanged = $0 else { return false }
                return true
            }
        }
    }

    private static func refuseUnverifiedListener() throws {
        let listener = socket(AF_INET6, SOCK_STREAM, IPPROTO_TCP)
        precondition(listener >= 0)
        defer { _ = close(listener) }
        var address = sockaddr_in6()
        let size = socklen_t(MemoryLayout<sockaddr_in6>.size)
        address.sin6_len = UInt8(size)
        address.sin6_family = sa_family_t(AF_INET6)
        address.sin6_addr = in6addr_loopback
        withUnsafeMutablePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { socketAddress in
                precondition(bind(listener, socketAddress, size) == 0)
                precondition(listen(listener, 1) == 0)
                var length = size
                precondition(getsockname(listener, socketAddress, &length) == 0)
            }
        }
        let port = UInt16(bigEndian: address.sin6_port)
        try ChromeOrigin("http://127.0.0.1:\(port)")!.requireRegisteredListener()
        for host in ["[::1]", "localhost", "ultimate.localhost"] {
            do {
                try ChromeOrigin("http://\(host):\(port)")!.requireRegisteredListener()
                preconditionFailure("Accepted an origin that can reach the unrelated IPv6 listener")
            } catch InboxLookupError.unusableOrigin {}
        }
    }

    private static func tab(
        _ page: String, pid: pid_t = 100, launch: UInt64 = 100, window: String = "w", id: String = "t",
        active: Bool = true
    ) -> ChromeTab {
        ChromeTab(
            controller: ChromeController(
                process: ChromeProcess(pid: pid, startedAt: launch),
                windowID: window, tabID: id
            ),
            url: page, isActive: active
        )
    }

    private static func expectFailure<T>(_ operation: () throws -> T, _ expected: (ChromeError) -> Bool) {
        do {
            _ = try operation()
            preconditionFailure("Chrome accepted an unsafe target")
        } catch let error as ChromeError {
            precondition(expected(error), "Unexpected error: \(error)")
        } catch {
            preconditionFailure("Unexpected error: \(error)")
        }
    }

    private static func expectOrigin(_ page: String, port: Int) throws -> ChromeOrigin {
        guard let origin = ChromeOrigin(page), origin.port == port else { throw UnexpectedOrigin(page: page) }
        return origin
    }
}

private struct UnexpectedOrigin: Error {
    let page: String
}
