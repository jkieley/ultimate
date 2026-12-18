import CFNetwork
import Darwin
import Foundation

struct Project: Equatable, Sendable {
    let id: String
    let name: String
    let root: String
    let port: Int

    static func == (a: Self, b: Self) -> Bool {
        a.id.utf8.elementsEqual(b.id.utf8) && a.root.utf8.elementsEqual(b.root.utf8) && a.name == b.name && a.port == b.port
    }
}

struct InboxItem: Decodable, Equatable, Sendable {
    let key: String
    let title: String
    let kind: String
    let at: Double
}

struct InboxGroup: Equatable, Sendable {
    let project: Project
    let items: [InboxItem]?
}

struct InboxChange: Sendable {
    let project: Project
    let item: InboxItem
}

struct RunningProject: Equatable, Sendable {
    let project: Project
    let pid: pid_t

    private struct Metadata: Decodable {
        let root: String
        let name: String
    }

    private struct Lock: Decodable {
        let project: String
        let port: Int
        let pid: pid_t
    }

    static func discover(in directory: URL) -> [Self] {
        let keys: Set<URLResourceKey> = [.isDirectoryKey, .isSymbolicLinkKey]
        guard let entries = try? FileManager.default.contentsOfDirectory(
            at: directory, includingPropertiesForKeys: Array(keys)
        ) else { return [] }
        return entries.compactMap { entry in
            guard let values = try? entry.resourceValues(forKeys: keys),
                  values.isDirectory == true, values.isSymbolicLink == false,
                  let lock = decode(Lock.self, at: entry.appendingPathComponent("ultimate.lock")),
                  (1...65535).contains(lock.port), lock.pid > 0,
                  kill(lock.pid, 0) == 0 || errno == EPERM,
                  let metadata = decode(Metadata.self, at: entry.appendingPathComponent("project.json")),
                  metadata.root.hasPrefix("/"), metadata.root.utf8.elementsEqual(lock.project.utf8) else { return nil }
            return Self(
                project: Project(id: entry.lastPathComponent, name: metadata.name, root: metadata.root, port: lock.port),
                pid: lock.pid
            )
        }
    }

    static func registered(port: Int, in projects: [Self]) throws -> Self {
        let matches = projects.filter { $0.project.port == port }
        guard matches.count == 1, let project = matches.first else { throw InboxLookupError.unavailable }
        return project
    }

    func requireCurrent(in projects: [Self]) throws {
        guard try Self.registered(port: project.port, in: projects) == self else { throw InboxLookupError.unavailable }
    }

    private static func decode<T: Decodable>(_ type: T.Type, at url: URL) -> T? {
        guard let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey]),
              values.isRegularFile == true, values.isSymbolicLink == false,
              let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }
}

struct InboxState {
    private struct Identity: Hashable {
        let id: String
        let root: String
    }

    private let startedAt: Double
    private var visible: [String: InboxGroup] = [:]
    private var seen: [Identity: Set<String>] = [:]

    init(startedAt: Double = Date.now.timeIntervalSince1970 * 1000) {
        self.startedAt = startedAt
    }

    var groups: [InboxGroup] {
        visible.values.sorted { a, b in
            let order = a.project.name.localizedStandardCompare(b.project.name)
            return order == .orderedSame ? a.project.id < b.project.id : order == .orderedAscending
        }
    }

    mutating func remove(_ id: String) {
        visible.removeValue(forKey: id)
    }

    @discardableResult
    mutating func update(_ project: Project, items: [InboxItem]?) -> [InboxChange] {
        let ordered = items?.sorted { a, b in a.at == b.at ? a.key < b.key : a.at < b.at }
        visible[project.id] = InboxGroup(project: project, items: ordered)
        guard let ordered else { return [] }
        let identity = Identity(id: project.id, root: project.root)
        return ordered.compactMap { item in
            let isNew = seen[identity, default: []].insert(item.key).inserted
            return isNew && item.at > startedAt ? InboxChange(project: project, item: item) : nil
        }
    }
}

enum InboxLookupError: LocalizedError {
    case unavailable, noLongerWaiting, unusableOrigin, pairingRejected

    var errorDescription: String? {
        switch self {
        case .unavailable: "This Ultimate project is offline or unreachable."
        case .noLongerWaiting: "This item is no longer waiting."
        case .unusableOrigin: "The Chrome tab isn’t on a registered, running local Ultimate project. Open one and try again."
        case .pairingRejected: "The pairing request expired or was rejected. Run “Pair this window with native Inbox” in Ultimate and try again."
        }
    }
}

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

private enum InboxClient {
    struct Snapshot: Decodable {
        let revision: String
        let items: [InboxItem]
    }

    private struct Reply<Result: Decodable>: Decodable {
        let result: Result
    }

    private struct Request: Encodable {
        let args: [String: String]
    }

