import AppKit

// An optional, owned window to try vision without recording any other app.
// Its two labels are drawn pixels. The swap button is a native AppKit control.
@MainActor final class GuideDemo: NSView {
    static var panel: NSWindow?
    private var swapped = false
    static func open() -> CGWindowID {
        close()
        let window = NSWindow(contentRect: NSRect(x:0,y:0,width:594,height:302),styleMask:[.borderless],backing:.buffered,defer:false)
        window.isReleasedWhenClosed = false
        window.animationBehavior = .none
        window.appearance = NSAppearance(named: .aqua)
        let cards = GuideDemo(frame: window.contentView!.bounds)
        window.contentView = cards
        window.title = "JuggleWork · 实时视觉试用"
        let button = NSButton(title:"交换项目", target:cards, action:#selector(swap))
        button.frame = NSRect(x:328,y:40,width:220,height:52)
        button.font = .systemFont(ofSize:18)
        button.setAccessibilityLabel("交换项目")
        cards.addSubview(button)
        window.center()
        window.orderFrontRegardless()
        panel = window
        return CGWindowID(window.windowNumber)
    }
    static func pressSwap(_ id: CGWindowID) -> Bool {
        guard let panel, panel.isVisible, CGWindowID(panel.windowNumber) == id,
              let button = panel.contentView?.subviews.first as? NSButton, button.title == "交换项目" else { return false }
        button.performClick(nil)
        return true
    }
    static func close() { panel?.orderOut(nil); panel = nil }
    @objc func swap() { swapped.toggle(); needsDisplay = true }
    override func draw(_ dirtyRect: NSRect) {
        NSColor.white.setFill()
        bounds.fill()
        let labels = swapped ? ["青山项目", "海风项目"] : ["海风项目", "青山项目"]
        for i in 0..<2 {
            let x = CGFloat(32 + i * 278)
            (i == 0 ? NSColor.systemOrange : NSColor.systemBlue).setFill()
            NSBezierPath(roundedRect: NSRect(x:x,y:130,width:252,height:138), xRadius:18, yRadius:18).fill()
            (labels[i] as NSString).draw(at: NSPoint(x:x+42,y:178), withAttributes:[
                .font: NSFont.systemFont(ofSize:34,weight:.bold), .foregroundColor:NSColor.white])
        }
        ("试问「橙色卡片上写的是什么？」" as NSString).draw(at:NSPoint(x:36,y:60),withAttributes:[
            .font:NSFont.systemFont(ofSize:16),.foregroundColor:NSColor.darkGray])
    }
}
