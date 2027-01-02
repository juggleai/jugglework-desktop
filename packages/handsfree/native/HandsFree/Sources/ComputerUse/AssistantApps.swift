import AppKit
import ApplicationServices
import Security

// Neither speech nor a renderer can supply an executable path, a URL or launch arguments.
struct AssistantApp {
    let rawValue: String
    let identifier: String
    let url: URL
    let labels: [String]
    private let signature: Data?

    private init(_ key: String, _ id: String, _ name: String, _ directory: String = "/System/Applications") {
        rawValue = key
        identifier = id
        url = URL(fileURLWithPath: directory).appendingPathComponent(name + ".app")
        labels = []
        signature = nil
    }

    static let builtins = [
        AssistantApp("calculator", "com.apple.calculator", "Calculator"),
        AssistantApp("clock", "com.apple.clock", "Clock"),
        AssistantApp("fonts", "com.apple.FontBook", "Font Book"),
        AssistantApp("finder", "com.apple.finder", "Finder", "/System/Library/CoreServices"),
        AssistantApp("safari", "com.apple.Safari", "Safari", "/Applications"),
        AssistantApp("chrome", "com.google.Chrome", "Google Chrome", "/Applications"),
        AssistantApp("editor", "com.apple.TextEdit", "TextEdit")
    ]

