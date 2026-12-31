// Separate native host for P0. Receives no input commands, only reports event counts.
import AppKit
import Foundation

final class Fixture: NSObject, NSWindowDelegate {
    let window = NSWindow(contentRect: NSRect(x: 190, y: 170, width: 380, height: 310),
                          styleMask: [.titled], backing: .buffered, defer: false)
    var click = 0, key = 0, focus = 0, wheel = 0
    var monitor: Any?

    func start() {
        window.title = "季度报表"
        window.delegate = self
        let button = NSButton(title: "导出报表", target: self, action: #selector(hit))
        button.frame = NSRect(x: 80, y: 105, width: 220, height: 90)
        window.contentView?.addSubview(button)
        monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .keyDown, .scrollWheel]) { [self] event in
            switch event.type {
            case .keyDown: key += 1
            case .scrollWheel: wheel += 1
            default: click += 1
            }
            return event
        }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        report()
    }
    @objc func hit() { click += 1 }
    func windowDidBecomeKey(_ notification: Notification) { focus += 1 }
    func windowDidResignKey(_ notification: Notification) { focus += 1 }
    func report() {
        let record = ["id": window.windowNumber, "click": click, "key": key, "focus": focus, "wheel": wheel]
        print(String(decoding: try! JSONEncoder().encode(record), as: UTF8.self))
    }
}
setbuf(stdout, nil)
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let fixture = Fixture()
DispatchQueue.main.async { fixture.start() }
DispatchQueue.global().async {
    while readLine() != nil { DispatchQueue.main.async { fixture.report() } }
    DispatchQueue.main.async { NSApp.terminate(nil) }
}
app.run()
