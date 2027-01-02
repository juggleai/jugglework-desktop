import AppKit
import ApplicationServices

private let guideRoles: Set<String> = [
    "AXButton", "AXMenuButton", "AXPopUpButton", "AXCheckBox", "AXRadioButton", "AXTab",
    "AXLink", "AXSearchField", "AXTextField", "AXComboBox", "AXSlider", "AXDisclosureTriangle"
]

struct GuideControl {
    let ref: String
    let role: String
    let label: String
    let bounds: CGRect
    let node: AXUIElement
    let parent: AXUIElement

    var summary: [String: String] { ["ref": ref, "role": role, "label": label] }

    func matches(in window: ProbeWindow) -> Bool {
        guard AXIsProcessTrusted(), window.current,
              let current = window.exactAXWindow(), CFEqual(parent, current),
              let updated = window.control(node, role: role, ref: ref, parent: parent) else { return false }
        return updated.label == label && updated.bounds == bounds
    }
}

extension ProbeWindow {
    var current: Bool { Self.lookup(pid: pid, id: id) == self }
    var name: String { NSRunningApplication(processIdentifier: pid)?.localizedName ?? bundle }

    static func permitsBinding(_ bundle: String) -> Bool {
        !["terminal", "iterm", "1password", "keychain", "passwords", "bitwarden", "keepass", "securityagent", "systempreferences"].contains(where: bundle.lowercased().contains)
    }

    static func visibleWindows() -> [ProbeWindow] {
        let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        var result: [ProbeWindow] = []
        for row in rows {
            guard row[kCGWindowLayer as String] as? Int == 0,
                  let pid = row[kCGWindowOwnerPID as String] as? pid_t, pid != getppid(), pid != getpid(),
                  NSRunningApplication(processIdentifier: pid)?.activationPolicy == .regular,
                  let id = row[kCGWindowNumber as String] as? CGWindowID,
                  let window = lookup(pid: pid, id: id), window.bounds.width > 80, window.bounds.height > 60,
                  permitsBinding(window.bundle) else { continue }
            result.append(window)
            if result.count >= 50 { break }
        }
        return result
    }

