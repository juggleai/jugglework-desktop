import AppKit
import ApplicationServices

// Neither speech nor a renderer can supply an executable path, a URL or launch arguments.
enum AssistantApp: String, CaseIterable {
    case calculator, clock, fonts

    private var identity: (id: String, file: String) {
        switch self {
        case .calculator: return ("com.apple.calculator", "Calculator")
        case .clock: return ("com.apple.clock", "Clock")
        case .fonts: return ("com.apple.FontBook", "Font Book")
        }
    }
    private var path: String { "/System/Applications/" + identity.file + ".app" }

    static func identify(_ app: NSRunningApplication?) -> Self? {
        guard let app, !app.isTerminated else { return nil }
        return allCases.first { app.bundleIdentifier == $0.identity.id && app.bundleURL?.standardizedFileURL.path == $0.path }
    }

    // Called on the serial probe queue, never the main event loop. Activation is
    // issued once. Poll only for the same standard, frontmost, focused window.
    func activate() throws -> ProbeWindow {
        guard Intervention.shared.enabled, AXIsProcessTrusted() else { throw OperationFailure.permission }
        let epoch = Intervention.shared.generation
        let started = ProcessInfo.processInfo.systemUptime
        let launch = Launch()
        DispatchQueue.main.async {
            guard epoch == Intervention.shared.generation else { launch.done.signal(); return }
            let configuration = NSWorkspace.OpenConfiguration()
            configuration.activates = true
            NSWorkspace.shared.openApplication(at: URL(fileURLWithPath: self.path), configuration: configuration) { app, _ in
                launch.app = app
                launch.done.signal()
            }
        }
        guard launch.done.wait(timeout: .now() + 6) == .success,
              let app = launch.app, Self.identify(app) == self else { throw OperationFailure.unsupported }
        var candidate: ProbeWindow?
        var lastFailure = OperationFailure.window_focus
        while ProcessInfo.processInfo.systemUptime - started < 9 {
            guard !app.isTerminated else { throw OperationFailure.changed }
            let pid = app.processIdentifier
            let windows = ProbeWindow.visibleWindows().filter { $0.pid == pid && $0.operationApp == rawValue }
            var focused: [ProbeWindow] = []
            for window in windows {
                do { _ = try window.focusedWindow(allowSearchPanel: self == .fonts); focused.append(window) }
                catch let failure as OperationFailure { lastFailure = failure }
            }
            if focused.count == 1, let only = focused.first {
                if only == candidate { return only }
                candidate = only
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
