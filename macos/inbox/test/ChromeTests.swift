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
        precondition(ChromeOrigin("http://ultimate.localhost:4747/", port: port)?.isUltimateHost == true)
        precondition(ChromeOrigin("http://127.0.0.1:4747/", port: port)?.isUltimateHost == false)
        precondition(ChromeOrigin("http://ultimate.localhost/", port: 80)?.url.absoluteString == "http://ultimate.localhost")
        precondition(ChromeOrigin("http://ultimate.localhost:80/", port: 80)?.url.absoluteString == "http://ultimate.localhost")
        precondition(ChromeOrigin("https://ultimate.localhost/", port: 443) == nil)

        for other in [
            "http://ultimate.localhost/", "http://ultimate.localhost:47470/", "http://127.0.0.1:4746/",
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
            precondition(ChromeOrigin(other, port: port) == nil, "Accepted \(other)")
        }
        precondition(ChromeOrigin("http://localhost:0/", port: 0) == nil)
        precondition(ChromeOrigin("http://localhost:65536/", port: 65536) == nil)

        let key = "tool:+a b&inbox=wrong#fragment%\"\\\n🚀"
        let origin = try expectOrigin("http://ultimate.localhost:4747/", port: port)
        let url = try origin.inboxURL(key: key)
        let parsed = URLComponents(url: url, resolvingAgainstBaseURL: false)
        precondition(parsed?.queryItems == [URLQueryItem(name: "inbox", value: key)])
        precondition(parsed?.fragment == nil && parsed?.path == "/")
        precondition(parsed?.percentEncodedQuery?.contains("%2B") == true)
        precondition(parsed?.percentEncodedQuery?.contains("+") == false)
        print("Chrome origin and Inbox URL tests passed")
    }

    private static func expectOrigin(_ page: String, port: Int) throws -> ChromeOrigin {
        guard let origin = ChromeOrigin(page, port: port) else { throw UnexpectedOrigin(page: page) }
        return origin
    }
}

private struct UnexpectedOrigin: Error {
    let page: String
}
