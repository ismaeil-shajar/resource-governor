import Foundation

/// A fictional Mac for screenshots and UI work without a daemon: `Governor.app --demo`.
/// Every name is made up (acme, web-app, api-service…); nothing here comes from a real machine.
public final class DemoGovernorAPI: GovernorAPI {
    public init() {}

    private static func decode<T: Decodable>(_ json: String) throws -> T {
        do { return try JSONDecoder().decode(T.self, from: Data(json.utf8)) } catch {
            assertionFailure("demo JSON for \(T.self): \(error)")
            throw GovernorError.badResponse
        }
    }

    private var now: Double { Date().timeIntervalSince1970 * 1000 }
    private func ago(_ minutes: Double) -> Double { now - minutes * 60_000 }

    public func health() async throws -> Bool { true }

    public func snapshot() async throws -> Snapshot {
        try Self.decode(#"""
        {"ts":\#(now),"totalRamMB":36864,"pressure":"warn","swapUsedMB":1840,"swapTotalMB":4096,"freeMB":1210,"compressorMB":3900,"usedMB":28950,
         "claudeSessions":6,
         "families":[
          {"family":"claude-cli","processCount":6,"footprintMB":2860},{"family":"tests","processCount":9,"footprintMB":3410},
          {"family":"docker","processCount":7,"footprintMB":4120},{"family":"browsers","processCount":31,"footprintMB":3980},
          {"family":"vscode","processCount":24,"footprintMB":3150},{"family":"mcp","processCount":8,"footprintMB":910},
          {"family":"orca","processCount":5,"footprintMB":820},{"family":"macos","processCount":420,"footprintMB":4800},
          {"family":"security","processCount":3,"footprintMB":380},{"family":"other","processCount":180,"footprintMB":4520}],
         "top":[
          {"pid":4101,"ppid":4100,"footprintMB":2380,"compressedMB":410,"args":"/Applications/Docker.app/Contents/MacOS/com.docker.backend","family":"docker"},
          {"pid":5220,"ppid":5210,"footprintMB":1460,"compressedMB":120,"args":"node /Users/dev/projects/web-app/node_modules/.bin/jest --runInBand","family":"tests"},
          {"pid":3310,"ppid":3300,"footprintMB":980,"compressedMB":60,"args":"/Users/dev/.local/bin/claude","family":"claude-cli"},
          {"pid":2201,"ppid":2200,"footprintMB":870,"compressedMB":90,"args":"/Applications/Firefox.app/Contents/MacOS/firefox","family":"browsers"},
          {"pid":6120,"ppid":1,"footprintMB":640,"compressedMB":40,"args":"/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)","family":"vscode"},
          {"pid":7001,"ppid":6990,"footprintMB":520,"compressedMB":30,"args":"node /Users/dev/projects/web-app/node_modules/.bin/next dev","family":"other"},
          {"pid":3420,"ppid":3410,"footprintMB":470,"compressedMB":20,"args":"/Users/dev/.local/bin/claude --resume","family":"claude-cli"},
          {"pid":8120,"ppid":3310,"footprintMB":310,"compressedMB":10,"args":"node /Users/dev/.npm/_npx/x/node_modules/.bin/github-mcp-server","family":"mcp"}]}
        """#)
    }

    public func history(minutes: Int) async throws -> [HistoryPoint] {
        (0..<minutes * 12).map { i in
            let t = Double(i) / 12
            let used = 23000 + 4200 * sin(t / 9) + 1900 * sin(t / 2.3) + (t > Double(minutes) - 12 ? 2600 : 0)
            let pressure: Pressure = used > 28500 ? .warn : .normal
            return HistoryPoint(ts: ago(Double(minutes) - t), pressure: pressure, usedMB: used, swapUsedMB: used > 27000 ? 1800 : 600)
        }
    }

    public func queue() async throws -> QueueView {
        try Self.decode(#"""
        {"paused":false,"externalHeavy":1,"headroomMB":2400,
         "external":[{"pid":9101,"args":"docker compose up postgres redis","footprintMB":900}],
         "running":[
          {"id":"a1","command":"pnpm test:e2e","cwd":"/Users/dev/projects/web-app","signature":"web-app::pnpm test:e2e","state":"running",
           "enqueuedAt":\#(ago(4)),"predictedMB":2100,"peakMB":1460,"seq":1,"session":"pid-3310","repo":"web-app","admittedAt":\#(ago(3.5))},
          {"id":"a2","command":"pnpm build","cwd":"/Users/dev/orca/workspaces/api-service/feat-billing","signature":"api-service::pnpm build","state":"running",
           "enqueuedAt":\#(ago(2)),"predictedMB":1300,"peakMB":880,"seq":2,"session":"pid-3420","repo":"api-service","admittedAt":\#(ago(1.6))}],
         "waiting":[
          {"id":"w1","command":"pnpm vitest run","cwd":"/Users/dev/projects/api-service","signature":"api-service::pnpm vitest run","state":"queued",
           "enqueuedAt":\#(ago(1)),"predictedMB":1800,"peakMB":0,"position":1,"seq":3,"session":"pid-3530","repo":"api-service"},
          {"id":"w2","command":"docker compose up --build","cwd":"/Users/dev/projects/mobile","signature":"mobile::docker compose up","state":"queued",
           "enqueuedAt":\#(ago(0.4)),"predictedMB":2600,"peakMB":0,"position":2,"seq":4,"session":"pid-3640","repo":"mobile"}]}
        """#)
    }

    public func setPaused(_ paused: Bool) async throws {}

    public func sessions() async throws -> [Session] {
        func s(_ pid: Int, _ cwd: String, _ repo: String, _ wt: String?, _ branch: String, host: String, hostId: String, tty: String?,
               _ selfMB: Double, mcp: Double, jobs: Double, idle: Double, via: [String] = []) -> Session {
            var x = Session(pid: pid, source: hostId == "orca" ? .orca : hostId == "vscode" ? .vscode : .terminal, cwd: cwd, repo: repo,
                            worktree: wt, selfMB: selfMB, mcpMB: mcp, jobsMB: jobs, otherMB: 40, totalMB: selfMB + mcp + jobs + 40, idleSec: idle)
            x.host = host; x.hostId = hostId; x.tty = tty; x.branch = branch; x.via = via
            return x
        }
        return [
            s(3310, "/Users/dev/projects/web-app", "web-app", nil, "main", host: "Ghostty", hostId: "ghostty", tty: "ttys003", 980, mcp: 310, jobs: 1460, idle: 4),
            s(3420, "/Users/dev/orca/workspaces/api-service/feat-billing", "api-service", "feat-billing", "feat/billing", host: "Orca", hostId: "orca", tty: "ttys007", 470, mcp: 120, jobs: 880, idle: 12),
            s(3530, "/Users/dev/orca/workspaces/api-service/fix-auth", "api-service", "fix-auth", "fix/auth-timeout", host: "Orca", hostId: "orca", tty: "ttys009", 420, mcp: 90, jobs: 0, idle: 75),
            s(3640, "/Users/dev/projects/mobile", "mobile", nil, "release/2.4", host: "VS Code", hostId: "vscode", tty: nil, 390, mcp: 60, jobs: 0, idle: 2400),
            s(3750, "/Users/dev/projects/docs-site", "docs-site", nil, "main", host: "Zed", hostId: "zed", tty: nil, 310, mcp: 0, jobs: 0, idle: 300),
            s(3860, "/Users/dev/projects/infra", "infra", nil, "main", host: "Ghostty", hostId: "ghostty", tty: "ttys011", 290, mcp: 0, jobs: 0, idle: 30, via: ["tmux"]),
        ]
    }

    public func claudeUsage() async throws -> UsageView {
        let fiveReset = (now + 94 * 60_000)
        let weekReset = (now + 3 * 86_400_000)
        return try Self.decode(#"""
        {"limits":{"fiveHour":{"usedPct":62,"resetsAt":\#(fiveReset)},"sevenDay":{"usedPct":41,"resetsAt":\#(weekReset)},"updatedAt":\#(now)},
         "suggestions":[],
         "sessions":[
          {"sessionId":"s1","pid":3310,"cwd":"/Users/dev/projects/web-app","model":"Opus","contextPct":88,"contextSize":200000,"costUsd":14.20,
           "agents":[{"id":"a","type":"Explore","startedAt":1},{"id":"b","type":"code-reviewer","startedAt":1}],"compactions":1,
           "suggestion":{"level":"urgent","text":"Context 88% — run /compact now, auto-compact is close"}},
          {"sessionId":"s2","pid":3420,"cwd":"/Users/dev/orca/workspaces/api-service/feat-billing","model":"Sonnet","contextPct":54,"contextSize":200000,
           "costUsd":6.85,"agents":[{"id":"c","type":"general-purpose","startedAt":1}],"compactions":0,"suggestion":null},
          {"sessionId":"s3","pid":3530,"cwd":"/Users/dev/orca/workspaces/api-service/fix-auth","model":"Sonnet","contextPct":73,"contextSize":200000,
           "costUsd":3.10,"agents":[],"compactions":0,"suggestion":{"level":"warn","text":"Context 73% — /compact at the next stopping point"}},
          {"sessionId":"s4","pid":3640,"cwd":"/Users/dev/projects/mobile","model":"Opus","contextPct":21,"contextSize":200000,"costUsd":1.40,
           "agents":[],"compactions":0,"suggestion":null},
          {"sessionId":"s5","pid":3750,"cwd":"/Users/dev/projects/docs-site","model":"Haiku","contextPct":12,"contextSize":200000,"costUsd":0.22,
           "agents":[],"compactions":0,"suggestion":null},
          {"sessionId":"s6","pid":3860,"cwd":"/Users/dev/projects/infra","model":"Sonnet","contextPct":35,"contextSize":200000,"costUsd":2.05,
           "agents":[],"compactions":0,"suggestion":null}]}
        """#)
    }

    public func hosts() async throws -> HostsView {
        try Self.decode(#"""
        {"otherSessions":0,"selected":["ghostty","orca","vscode","zed"],
         "hosts":[
          {"id":"orca","name":"Orca","kind":"agent","bundleId":"com.stablyai.orca","reveal":"app","installed":true,"running":true,"sessions":2},
          {"id":"vscode","name":"VS Code","kind":"editor","bundleId":"com.microsoft.VSCode","reveal":"folder","installed":true,"running":true,"sessions":1},
          {"id":"zed","name":"Zed","kind":"editor","bundleId":"dev.zed.Zed","reveal":"folder","installed":true,"running":true,"sessions":1},
          {"id":"ghostty","name":"Ghostty","kind":"terminal","bundleId":"com.mitchellh.ghostty","reveal":"app","installed":true,"running":true,"sessions":2},
          {"id":"terminal","name":"Terminal","kind":"terminal","bundleId":"com.apple.Terminal","reveal":"tty","installed":true,"running":false,"sessions":0}]}
        """#)
    }

    public func setHosts(_ selected: [String]) async throws -> HostsView { try await hosts() }

    public func workspaces() async throws -> [Workspace] {
        try Self.decode(#"""
        [{"root":"/Users/dev/projects/web-app","repo":"web-app","branch":"main","worktree":null,
          "sessions":[{"pid":3310,"host":"Ghostty","tty":"ttys003","memoryMB":2790,"idleSec":4,"contextPct":88,"agents":2,"costUsd":14.2,"model":"Opus"}],
          "servers":[{"id":"p:7001","name":"node next","ports":[3000],"pid":7001,"containerId":null,"memoryMB":520,"orphan":null},
                     {"id":"p:7020","name":"node storybook","ports":[6006],"pid":7020,"containerId":null,"memoryMB":380,"orphan":null}],
          "containers":[{"id":"c:2a9f1c0d7e11","name":"postgres","ports":[5432],"pid":null,"containerId":"2a9f1c0d7e11","memoryMB":0,"orphan":null}],
          "tests":[{"pid":5210,"command":"pnpm test:e2e","memoryMB":1460}],"memoryMB":5150,"diskMB":1840,"costUsd":14.2,"maxContextPct":88},
         {"root":"/Users/dev/orca/workspaces/api-service/feat-billing","repo":"api-service","branch":"feat/billing","worktree":"feat-billing",
          "sessions":[{"pid":3420,"host":"Orca","tty":"ttys007","memoryMB":1530,"idleSec":12,"contextPct":54,"agents":1,"costUsd":6.85,"model":"Sonnet"}],
          "servers":[{"id":"p:7110","name":"node nest","ports":[4000],"pid":7110,"containerId":null,"memoryMB":410,"orphan":null}],
          "containers":[{"id":"c:7b31e5a90c22","name":"redis","ports":[6379],"pid":null,"containerId":"7b31e5a90c22","memoryMB":0,"orphan":null}],
          "tests":[],"memoryMB":1940,"diskMB":960,"costUsd":6.85,"maxContextPct":54},
         {"root":"/Users/dev/orca/workspaces/api-service/fix-auth","repo":"api-service","branch":"fix/auth-timeout","worktree":"fix-auth",
          "sessions":[{"pid":3530,"host":"Orca","tty":"ttys009","memoryMB":550,"idleSec":75,"contextPct":73,"agents":0,"costUsd":3.1,"model":"Sonnet"}],
          "servers":[],"containers":[],"tests":[],"memoryMB":550,"diskMB":940,"costUsd":3.1,"maxContextPct":73},
         {"root":"/Users/dev/projects/mobile","repo":"mobile","branch":"release/2.4","worktree":null,
          "sessions":[{"pid":3640,"host":"VS Code","tty":null,"memoryMB":490,"idleSec":2400,"contextPct":21,"agents":0,"costUsd":1.4,"model":"Opus"}],
          "servers":[{"id":"p:7300","name":"node metro","ports":[8081],"pid":7300,"containerId":null,"memoryMB":610,"orphan":"detached — the terminal that started it is gone"}],
          "containers":[],"tests":[],"memoryMB":1100,"diskMB":2710,"costUsd":1.4,"maxContextPct":21}]
        """#)
    }

    public func stopWorkspace(_ root: String, sessions: Bool) async throws -> [String] { ["node next 7001", "container postgres"] }

    public func servers(fresh: Bool) async throws -> ServersView {
        func entry(_ id: String, _ group: String, _ name: String, _ detail: String, ports: [Int], pid: Int?, container: String? = nil,
                   cwd: String?, repo: String?, branch: String?, wt: String? = nil, host: String?, tty: String?, mb: Double, cpu: Double,
                   up: Int, project: String? = nil, orphan: String? = nil, prot: Bool = false, local: Bool = true) -> String {
            func q(_ s: String?) -> String { s.map { "\"\($0)\"" } ?? "null" }
            return """
            {"id":"\(id)","kind":"\(container == nil ? "process" : "container")","group":"\(group)","name":"\(name)","detail":"\(detail)",
             "ports":\(ports),"localOnly":\(local),"pid":\(pid.map(String.init) ?? "null"),"containerId":\(q(container)),"cwd":\(q(cwd)),
             "repo":\(q(repo)),"branch":\(q(branch)),"worktree":\(q(wt)),"host":\(q(host)),"tty":\(q(tty)),"background":\(tty == nil),
             "claudePid":null,"memoryMB":\(mb),"cpu":\(cpu),"uptimeSec":\(up),"project":\(q(project)),"suspended":false,
             "orphan":\(q(orphan)),"protected":\(prot)}
            """
        }
        let list = [
            entry("p:7001", "dev", "node next", "node /Users/dev/projects/web-app/node_modules/.bin/next dev", ports: [3000], pid: 7001,
                  cwd: "/Users/dev/projects/web-app", repo: "web-app", branch: "main", host: "Ghostty", tty: "ttys004", mb: 520, cpu: 6, up: 5400),
            entry("p:7020", "dev", "node storybook", "node /Users/dev/projects/web-app/node_modules/.bin/storybook dev -p 6006", ports: [6006], pid: 7020,
                  cwd: "/Users/dev/projects/web-app", repo: "web-app", branch: "main", host: "Ghostty", tty: "ttys005", mb: 380, cpu: 1, up: 5100),
            entry("p:7110", "dev", "node nest", "node /Users/dev/orca/workspaces/api-service/feat-billing/dist/main.js", ports: [4000], pid: 7110,
                  cwd: "/Users/dev/orca/workspaces/api-service/feat-billing", repo: "api-service", branch: "feat/billing", wt: "feat-billing",
                  host: "Orca", tty: nil, mb: 410, cpu: 2, up: 2700),
            entry("p:7300", "dev", "node metro", "node /Users/dev/projects/mobile/node_modules/.bin/react-native start", ports: [8081], pid: 7300,
                  cwd: "/Users/dev/projects/mobile", repo: "mobile", branch: "release/2.4", host: nil, tty: nil, mb: 610, cpu: 0, up: 86000,
                  orphan: "detached — the terminal that started it is gone", local: false),
            entry("c:8c1d2e3f4a55", "test-containers", "postgres", "postgres:17-alpine", ports: [55188], pid: nil, container: "8c1d2e3f4a55",
                  cwd: nil, repo: nil, branch: nil, host: nil, tty: nil, mb: 0, cpu: 0, up: 40, project: "testcontainers 4f2a91", local: false),
            entry("c:9d2e3f4a5b66", "test-containers", "redis", "redis:7-alpine", ports: [55190], pid: nil, container: "9d2e3f4a5b66",
                  cwd: nil, repo: nil, branch: nil, host: nil, tty: nil, mb: 0, cpu: 0, up: 38, project: "testcontainers 4f2a91", local: false),
            entry("c:2a9f1c0d7e11", "docker", "postgres", "postgres:16", ports: [5432], pid: nil, container: "2a9f1c0d7e11",
                  cwd: "/Users/dev/projects/web-app", repo: "web-app", branch: "main", host: nil, tty: nil, mb: 0, cpu: 0, up: 9000, project: "web-app"),
            entry("c:7b31e5a90c22", "docker", "redis", "redis:7", ports: [6379], pid: nil, container: "7b31e5a90c22",
                  cwd: "/Users/dev/orca/workspaces/api-service/feat-billing", repo: "api-service", branch: "feat/billing", host: nil, tty: nil,
                  mb: 0, cpu: 0, up: 2600, project: "api-service"),
            entry("p:3310", "claude", "claude", "/Users/dev/.local/bin/claude", ports: [52114], pid: 3310, cwd: "/Users/dev/projects/web-app",
                  repo: "web-app", branch: "main", host: "Ghostty", tty: "ttys003", mb: 980, cpu: 3, up: 7200),
            entry("p:6120", "apps", "Visual Studio Code · Code Helper", "/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper.app/Contents/MacOS/Code Helper",
                  ports: [49341], pid: 6120, cwd: nil, repo: nil, branch: nil, host: "VS Code", tty: nil, mb: 160, cpu: 0, up: 30000),
            entry("p:694", "system", "ControlCenter", "/System/Library/CoreServices/ControlCenter.app/Contents/MacOS/ControlCenter",
                  ports: [5000, 7000], pid: 694, cwd: nil, repo: nil, branch: nil, host: nil, tty: nil, mb: 40, cpu: 0, up: 99000, prot: true, local: false),
        ]
        return try Self.decode("{\"scannedAt\":\(now),\"docker\":true,\"servers\":[\(list.joined(separator: ","))]}")
    }

    public func processAction(_ pid: Int, _ action: ProcessAction, expectArgs: String?) async throws {}
    public func containerAction(_ id: String, _ action: ContainerAction) async throws {}

    public func disk() async throws -> DiskView {
        func item(_ kind: String, _ label: String, _ path: String, _ owner: String, _ mb: Double, days: Double?, inUse: Bool = false,
                  stale: Bool = false, action: String = #"{"type":"trash"}"#, note: String? = nil) -> String {
            """
            {"id":"\(kind):\(path)","kind":"\(kind)","label":"\(label)","path":"\(path)","owner":"\(owner)","sizeMB":\(mb),
             "lastUsedAt":\(days.map { String(ago($0 * 1440)) } ?? "null"),"inUse":\(inUse),"stale":\(stale),"action":\(action),
             "note":\(note.map { "\"\($0)\"" } ?? "null")}
            """
        }
        let cmd = { (c: String) in #"{"type":"command","command":"\#(c)","note":"Downloads again when needed."}"# }
        let items = [
            item("cache", "Docker (images, build cache, volumes)", "/Users/dev/Library/Containers/com.docker.docker", "docker", 38400, days: 1,
                 action: cmd("docker builder prune -af && docker image prune -af")),
            item("cache", "Xcode DerivedData", "/Users/dev/Library/Developer/Xcode/DerivedData", "xcode", 21300, days: 19),
            item("cache", "npm cache", "/Users/dev/.npm/_cacache", "npm", 7100, days: 3, action: cmd("npm cache clean --force")),
            item("cache", "pnpm store", "/Users/dev/Library/pnpm/store", "pnpm-store", 5200, days: 1, action: cmd("pnpm store prune")),
            item("artifact", "node_modules", "/Users/dev/projects/legacy-dashboard/node_modules", "projects/legacy-dashboard", 1900, days: 96, stale: true),
            item("artifact", "node_modules", "/Users/dev/projects/mobile/node_modules", "projects/mobile", 1650, days: 0, inUse: true),
            item("runtime", "Node v20.11.1", "/Users/dev/.nvm/versions/node/v20.11.1", "nvm", 1500, days: 210, stale: true, note: "A newer v20 is installed."),
            item("artifact", "Next.js build", "/Users/dev/projects/web-app/.next", "projects/web-app", 1240, days: 0, inUse: true),
            item("artifact", "Python venv", "/Users/dev/projects/ml-experiments/.venv", "projects/ml-experiments", 1180, days: 64, stale: true),
            item("cache", "uv cache", "/Users/dev/.cache/uv", "uv", 960, days: 6, action: cmd("uv cache prune")),
            item("artifact", "Rust/Java build", "/Users/dev/projects/cli-tool/target", "projects/cli-tool", 880, days: 41, stale: true),
            item("artifact", "node_modules", "/Users/dev/orca/workspaces/api-service/feat-billing/node_modules", "orca/workspaces/api-service/feat-billing", 830, days: 0, inUse: true),
            item("claude", "Claude transcripts", "/Users/dev/.claude/projects/-Users-dev-projects-legacy-dashboard", "~/projects/legacy/dashboard", 420, days: 88,
                 stale: true, note: "Sessions here can no longer be resumed."),
            item("claude", "Claude transcripts", "/Users/dev/.claude/projects/-Users-dev-projects-web-app", "~/projects/web/app", 310, days: 0, inUse: true),
        ]
        return try Self.decode("""
        {"scannedAt":\(ago(42)),"scanning":false,"scanMs":71000,"volume":{"totalMB":471000,"freeMB":63400},
         "roots":["/Users/dev/projects","/Users/dev/orca"],"staleDays":30,"items":[\(items.joined(separator: ","))]}
        """)
    }

    public func scanDisk() async throws {}
    public func freeDisk(_ id: String) async throws -> DiskFreeResult { DiskFreeResult(ok: true, freedMB: 1900, message: "Moved to Trash") }

    public func topApps() async throws -> [TopApp] {
        try Self.decode(#"""
        [{"bundlePath":"/Applications/Docker.app","name":"Docker","memoryMB":4120,"cpu":18,"processCount":7,"mainPid":4100,"family":"docker","protected":false},
         {"bundlePath":"/Applications/Firefox.app","name":"Firefox","memoryMB":3980,"cpu":9,"processCount":31,"mainPid":2201,"family":"browsers","protected":false},
         {"bundlePath":"/Applications/Visual Studio Code.app","name":"Visual Studio Code","memoryMB":3150,"cpu":4,"processCount":24,"mainPid":6100,"family":"vscode","protected":false},
         {"bundlePath":"/Applications/Slack.app","name":"Slack","memoryMB":1180,"cpu":1,"processCount":6,"mainPid":6400,"family":"other","protected":false},
         {"bundlePath":"/Applications/Orca.app","name":"Orca","memoryMB":820,"cpu":7,"processCount":5,"mainPid":6500,"family":"orca","protected":false},
         {"bundlePath":"/Applications/Zed.app","name":"Zed","memoryMB":540,"cpu":2,"processCount":3,"mainPid":6600,"family":"other","protected":false},
         {"bundlePath":"/Applications/Ghostty.app","name":"Ghostty","memoryMB":310,"cpu":1,"processCount":1,"mainPid":6700,"family":"other","protected":false},
         {"bundlePath":"/System/Library/CoreServices/Finder.app","name":"Finder","memoryMB":180,"cpu":0,"processCount":1,"mainPid":420,"family":"macos","protected":true}]
        """#)
    }

    public func apps() async throws -> [AppFamily] {
        let snap = try await snapshot()
        return snap.families.filter { $0.footprintMB > 300 }.map { f in
            AppFamilyDemo.make(f, processes: snap.top.filter { $0.family == f.family })
        }
    }

    public func browsers() async throws -> BrowsersView {
        func tab(_ id: Int, _ title: String, active: Bool = false, pinned: Bool = false, audible: Bool = false, asleep: Bool = false, mins: Double) -> String {
            #"{"id":\#(id),"windowId":1,"title":"\#(title)","favIcon":null,"active":\#(active),"pinned":\#(pinned),"audible":\#(audible),"discarded":\#(asleep),"lastAccessed":\#(ago(mins))}"#
        }
        return try Self.decode(#"""
        {"settings":{"autoSleepMinutes":15,"neverSleep":["mail.example.com"]},
         "browsers":[
          {"id":"firefox","name":"Firefox","connected":true,"lastReport":\#(now),"memoryMB":3980,"processCount":31,"tabs":9,"awake":5,"asleep":4,
           "sites":[
            {"host":"github.com","container":"Work","tabs":4,"awake":3,"favIcon":null,"items":[
              \#(tab(11, "acme/web-app · Pull request #482: Checkout redesign", active: true, mins: 0)),
              \#(tab(12, "acme/api-service · Actions · CI", mins: 6)),
              \#(tab(13, "acme/mobile · Issues", mins: 22)),
              \#(tab(14, "acme/infra · terraform plan", asleep: true, mins: 140))]},
            {"host":"localhost:3000","container":null,"tabs":2,"awake":2,"favIcon":null,"items":[
              \#(tab(21, "web-app — Checkout", mins: 1)), \#(tab(22, "web-app — Storybook", mins: 9))]},
            {"host":"docs.example.com","container":null,"tabs":2,"awake":0,"favIcon":null,"items":[
              \#(tab(31, "API reference", asleep: true, mins: 300)), \#(tab(32, "Deployment guide", asleep: true, mins: 410))]},
            {"host":"music.example.com","container":null,"tabs":1,"awake":0,"favIcon":null,"items":[
              \#(tab(41, "Focus playlist", pinned: true, audible: true, asleep: true, mins: 90))]}]},
          {"id":"brave","name":"Brave","connected":true,"lastReport":\#(now),"memoryMB":1240,"processCount":12,"tabs":3,"awake":1,"asleep":2,
           "sites":[{"host":"linear.app","container":null,"tabs":3,"awake":1,"favIcon":null,"items":[
              \#(tab(51, "Sprint 24 · Board", mins: 3)), \#(tab(52, "BIL-311 Billing webhooks", asleep: true, mins: 200)),
              \#(tab(53, "BIL-298 Retry policy", asleep: true, mins: 260))]}]}]}
        """#)
    }

    public func tabAction(browser: String, _ action: TabAction, tabIds: [Int]) async throws -> Int { tabIds.count }
    public func sleepTabs(browser: String, site: BrowserSite?) async throws -> Int { 3 }
    public func setBrowserSettings(_ s: BrowserSettings) async throws -> BrowserSettings { s }
    public func browserKey() async throws -> String { "demo" }

    public func tests() async throws -> [TestRun] {
        try Self.decode(#"""
        [{"pid":5210,"command":"pnpm test:e2e","source":"terminal","worktree":null,"claudePid":3310,"cwd":"/Users/dev/projects/web-app","repo":"web-app",
          "memoryMB":1460,"processCount":5}]
        """#)
    }

    public func stopTest(_ pid: Int, force: Bool) async throws {}
    public func stopAllTests(force: Bool) async throws -> [Int] { [5210] }

    public func engines() async throws -> EngineStatus {
        try Self.decode(#"""
        {"cliEngine":"docker","testcontainersEngine":"docker","warning":null,
         "engines":[{"id":"docker","name":"Docker Desktop","running":true,"footprintMB":4120},{"id":"kiri","name":"Kiri","running":false,"footprintMB":0}]}
        """#)
    }

    public func features() async throws -> FeatureFlags {
        try Self.decode(#"{"deskbridge":true,"kiri":false,"browserTabs":true,"testdb":true}"#)
    }

    public func setFeatures(_ f: FeatureFlags) async throws -> FeatureFlags { f }

    public func bridge() async throws -> BridgeStatus {
        BridgeStatus(host: "dev@linux-box.local", connected: true, error: "", time: now / 1000, paused: false, socksPort: 1080, enabled: true)
    }

    public func bridgeAction(_ action: String, _ args: [String: String]) async throws -> BridgeActionResult {
        BridgeActionResult(ok: true, message: "Done")
    }

    public func profiles() async throws -> [Profile] {
        try Self.decode(#"""
        [{"signature":"web-app::pnpm test:e2e","p90MB":2100,"runs":58,"lastSeen":\#(ago(4)),"avgDurationMs":184000,"pinned":false,"runs7d":21,"trendPct":12,"lastPeakMB":1980},
         {"signature":"api-service::pnpm vitest run","p90MB":1800,"runs":143,"lastSeen":\#(ago(1)),"avgDurationMs":61000,"pinned":false,"runs7d":40,"trendPct":-6,"lastPeakMB":1650},
         {"signature":"api-service::pnpm build","p90MB":1300,"runs":77,"lastSeen":\#(ago(2)),"avgDurationMs":48000,"pinned":true,"runs7d":18,"trendPct":3,"lastPeakMB":1210},
         {"signature":"mobile::docker compose up","p90MB":2600,"runs":12,"lastSeen":\#(ago(30)),"avgDurationMs":95000,"pinned":false,"runs7d":5,"trendPct":null,"lastPeakMB":2450}]
        """#)
    }

    public func setPinned(_ signature: String, _ pinned: Bool) async throws {}

    public func limits() async throws -> Limits {
        try Self.decode(#"{"paused":false,"capNormal":2,"capPressured":1,"safetyMB":1024,"defaultEstimateMB":2048,"maxWaitSec":540}"#)
    }

    public func updateLimits(_ patch: LimitsPatch) async throws -> Limits { try await limits() }

    public func heavyRules() async throws -> HeavyRulesResponse {
        try Self.decode(#"""
        {"hookPrefixes":["pnpm","npm","npx","yarn","bun","jest","vitest","docker","kiri"],
         "rules":[
          {"id":"pkg-scripts","pattern":"\\b(pnpm|npm|yarn|bun)\\s+(run\\s+)?(test|build|e2e)[\\w:.-]*","enabled":true,"builtin":true,"description":"package-manager test / build / e2e scripts"},
          {"id":"jest","pattern":"\\bjest\\b","enabled":true,"builtin":true,"description":"Jest test runner"},
          {"id":"vitest","pattern":"\\bvitest\\b","enabled":true,"builtin":true,"description":"Vitest test runner"},
          {"id":"compose-up","pattern":"\\bdocker\\s+compose\\s+up\\b","enabled":true,"builtin":true,"description":"docker compose up"},
          {"id":"custom-gradle","pattern":"\\./gradlew\\s+(assemble|test)","enabled":true,"builtin":false,"description":"Android builds"}]}
        """#)
    }

    public func saveHeavyRules(_ rules: [HeavyRule]) async throws -> [HeavyRule] { rules }

    public func testHeavyRule(_ command: String) async throws -> RuleTestResult {
        try Self.decode(#"{"heavy":true,"ruleId":"pkg-scripts","signature":"<repo>::pnpm test","interceptedByHook":true}"#)
    }

    public func timeline(hours: Int) async throws -> [MinutePoint] {
        (0..<(hours * 60)).map { i in
            let t = Double(i)
            let used = 21000 + 5200 * sin(t / 70) + 2100 * sin(t / 11)
            return MinutePoint(ts: ago(Double(hours * 60 - i)), pressure: used > 27500 ? .warn : .normal, usedMB: used, swapUsedMB: used > 26000 ? 1600 : 300)
        }
    }

    public func jobEvents(hours: Int, limit: Int) async throws -> [JobEvent] {
        try Self.decode(#"""
        [{"ts":\#(ago(3.5)),"jobId":"a1","signature":"web-app::pnpm test:e2e","repo":"web-app","cwd":"/Users/dev/projects/web-app","session":"pid-3310","kind":"started","detail":null},
         {"ts":\#(ago(20)),"jobId":"j9","signature":"api-service::pnpm vitest run","repo":"api-service","cwd":"/Users/dev/projects/api-service","session":"pid-3530","kind":"finished",
          "detail":{"exitCode":0,"peakMB":1610,"waitedMs":42000,"position":null}},
         {"ts":\#(ago(48)),"jobId":"j8","signature":"mobile::docker compose up","repo":"mobile","cwd":"/Users/dev/projects/mobile","session":"pid-3640","kind":"queued",
          "detail":{"exitCode":null,"peakMB":null,"waitedMs":null,"position":2}}]
        """#)
    }

    public func runNow(_ id: String) async throws -> Job { try await queue().waiting[0] }
    public func moveJob(_ id: String, _ to: MoveDirection) async throws -> Job { try await queue().waiting[0] }
    public func cancelJob(_ id: String) async throws -> Job { try await queue().waiting[0] }

    public func testdb() async throws -> TestDbView {
        try Self.decode(#"""
        {"enabled":true,"disabledRepos":["legacy-dashboard"],
         "status":{"installed":{"postgres":"18.1","redis":"8.2"},"postgres":{"running":true,"port":54329,"version":"18.1"},"redis":{"running":true,"port":63799,"version":"8.2"}},
         "leases":[{"id":"L7","repo":"web-app","cwd":"/Users/dev/projects/web-app","pid":5210,"command":"pnpm test:e2e","database":"gov_lease_7f3a","redisIndex":3,"createdAt":\#(ago(3))}],
         "templates":[{"name":"tpl_web_app_9c1e","repo":"web-app","createdAt":\#(ago(2880)),"lastUsed":\#(ago(3))},
                      {"name":"tpl_api_service_41bd","repo":"api-service","createdAt":\#(ago(5000)),"lastUsed":\#(ago(20))}]}
        """#)
    }

    public func testdbAction(_ action: String, id: String?, repo: String?, enabled: Bool?) async throws {}
}

/// AppFamily has no public memberwise init; build one through JSON.
enum AppFamilyDemo {
    static func make(_ f: FamilyUsage, processes: [ProcessUsage]) -> AppFamily {
        let procs = (try? JSONEncoder().encode(processes)).flatMap { String(data: $0, encoding: .utf8) } ?? "[]"
        let json = #"{"family":"\#(f.family.rawValue)","processCount":\#(f.processCount),"footprintMB":\#(f.footprintMB),"compressedMB":\#(f.footprintMB * 0.12),"processes":\#(procs)}"#
        return (try? JSONDecoder().decode(AppFamily.self, from: Data(json.utf8)))!
    }
}
