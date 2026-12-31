// Read-only preflight. Require a single standard Calculator. Do not print or
// save its value. Verify that we can resolve the display and unique keypad.
import AppKit
@main struct Readout {
    static func main() {
        let list = ProbeWindow.visibleWindows().filter { $0.operationApp == "calculator" }
        guard list.count == 1, let window = list.first else { print("Need one visible calculator"); exit(2) }
        if CommandLine.arguments.contains("--visibility") {
            // Classify overlapping surfaces for the focus regression without recording desktop content.
            print("full",window.uncovered(window.bounds),"preflight",window.uncovered(window.bounds, checkingCalculatorWindow: true),
                  "keypad",window.uncovered(window.bounds.insetBy(dx:8,dy:60)))
            let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements], kCGNullWindowID) as? [[String:Any]]
            for row in rows ?? [] {
                if row[kCGWindowNumber as String] as? CGWindowID == window.id { break }
                guard row[kCGWindowLayer as String] as? Int == 0,
                      let pid = row[kCGWindowOwnerPID as String] as? pid_t,
                      let dict = row[kCGWindowBounds as String] as? [String:Any],
                      let rect = CGRect(dictionaryRepresentation:dict as CFDictionary),
                      window.bounds.intersects(rect) else { continue }
                let app = NSRunningApplication(processIdentifier: pid)
                let system = app?.executableURL?.path.hasPrefix("/System/") == true
                print("above",pid == window.pid ? "self" : system ? app?.bundleIdentifier ?? "system" : "other",
                      "extent",rect.width-window.bounds.width,rect.height-window.bounds.height,
                      "offset",rect.minX-window.bounds.minX,rect.minY-window.bounds.minY)
            }
            return
        }
        var ms: [Int] = []
        for _ in 0..<8 {
            let start = ProcessInfo.processInfo.systemUptime
            let ax = window.guideControls()
            guard ax.masks != nil, let display = ax.display, !display.value.isEmpty,
                  ax.controls.filter({$0.label=="7"}).count == 1 else { print("No readable display or keypad"); exit(3) }
            ms.append(Int((ProcessInfo.processInfo.systemUptime-start)*1000))
        }
        print("{\"matchedDisplay\":true,\"matchedSeven\":true,\"scanMs\":\(ms)}")
    }
}