    // Work entirely in Quartz global points, including displays left of or above the primary.
    func uncovered(_ rect: CGRect, checkingCalculatorWindow: Bool = false, fontSearch: CGRect? = nil) -> Bool {
        guard bounds.contains(rect),
              let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return false }
        for row in rows {
            if row[kCGWindowNumber as String] as? CGWindowID == id { return true }
            guard row[kCGWindowOwnerPID as String] as? pid_t != getpid(),
                  row[kCGWindowLayer as String] as? Int == 0,
                  let dictionary = row[kCGWindowBounds as String] as? [String: Any],
                  let other = CGRect(dictionaryRepresentation: dictionary as CFDictionary) else { continue }
            if !other.intersects(rect) { continue }
            // Font Book presents its search suggestions as a separate window
            // underneath the focused toolbar field. Never exempt another app
            // or a surface over the actual field, or allow this for scrolling.
            if let field = fontSearch, rect == bounds, operationApp == "fonts",
               row[kCGWindowOwnerPID as String] as? pid_t == pid,
               other.minY >= field.maxY - 1, other.minY <= bounds.minY + 90,
               abs(other.maxX - bounds.maxX) <= 24, other.width < bounds.width / 2,
               other.height < bounds.height, other.contains(CGPoint(x:field.midX,y:other.midY)) {
                continue
            }
            // macOS places Calculator's own sharing badge in a second layer-0
            // window (66 × 20 pt at 16,16). Only the full-window preflight may
            // accept it. Keep the independent, strict per-key check at commit.
            if checkingCalculatorWindow, rect == bounds, operationApp == "calculator",
               row[kCGWindowOwnerPID as String] as? pid_t == pid,
               other == CGRect(x: bounds.minX + 16, y: bounds.minY + 16, width: 66, height: 20) {
                continue
            }
            return false
        }
        return false
    }

    func exactAXWindow() -> AXUIElement? {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.2)
        guard let windows = attribute(app, kAXWindowsAttribute) as? [AXUIElement] else { return nil }
        let candidates = windows.filter { frame($0) == bounds }
        return candidates.count == 1 ? candidates[0] : nil
    }

    func control(_ node: AXUIElement, role: String, ref: String, parent: AXUIElement) -> GuideControl? {
        guard guideRoles.contains(role), attribute(node, kAXRoleAttribute) as? String == role,
              attribute(node, kAXSubroleAttribute) as? String != "AXSecureTextField",
              let rect = frame(node), !rect.isEmpty, bounds.contains(rect) else { return nil }
        if CommandLine.arguments.contains("--generic-controls") &&
            (role == "AXSearchField" || attribute(node,kAXSubroleAttribute) as? String == "AXSearchField") {
            return GuideControl(ref:ref, role:role, label:"搜索框", bounds:rect, node:node, parent:parent)
        }
        let labels = [kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute]
        guard let label = labels.compactMap({ attribute(node, $0) as? String })
            .map({ $0.trimmingCharacters(in: .whitespacesAndNewlines) })
            .first(where: { !$0.isEmpty && $0.utf16.count <= 64 && !$0.contains("\n") }),
              !["password", "passcode", "密码", "验证码", "口令"].contains(where: label.lowercased().contains)
        else { return nil }
        return GuideControl(ref: ref, role: role, label: label, bounds: rect, node: node, parent: parent)
    }

    func guideControls() -> (status: String, controls: [GuideControl], masks: [CGRect]?, display: CalculatorReading?) {
        guard AXIsProcessTrusted() else { return ("permission_denied", [], nil, nil) }
        guard let window = exactAXWindow() else { return ("ambiguous_or_missing", [], nil, nil) }
        let end = ProcessInfo.processInfo.systemUptime + 1.5
        var queue = [window], index = 0
        var result: [GuideControl] = []
        var masks: [CGRect] = []
        var complete = true
        let calculator = operationApp == "calculator"
        var display: CalculatorReading?
        while index < queue.count && ProcessInfo.processInfo.systemUptime < end {
            let node = queue[index]
            index += 1
            guard let role = attribute(node, kAXRoleAttribute) as? String else { complete = false; continue }
            if calculator && role == "AXScrollArea", let current = CalculatorReading(node,window:self) {
                if display != nil { complete = false }
                display = current
            }
            let secure = role == "AXSecureTextField" || attribute(node, kAXSubroleAttribute) as? String == "AXSecureTextField"
            let input = ["AXTextField", "AXComboBox", "AXSearchField", "AXTextArea"].contains(role)
            if secure || input {
                if let rect = frame(node), !rect.isEmpty { masks.append(rect) } else { complete = false }
                if secure || role == "AXTextArea" { continue }
            }
            if result.count < 80, let item = control(node, role: role, ref: "e\(result.count + 1)", parent: window) { result.append(item) }
            if input { continue }
            if let children = attribute(node, kAXChildrenAttribute) as? [AXUIElement] {
                if children.count > 500 - queue.count { complete = false }
                queue.append(contentsOf: children.prefix(500 - queue.count))
            }
        }
        return (result.isEmpty ? "no_controls" : "available", result, complete && index == queue.count ? masks : nil, display)
    }
}

@MainActor
final class GuideOverlay {
    static let shared = GuideOverlay()
    private var panel: NSPanel?
    private var timer: Timer?
    func clear() {
        timer?.invalidate()
        timer = nil
        panel?.orderOut(nil)
        panel = nil
    }

    func show(_ window: ProbeWindow, _ rect: CGRect, _ control: GuideControl?, valid: @escaping () -> Bool = { true }) -> Bool {
        clear()
        guard valid(), window.current, window.uncovered(rect), let primary = NSScreen.screens.first else { return false }
        let frame = NSRect(x: rect.minX, y: primary.frame.maxY - rect.maxY, width: rect.width, height: rect.height)
        let p = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        p.hidesOnDeactivate = false
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = false
        p.ignoresMouseEvents = true
        p.level = .floating
        p.collectionBehavior = [.canJoinAllSpaces, .ignoresCycle, .fullScreenAuxiliary]
        p.contentView?.wantsLayer = true
        p.contentView?.layer?.cornerRadius = 9
        p.contentView?.layer?.borderWidth = 4
        p.contentView?.layer?.borderColor = NSColor.systemOrange.cgColor
        p.orderFrontRegardless()
        panel = p
        let until = ProcessInfo.processInfo.systemUptime + 3
        timer = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { _ in
            MainActor.assumeIsolated {
                if ProcessInfo.processInfo.systemUptime >= until || !valid() || !window.current || !window.uncovered(rect) ||
                    (control != nil && control?.matches(in: window) != true) {
                    self.clear()
                }
            }
        }
        return p.isVisible
    }
}
