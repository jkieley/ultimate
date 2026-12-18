import Darwin
import Foundation

@main
struct FeedTests {
    static func main() throws {
        baselineAndReconnect()
        sorting()
        try discovery()
        try currentRegistration()
        print("Inbox feed tests passed")
    }

    private static func baselineAndReconnect() {
        var state = InboxState(startedAt: 15)
        let project = Project(id: "one", name: "One", root: "/one", port: 4747)
        let backlog = item("old", at: 10)
        let recent = item("new", at: 20)
        precondition(state.update(project, items: nil).isEmpty)
        precondition(state.groups == [InboxGroup(project: project, items: nil)])
        precondition(state.update(project, items: [backlog]).isEmpty)
        precondition(state.update(project, items: [backlog, recent]).map(\.item) == [recent])
        precondition(state.update(project, items: [backlog, recent]).isEmpty)
        let renamed = item("new", title: "Renamed", at: 20)
        precondition(state.update(project, items: [renamed]).isEmpty)
        precondition(state.groups.first?.items == [renamed])
        state.update(project, items: nil)
        state.remove(project.id)
        precondition(state.groups.isEmpty)

        let restarted = Project(id: "one", name: "One", root: "/one", port: 4748)
        let latest = item("latest", at: 30)
        let changes = state.update(restarted, items: [backlog, renamed, latest])
        precondition(changes.map(\.item) == [latest])
        precondition(changes.map(\.project) == [restarted])
        precondition(state.groups == [InboxGroup(project: restarted, items: [backlog, renamed, latest])])

        let other = Project(id: "two", name: "Two", root: "/two", port: 4749)
        precondition(state.update(other, items: [backlog, recent]).map(\.item) == [recent])
    }

    private static func sorting() {
        var state = InboxState()
        let zulu = Project(id: "a", name: "Zulu", root: "/zulu", port: 4747)
        let alpha = Project(id: "z", name: "Alpha", root: "/alpha", port: 4748)
        let early = item("early", at: 100)
        let tieA = item("a", at: 200)
        let tieB = item("b", at: 200)
        state.update(zulu, items: [tieB, early, tieA])
        state.update(alpha, items: [])
        precondition(state.groups == [
            InboxGroup(project: alpha, items: []),
            InboxGroup(project: zulu, items: [early, tieA, tieB]),
        ])
    }

    private static func discovery() throws {
        let files = FileManager.default
        let directory = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try files.createDirectory(at: directory, withIntermediateDirectories: false)
        defer { try! files.removeItem(at: directory) }

        func fixture(_ id: String, lock: [String: Any]?) throws {
            let home = directory.appendingPathComponent(id)
            try files.createDirectory(at: home, withIntermediateDirectories: false)
            let metadata = ["root": "/\(id)", "name": "Project \(id)"]
            try JSONEncoder().encode(metadata).write(to: home.appendingPathComponent("project.json"))
            if let lock {
                try JSONSerialization.data(withJSONObject: lock).write(to: home.appendingPathComponent("ultimate.lock"))
            }
        }

        try fixture("healthy", lock: ["project": "/healthy", "port": 4747, "pid": getpid()])
        try fixture("dead", lock: ["project": "/dead", "port": 4748, "pid": pid_t.max])
        try fixture("wrong-root", lock: ["project": "/other", "port": 4749, "pid": getpid()])
        try fixture("bad-port", lock: ["project": "/bad-port", "port": 65536, "pid": getpid()])
        try fixture("stopped", lock: nil)
        let project = Project(id: "healthy", name: "Project healthy", root: "/healthy", port: 4747)
        precondition(RunningProject.discover(in: directory) == [RunningProject(project: project, pid: getpid())])
    }

    private static func currentRegistration() throws {
        let project = Project(id: "a", name: "A", root: "/caf\u{e9}", port: 4747)
        let registered = RunningProject(project: project, pid: 100)
        let differentRoot = RunningProject(project: Project(id: "a", name: "A", root: "/cafe\u{301}", port: 4747), pid: 100)
        let restarted = RunningProject(project: project, pid: 101)
        let found = try RunningProject.registered(port: 4747, in: [registered])
        precondition(found == registered)
        try registered.requireCurrent(in: [found])
        for projects in [[], [differentRoot], [restarted], [registered, differentRoot]] {
            do {
                try registered.requireCurrent(in: projects)
                preconditionFailure("A changed or ambiguous registration was accepted")
            } catch InboxLookupError.unavailable {}
        }
    }

    private static func item(_ key: String, title: String = "Waiting", at: Double) -> InboxItem {
        InboxItem(key: key, title: title, kind: "question", at: at)
    }
}