    // Immutable for the life of this helper. Refresh starts a new helper and invalidates old keys.
    static let directory: [Self] = {
        guard CommandLine.arguments.contains("--app-directory"),
              CommandLine.arguments.contains("--cross-app") else { return [] }
        let files = FileManager.default
        let folders = ["/System/Applications", "/Applications", files.homeDirectoryForCurrentUser.path + "/Applications"]
        var candidates: [Self] = []
        if CommandLine.arguments.contains("--generic-controls"),
           let monitor = AssistantApp(discovered: URL(fileURLWithPath: "/System/Applications/Utilities/Activity Monitor.app")),
           monitor.identifier == "com.apple.ActivityMonitor" { candidates.append(monitor) }
        for folder in folders {
            let root = URL(fileURLWithPath: folder)
            guard root.resolvingSymlinksInPath().path == folder,
                  let urls = try? files.contentsOfDirectory(at: root, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles]) else { continue }
            for url in urls where url.pathExtension == "app" {
                if let app = AssistantApp(discovered: url) { candidates.append(app) }
            }
        }
        let grouped = Dictionary(grouping: candidates, by: { $0.identifier.lowercased() })
        return candidates.filter { grouped[$0.identifier.lowercased()]?.count == 1 }
    }()

    private init?(discovered url: URL) {
        guard url.resolvingSymlinksInPath().path == url.path, let bundle = Bundle(url: url),
              let id = bundle.bundleIdentifier, !id.isEmpty, id.count <= 160,
              ProbeWindow.permitsBinding(id),
              !Self.builtins.contains(where: { $0.identifier.lowercased() == id.lowercased() }),
              !id.lowercased().hasPrefix("com.juggleai.jugglework"),
              !["com.apple.terminal", "com.googlecode.iterm2", "com.apple.automator", "com.apple.shortcuts",
                "com.apple.passwords", "com.apple.keychainaccess", "com.apple.exposelauncher",
                "com.apple.backup.launcher"].contains(id.lowercased()),
              bundle.infoDictionary?["CFBundlePackageType"] as? String == "APPL",
              bundle.infoDictionary?["LSUIElement"] as? Bool != true,
              bundle.infoDictionary?["LSBackgroundOnly"] as? Bool != true,
              bundle.executableURL != nil,
              let hash = Self.signedIdentity(url, id, full: false) else { return nil }
        let names = [bundle.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String,
                     bundle.object(forInfoDictionaryKey: "CFBundleName") as? String,
                     url.deletingPathExtension().lastPathComponent].compactMap { $0 }
        guard !names.isEmpty else { return nil }
        rawValue = "local-" + UUID().uuidString
        identifier = id
        self.url = url
        labels = names
        signature = hash
    }

    // Check the signed identifier and pin the code directory at discovery.
    // Recheck the same executable and its resources before opening it.
    private static func signedIdentity(_ url: URL, _ id: String, full: Bool) -> Data? {
        var code: SecStaticCode?
        var requirement: SecRequirement?
        var info: CFDictionary?
        let flags = SecCSFlags(rawValue: full ? 0 : kSecCSBasicValidateOnly)
        guard SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess, let code,
              SecRequirementCreateWithString("anchor apple generic" as CFString, [], &requirement) == errSecSuccess, let requirement,
              SecStaticCodeCheckValidity(code, flags, requirement) == errSecSuccess,
              SecCodeCopySigningInformation(code, [], &info) == errSecSuccess,
              let fields = info as? [String: Any],
              fields[kSecCodeInfoIdentifier as String] as? String == id else { return nil }
        return fields[kSecCodeInfoUnique as String] as? Data
    }

    static func lookup(_ name: String) -> Self? {
        builtins.first { $0.rawValue == name } ?? directory.first { $0.rawValue == name }
    }

    var installed: Bool {
        let resolved = url.resolvingSymlinksInPath()
        if let signature {
            return resolved.path == url.path && Self.signedIdentity(url, identifier, full: true) == signature
        }
        if rawValue == "chrome" {
            guard resolved.path == url.path else { return false }
            var code: SecStaticCode?
            var requirement: SecRequirement?
            guard SecStaticCodeCreateWithPath(resolved as CFURL, [], &code) == errSecSuccess, let code,
                  SecRequirementCreateWithString(#"anchor apple generic and identifier "com.google.Chrome" and certificate leaf[subject.OU] = "EQHXZ8M8AV""# as CFString, [], &requirement) == errSecSuccess, let requirement,
                  SecStaticCodeCheckValidity(code, [], requirement) == errSecSuccess else { return false }
        }
        return Bundle(url: resolved)?.bundleIdentifier == identifier
    }

    static func identify(_ app: NSRunningApplication?) -> Self? {
        guard let app, !app.isTerminated else { return nil }
        let path = app.bundleURL?.resolvingSymlinksInPath().path
        func matches(_ candidate: Self) -> Bool {
            app.bundleIdentifier == candidate.identifier && path == candidate.url.resolvingSymlinksInPath().path
        }
        return builtins.first(where: matches) ?? directory.first(where: matches)
    }

    // Called on the serial probe queue, never the main event loop. Activation is
    // issued once. Poll only for the same standard, frontmost, focused window.
    func activate() throws -> ProbeWindow {
        guard Intervention.shared.enabled, AXIsProcessTrusted() else { throw OperationFailure.permission }
        let epoch = Intervention.shared.generation
        guard installed else { throw OperationFailure.unsupported }
        let started = ProcessInfo.processInfo.systemUptime
        let launch = Launch()
        DispatchQueue.main.async {
            guard epoch == Intervention.shared.generation else { launch.done.signal(); return }
            let configuration = NSWorkspace.OpenConfiguration()
            configuration.activates = true
            NSWorkspace.shared.openApplication(at: self.url, configuration: configuration) { app, _ in
                launch.app = app
                launch.done.signal()
            }
        }
        guard launch.done.wait(timeout: .now() + 6) == .success,
              let app = launch.app, Self.identify(app)?.rawValue == rawValue else { throw OperationFailure.unsupported }
        var candidate: ProbeWindow?
        var stableSince = ProcessInfo.processInfo.systemUptime
        // Font Book can rebuild its first window and toolbar after launch.
        let stableFor = rawValue == "fonts" ? 0.36 : (CommandLine.arguments.contains("--generic-controls") ? 0.18 : 0.085)
        var lastFailure = OperationFailure.window_focus
        while ProcessInfo.processInfo.systemUptime - started < 7 {
            guard !app.isTerminated else { throw OperationFailure.changed }
            let pid = app.processIdentifier
            let windows = ProbeWindow.visibleWindows().filter { $0.pid == pid && $0.operationApp == rawValue }
            var focused: [ProbeWindow] = []
            for window in windows {
                do { _ = try window.focusedWindow(allowSearchPanel: rawValue == "fonts"); focused.append(window) }
                catch let failure as OperationFailure { lastFailure = failure }
            }
            if focused.count == 1, let only = focused.first {
                if only != candidate {
                    candidate = only
                    stableSince = ProcessInfo.processInfo.systemUptime
                } else if ProcessInfo.processInfo.systemUptime - stableSince >= stableFor { return only }
            } else {
                candidate = nil
                if focused.count > 1 { throw OperationFailure.ambiguous }
            }
            Thread.sleep(forTimeInterval: 0.095)
        }
        throw lastFailure
    }

    private final class Launch: @unchecked Sendable {
        let done = DispatchSemaphore(value: 0)
        var app: NSRunningApplication?
    }
}
