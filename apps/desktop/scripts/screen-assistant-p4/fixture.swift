import AppKit
// Only a test surface. Text in the colored tiles is drawn into the view, with no AX label.
final class Cards: NSView {
    var second = false
    override func draw(_ dirtyRect: NSRect) {
        NSColor.white.setFill()
        bounds.fill()
        let content = second ? ["青山项目", "海风项目"] : ["海风项目", "青山项目"]
        for index in 0..<2 {
            let x = CGFloat(32 + index * 278)
            (index == 0 ? NSColor.systemOrange : NSColor.systemBlue).setFill()
            NSBezierPath(roundedRect: NSRect(x:x,y:130,width:252,height:138), xRadius:18, yRadius:18).fill()
            (content[index] as NSString).draw(at: NSPoint(x:x+30,y:185),withAttributes:[
                .font: NSFont.systemFont(ofSize:34,weight:.bold), .foregroundColor:NSColor.white])
        }
    }
}

@main struct Fixture {
    @MainActor static func main() {
        setbuf(stdout, nil)
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let w = NSWindow(contentRect: NSRect(x:120,y:220,width:594,height:302),styleMask:[.titled],backing:.buffered,defer:false)
        let cards = Cards(frame: w.contentView!.bounds)
        w.contentView = cards
        w.appearance = NSAppearance(named: .aqua)
        w.title = "视觉验收 · 样例数据"
        let button = NSButton(title:"导出报表", target:nil, action:nil)
        button.frame = NSRect(x:314,y:42,width:248,height:56)
        button.font = .systemFont(ofSize:20)
        cards.addSubview(button)
        let field = NSSecureTextField(frame:NSRect(x:32,y:50,width:246,height:36))
        field.stringValue = "TEST-FIELD"
        cards.addSubview(field)
        w.makeKeyAndOrderFront(nil)
        w.makeFirstResponder(button)
        app.activate(ignoringOtherApps: true)
        let feed = WindowFeed()
        let own = CommandLine.arguments.contains("--self")
        func printID(_ id: Int) { print("{\"number\":" + String(id) + "}") }
        DispatchQueue.main.asyncAfter(deadline:.now()+0.6) {
            printID(w.windowNumber)
            if own { feed.start(id:CGWindowID(w.windowNumber),pid:getpid(),bounds:w.frame) }
        }
        DispatchQueue.global().async {
            while let line = readLine() {
                DispatchQueue.main.async {
                    if line == "change" { cards.second.toggle(); cards.needsDisplay = true; return }
                    if line == "read" && own {
                        guard let frame = feed.frame else { print(feed.unavailable ? "failed" : "waiting");return }
                        let bounds = CGRect(origin:.zero,size:w.frame.size)
                        let rect = CGRect(x:32,y:bounds.height-86,width:246,height:36)
                        guard let read = WindowReading(frame:frame,bounds:bounds,masks:[rect]),
                              let jpeg = read.jpeg() else { print("analysis failed");return }
                        print(String(decoding: try! JSONSerialization.data(withJSONObject:[
                            "revision":read.revision,"labels":read.text.map { $0.label },"jpeg":jpeg
                        ]),as:UTF8.self))
                    }
                }
            }
            DispatchQueue.main.async { feed.stop();app.terminate(nil) }
        }
        app.run()
    }
}
