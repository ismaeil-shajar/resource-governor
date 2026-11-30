import Foundation

public enum Format {
    /// MB → "9.2G"
    public static func gb(_ mb: Double) -> String {
        String(format: "%.1fG", mb / 1024)
    }

    /// "18.0 / 19.0G"
    public static func swap(_ s: Snapshot) -> String {
        String(format: "%.1f / %.1fG", s.swapUsedMB / 1024, s.swapTotalMB / 1024)
    }

    /// Activity Monitor-style used memory as a percent of RAM.
    public static func usedPercent(_ s: Snapshot) -> Int {
        guard s.totalRamMB > 0 else { return 0 }
        return Int((s.usedMB / s.totalRamMB * 100).rounded())
    }

    /// Short process name from full args. Absolute paths may contain spaces, so they run
    /// up to the first " -" flag; relative commands end at the first space.
    public static func processName(_ args: String) -> String {
        let executable: Substring
        if args.hasPrefix("/") {
            executable = args.range(of: " -").map { args[..<$0.lowerBound] } ?? Substring(args)
        } else {
            executable = args.split(separator: " ").first ?? Substring(args)
        }
        let name = executable.split(separator: "/").last.map(String.init) ?? args
        return friendlyName(name)
    }

    /// Names that mean nothing to a person: the container VM and Claude's versioned binary (".../versions/2.1.332").
    static func friendlyName(_ name: String) -> String {
        if name == "com.apple.Virtualization.VirtualMachine" { return "Container VM" }
        if name.range(of: #"^\d+\.\d+\.\d+$"#, options: .regularExpression) != nil { return "claude" }
        return name
    }

    /// 45 → "45s", 240 → "4m", 4320 → "1h 12m", 183600 → "2d 3h"
    public static func duration(_ seconds: Double) -> String {
        let s = Int(seconds.rounded())
        if s < 60 { return "\(s)s" }
        if s < 3600 { return "\(s / 60)m" }
        if s < 86400 { return s % 3600 / 60 == 0 ? "\(s / 3600)h" : "\(s / 3600)h \(s % 3600 / 60)m" }
        return s % 86400 / 3600 == 0 ? "\(s / 86400)d" : "\(s / 86400)d \(s % 86400 / 3600)h"
    }

    /// < 1 GB → "850 MB", else "2.0G"
    public static func mb(_ mb: Double) -> String {
        mb < 1024 ? "\(Int(mb.rounded())) MB" : gb(mb)
    }
}