    static func session() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.connectionProxyDictionary = [
            kCFNetworkProxiesHTTPEnable as String: false,
            kCFNetworkProxiesHTTPSEnable as String: false,
            kCFNetworkProxiesSOCKSEnable as String: false,
            kCFNetworkProxiesProxyAutoConfigEnable as String: false,
            kCFNetworkProxiesProxyAutoDiscoveryEnable as String: false,
        ]
        config.timeoutIntervalForResource = 20
        return URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
    }

    static func read(_ project: Project, since: String?, session: URLSession) async throws -> Snapshot {
        try await call(
            "waiting", project: project, args: since.map { ["since": $0] } ?? [:],
            timeout: since == nil ? 4 : 20, session: session
        )
    }

    static func claimWindowPairing(
        _ project: Project, origin: String, digest: String, session: URLSession
    ) async throws {
        let claimed: Bool = try await call(
            "claimWindowPairing", project: project, args: ["origin": origin, "digest": digest], timeout: 4, session: session
        )
        guard claimed else { throw InboxLookupError.pairingRejected }
    }

    private static func call<Result: Decodable>(
        _ action: String, project: Project, args: [String: String], timeout: TimeInterval, session: URLSession
    ) async throws -> Result {
        let origin = "http://127.0.0.1:\(project.port)"
        guard (1...65535).contains(project.port),
              let url = URL(string: origin + "/api/extensions/inbox/actions/" + action) else {
            throw InboxLookupError.unavailable
        }
        var arguments = args
        arguments["projectRoot"] = project.root
        var request = URLRequest(url: url, timeoutInterval: timeout)
        request.httpMethod = "POST"
        request.setValue(origin, forHTTPHeaderField: "Origin")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(Request(args: arguments))
        let (data, response) = try await session.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw InboxLookupError.unavailable }
        return try JSONDecoder().decode(Reply<Result>.self, from: data).result
    }
}

@MainActor
final class InboxFeed {
    private struct Worker: Sendable {
        let source: RunningProject
        let task: Task<Void, Never>
    }

    let projectsDirectory: URL
    private let changed: @MainActor ([InboxGroup], [InboxChange]) -> Void
    private let session = InboxClient.session()
    private var discovery: Task<Void, Never>?
    private var workers: [String: Worker] = [:]
    private var state = InboxState()
    private var published: [InboxGroup]?

    init(projectsDirectory: URL, changed: @escaping @MainActor ([InboxGroup], [InboxChange]) -> Void) {
        self.projectsDirectory = projectsDirectory
        self.changed = changed
    }

    deinit {
        discovery?.cancel()
        for worker in workers.values { worker.task.cancel() }
        session.invalidateAndCancel()
    }

    func start() {
        guard discovery == nil else { return }
        discovery = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(3)) } catch { return }
                guard !Task.isCancelled, let self else { return }
                self.reconcile(force: false)
            }
        }
        reconcile(force: false)
    }

    func refresh() {
        if discovery == nil {
            start()
        } else {
            reconcile(force: true)
        }
    }

    func stop() {
        discovery?.cancel()
        discovery = nil
        for (id, worker) in workers {
            worker.task.cancel()
            state.remove(id)
        }
        workers.removeAll()
        published = nil
    }

    func resolve(projectID: String, key: String, at: Double) async throws -> RunningProject {
        let projects = RunningProject.discover(in: projectsDirectory)
        guard let running = projects.first(where: { $0.project.id.utf8.elementsEqual(projectID.utf8) }) else {
            throw InboxLookupError.unavailable
        }
        try running.requireCurrent(in: projects)
        let snapshot: InboxClient.Snapshot
        do {
            snapshot = try await InboxClient.read(running.project, since: nil, session: session)
        } catch {
            try Task.checkCancellation()
            throw InboxLookupError.unavailable
        }
        try Task.checkCancellation()
        try requireCurrent(running)
        guard snapshot.items.contains(where: { $0.key.utf8.elementsEqual(key.utf8) && $0.at == at }) else {
            throw InboxLookupError.noLongerWaiting
        }
        return running
    }

    func verifyOrigin(port: Int) async throws -> RunningProject {
        do {
            let running = try RunningProject.registered(port: port, in: RunningProject.discover(in: projectsDirectory))
            _ = try await InboxClient.read(running.project, since: nil, session: session)
            try requireCurrent(running)
            return running
        } catch {
            try Task.checkCancellation()
            throw InboxLookupError.unusableOrigin
        }
    }

    func claimWindowPairing(_ running: RunningProject, origin: String, digest: String) async throws {
        try requireCurrent(running)
        do {
            try await InboxClient.claimWindowPairing(running.project, origin: origin, digest: digest, session: session)
        } catch {
            try Task.checkCancellation()
            throw InboxLookupError.pairingRejected
        }
    }

    func requireCurrent(_ running: RunningProject) throws {
        try running.requireCurrent(in: RunningProject.discover(in: projectsDirectory))
    }

    private func reconcile(force: Bool) {
        let sources = RunningProject.discover(in: projectsDirectory)
        let current = Dictionary(uniqueKeysWithValues: sources.map { ($0.project.id, $0) })
        for (id, worker) in workers where current[id] != worker.source {
            worker.task.cancel()
            workers.removeValue(forKey: id)
            state.remove(id)
        }
        for source in sources {
            let project = source.project
            if let worker = workers[project.id] {
                guard force else { continue }
                worker.task.cancel()
            } else {
                state.update(project, items: nil)
            }
            workers[project.id] = Worker(source: source, task: poll(project))
        }
        publish([])
    }

    private func poll(_ project: Project) -> Task<Void, Never> {
        Task { [weak self, session] in
            var revision: String?
            while !Task.isCancelled {
                let delay: Duration
                do {
                    let snapshot = try await InboxClient.read(project, since: revision, session: session)
                    guard !Task.isCancelled, let self else { return }
                    self.publish(self.state.update(project, items: snapshot.items))
                    revision = snapshot.revision
                    delay = .milliseconds(250)
                } catch {
                    guard !Task.isCancelled, let self else { return }
                    self.publish(self.state.update(project, items: nil))
                    revision = nil
                    delay = .seconds(2)
                }
                do { try await Task.sleep(for: delay) } catch { return }
            }
        }
    }

    private func publish(_ changes: [InboxChange]) {
        let groups = state.groups
        guard groups != published || !changes.isEmpty else { return }
        published = groups
        changed(groups, changes)
    }
}
