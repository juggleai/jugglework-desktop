import AppKit
import ApplicationServices
import Darwin

// The lock covers the confirmation interval and is released on timeout/cancel or process exit.
final class ComputerUseLease {
    private let fd: Int32
    init?() {
        let path = FileManager.default.temporaryDirectory.appendingPathComponent("jugglework-computer-use.lock").path
        let f = open(path, O_CREAT | O_CLOEXEC | O_NOFOLLOW | O_RDWR, 0o600)
        guard f >= 0 else { return nil }
        var st = stat()
        guard fstat(f, &st) == 0, st.st_uid == getuid(), (st.st_mode & S_IFMT) == S_IFREG,
              flock(f, LOCK_EX | LOCK_NB) == 0 else { Darwin.close(f); return nil }
        fd = f
    }
    deinit { Darwin.close(fd) }
}

// An older helper cannot honor our flock. Compare only matching helper binaries,
// without reading process arguments or recording the process list.
private func compatibleHelpers() -> Bool {
    guard let executable = Bundle.main.executableURL?.resolvingSymlinksInPath().path else { return false }
    var file = stat()
    guard stat(executable, &file) == 0 else { return false }
    let estimate = proc_listallpids(nil, 0)
    guard estimate > 0 else { return false }
    var pids = [pid_t](repeating: 0, count: Int(estimate) + 128)
    let bytes = Int32(pids.count * MemoryLayout<pid_t>.size)
    let count = proc_listallpids(&pids, bytes)
    guard count > 0, count < pids.count else { return false }
    var name = [CChar](repeating: 0, count: 128)
    for pid in pids.prefix(Int(count)) where pid > 0 && pid != getpid() {
        guard proc_name(pid, &name, 128) > 0,
              ["ComputerUse", "HandsFreeComputerUse"].contains(String(cString: name)) else { continue }
        var peer = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &peer, size) == size else { continue }
        if peer.pbi_uid != getuid() { continue }
        var path = [CChar](repeating: 0, count: 4096)
        guard proc_pidpath(pid, &path, 4096) > 0, String(cString: path) == executable,
              Double(peer.pbi_start_tvsec) + Double(peer.pbi_start_tvusec) / 1e6 >=
                Double(file.st_mtimespec.tv_sec) + Double(file.st_mtimespec.tv_nsec) / 1e9 else { return false }
    }
    return true
}

// Independent of the serial AX worker. No key text, coordinates or screenshots are collected.
final class Intervention: @unchecked Sendable {
    static let shared = Intervention()
    private let lock = NSLock()
    private var count = 0
    private var listening = false
    func enable() { lock.withLock { listening = true } }
    func cancel() { lock.withLock { count &+= 1 } }
    var generation: Int { lock.withLock { count } }
    var enabled: Bool { lock.withLock { listening } }
}

enum OperationFailure: String, Error {
    case unsupported, ambiguous, focus, changed, busy, expired, interrupted, unknown, permission, initial
    case background, window_focus, sheet, obscured
}

private let keys = ["0":"Zero", "1":"One", "2":"Two", "3":"Three", "4":"Four", "5":"Five",
                    "6":"Six", "7":"Seven", "8":"Eight", "9":"Nine", "+":"Add", "-":"Subtract",
                    "*":"Multiply", "/":"Divide", "=":"Equals"]

extension ProbeWindow {
    var operationApp: String? {
        AssistantApp.identify(NSRunningApplication(processIdentifier: pid))?.rawValue
    }

    // Called only on explicit start. Subsequent checks never reactivate a background app.
    func checkCalculatorFocus(raise: Bool) throws {
        guard operationApp == "calculator", current else { throw OperationFailure.changed }
        guard Intervention.shared.enabled, AXIsProcessTrusted() else { throw OperationFailure.permission }
        if raise {
            guard let window = exactAXWindow(),
                  attribute(window, kAXSubroleAttribute) as? String == "AXStandardWindow" else {
                throw OperationFailure.window_focus
            }
            guard (attribute(window, "AXSheets") as? [AXUIElement] ?? []).isEmpty else { throw OperationFailure.sheet }
            let app = AXUIElementCreateApplication(pid)
            AXUIElementSetMessagingTimeout(app, 0.2)
            if NSWorkspace.shared.frontmostApplication?.processIdentifier != pid {
                _ = AXUIElementSetAttributeValue(app, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
            }
            if current { _ = AXUIElementPerformAction(window, kAXRaiseAction as CFString) }
        }
        _ = try focusedWindow()
    }

    func focusedWindow(allowSearchPanel: Bool = false) throws -> AXUIElement {
        guard Intervention.shared.enabled, AXIsProcessTrusted() else { throw OperationFailure.permission }
        guard current, operationApp != nil else { throw OperationFailure.changed }
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.2)
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { throw OperationFailure.background }
        guard let window = exactAXWindow(), attribute(window, kAXSubroleAttribute) as? String == "AXStandardWindow"
        else { throw OperationFailure.window_focus }
        guard (attribute(window, "AXSheets") as? [AXUIElement] ?? []).isEmpty else { throw OperationFailure.sheet }
        guard let focus = attribute(app, kAXFocusedWindowAttribute), CFEqual(window, focus)
        else { throw OperationFailure.window_focus }
        var search: CGRect?
        if allowSearchPanel, operationApp == "fonts" {
            let fields = try nodes(window).filter {
                attribute($0,kAXSubroleAttribute) as? String == "AXSearchField" &&
                attribute($0,kAXFocusedAttribute) as? Bool == true
            }
            if fields.count == 1 { search = frame(fields[0]) }
        }
        guard uncovered(bounds, checkingCalculatorWindow: operationApp == "calculator", fontSearch: search) else {
            throw OperationFailure.obscured
        }
        return window
    }

    fileprivate func nodes(_ root: AXUIElement) throws -> [AXUIElement] {
        var queue = [root], i = 0
        while i < queue.count {
            let node = queue[i]
            i += 1
            let role = attribute(node, kAXRoleAttribute) as? String ?? ""
            if ["AXTable","AXOutline","AXGrid","AXList","AXTextField","AXTextArea","AXButton","AXCollection","AXStaticText"].contains(role) { continue }
            let children = attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? []
            guard queue.count + children.count <= 400 else { throw OperationFailure.ambiguous }
            queue += children
        }
        return queue
    }
}

private func unique(_ nodes: [AXUIElement], _ match: (AXUIElement) -> Bool) throws -> AXUIElement {
    let candidates = nodes.filter(match)
    guard candidates.count == 1 else { throw OperationFailure.ambiguous }
    return candidates[0]
}

private struct Observation {
    let window: AXUIElement
    let control: AXUIElement
    let bounds: CGRect
    let value: String
    let result: Bool
    let page: String

    init(_ target: ProbeWindow, kind: String, argument: String) throws {
        let root = try target.focusedWindow(allowSearchPanel: ["searchFonts", "clearSearch"].contains(kind))
        window = root
        func str(_ e: AXUIElement, _ k: String) -> String { target.attribute(e, k) as? String ?? "" }
        func role(_ e: AXUIElement) -> String { str(e, kAXRoleAttribute) }
        func ident(_ e: AXUIElement) -> String { str(e, kAXIdentifierAttribute) }
        if kind.hasPrefix("ax") {
            let found = try GenericControl.resolve(target, root:root, kind:kind, argument:argument)
            control = found.element
            bounds = found.rect
            value = found.value
            page = str(root,kAXTitleAttribute) + "\u{0}" + found.label
            result = false
            return
        }
        let nodes = try target.nodes(root)
        var scrollArea: AXUIElement?
        page = str(root, kAXTitleAttribute)
        switch (target.operationApp, kind) {
        case ("calculator", "press"):
            guard let id = keys[argument], nodes.contains(where: { ident($0) == "Mode: basic; unitConversion: false" }) else { throw OperationFailure.unsupported }
            let keypad = try unique(nodes) { ident($0) == "CalculatorKeypadView" }
            let controls = try target.nodes(keypad)
            control = try unique(controls) { role($0) == "AXButton" && ident($0) == id }
            let display = try unique(controls) { role($0) == "AXScrollArea" && ident($0).hasPrefix("StandardInputView;value:") }
            let raw = String(ident(display).dropFirst("StandardInputView;value:".count))
            value = raw.replacingOccurrences(of: " ", with: "").replacingOccurrences(of: "−", with: "-")
                .replacingOccurrences(of: "×", with: "*").replacingOccurrences(of: "÷", with: "/")
                .replacingOccurrences(of: ",", with: "")
            guard !value.isEmpty, value.count <= 30, value.allSatisfy({ "0123456789.+-*/".contains($0) }) else { throw OperationFailure.unknown }
            result = controls.contains { ident($0) == "StandardResultView" }
        case ("clock", "tab"):
            let tabs = ["world": ["世界时钟", "World Clock"], "alarm": ["闹钟", "Alarm", "Alarms"],
                        "stopwatch": ["秒表", "Stopwatch"], "timer": ["计时器", "Timer", "Timers"]]
            guard let labels = tabs[argument] else { throw OperationFailure.unsupported }
            let toolbar = try unique(nodes) { role($0) == "AXToolbar" }
            control = try unique(try target.nodes(toolbar)) {
                role($0) == "AXRadioButton" && (labels.contains(str($0,kAXDescriptionAttribute)) ||
                                              labels.contains(str($0,kAXTitleAttribute)))
            }
            guard let selected = target.attribute(control,kAXValueAttribute) as? NSNumber else {
                throw OperationFailure.unknown
            }
            value = selected.boolValue ? "1" : "0"
            result = false
        case ("fonts", "fill"), ("fonts", "searchFonts"), ("fonts", "clearSearch"):
            guard argument.count <= 48, argument.range(of: #"^[\p{L}\p{N} ._-]+$"#, options: .regularExpression) != nil,
                  argument.rangeOfCharacter(from: .newlines) == nil else { throw OperationFailure.unsupported }
            let toolbar = try unique(nodes) { role($0) == "AXToolbar" }
            control = try unique(try target.nodes(toolbar)) { role($0) == "AXTextField" && str($0,kAXSubroleAttribute) == "AXSearchField" }
            var settable = DarwinBoolean(false)
            guard AXUIElementIsAttributeSettable(control, kAXValueAttribute as CFString, &settable) == .success,
                  settable.boolValue, let old = target.attribute(control,kAXValueAttribute) as? String else { throw OperationFailure.unsupported }
            value = old
            result = false
        case ("fonts", "scroll"), ("editor", "scroll"):
            guard ["up", "down"].contains(argument) else { throw OperationFailure.unsupported }
            let area = try unique(nodes) { role($0) == "AXScrollArea" && target.attribute($0,kAXVerticalScrollBarAttribute) != nil }
            guard let bar = target.attribute(area, kAXVerticalScrollBarAttribute),
                  CFGetTypeID(bar) == AXUIElementGetTypeID(),
                  let position = target.attribute(bar as! AXUIElement, kAXValueAttribute) as? NSNumber else { throw OperationFailure.unknown }
            control = bar as! AXUIElement
            scrollArea = area
            guard (0...1).contains(position.doubleValue) else { throw OperationFailure.unknown }
            value = position.stringValue
            result = false
        default: throw OperationFailure.unsupported
        }
        guard let rect = target.frame(scrollArea ?? control), !rect.isEmpty, target.bounds.contains(rect),
              target.attribute(control, kAXEnabledAttribute) as? Bool != false else { throw OperationFailure.changed }
        bounds = rect
    }

    func matches(_ other: Self) -> Bool {
        CFEqual(window, other.window) && CFEqual(control, other.control) && bounds == other.bounds &&
            value == other.value && result == other.result && page == other.page
    }
}

// One ticket = one immutable semantic action. Only the receipt of a verified action may chain.
final class AssistantOperations {
    private struct Ticket {
        let id = UUID().uuidString
        let deadline = ProcessInfo.processInfo.systemUptime + 15
        let epoch: Int
        let target: ProbeWindow
        let kind: String
        let argument: String
        let before: Observation
    }
    private var ticket: Ticket?
    private var searchOwner: (ProbeWindow, AXUIElement, String)?
    func forgetSearch() { searchOwner = nil }
    private var receipt: (String, ProbeWindow, String, Bool, Int)?
    private var lease: ComputerUseLease?
    private var expiry: DispatchSourceTimer?
    private let queue: DispatchQueue
    init(queue: DispatchQueue) { self.queue = queue }
    func clear() {
        expiry?.cancel()
        expiry = nil
        ticket = nil
        receipt = nil
        lease = nil
    }

    // Same focus, mode and identity checks as a write. Only a calculator value leaves the helper.
    // Read-only preflight. Never return document, field, title or menu data.
    func inspect(_ target: ProbeWindow, kind: String, argument: String) throws -> String {
        guard ["axView","axDraft","axClick","axPanel","axFocus","axSearch","axType","axScroll","axPlace","tab"].contains(kind)
        else { throw OperationFailure.unsupported }
        let current = try Observation(target,kind:kind,argument:argument)
        switch kind {
        case "axSearch","axType","axDraft": return current.value.isEmpty ? "ready" : "occupied"
        case "axScroll":
            return (argument == "top" && Double(current.value) == 0) ||
                (argument == "bottom" && Double(current.value) == 1) ? "satisfied" : "ready"
        case "axPlace":
            return current.value == "\(target.bounds.minX)/\(target.bounds.minY)" ? "satisfied" : "ready"
        default: return current.value == "1" ? "satisfied" : "ready"
        }
    }

    func calculatorReading(_ target: ProbeWindow) throws -> [String: Any] {
        let current = try Observation(target, kind: "press", argument: "=")
        return ["display": current.value, "result": current.result]
    }

    func prepare(_ target: ProbeWindow, kind: String, argument: String, continuation: String?, scene: VisualScene? = nil, initial: [String: Any]? = nil, selection: GuideControl? = nil) throws -> String {
        let previous = receipt
        clear()
        let epoch = Intervention.shared.generation
        guard compatibleHelpers(), let held = ComputerUseLease() else { throw OperationFailure.busy }
        // Observe again only before issuing a ticket. Never retry a write.
        func initialObservation() throws -> Observation {
            // SCStream.stopCapture is asynchronous. Wait only for a fresh
            // read after an exact visual selection. Each attempt checks the
            // same identity, foreground, sheets and complete window coverage.
            let attempts = selection == nil ? 3 : 12
            for attempt in 0...attempts {
                guard epoch == Intervention.shared.generation else { throw OperationFailure.interrupted }
                do { return try Observation(target, kind: kind, argument: argument) }
                catch OperationFailure.obscured where selection != nil && attempt < attempts {
                    Thread.sleep(forTimeInterval: 0.08)
                }
                catch OperationFailure.window_focus where kind != "press" && attempt < 3 {
                    Thread.sleep(forTimeInterval: 0.08)
                }
            }
            throw OperationFailure.window_focus
        }
        let before = try initialObservation()
        if let selection {
            guard CFEqual(selection.node, before.control), CFEqual(selection.parent, before.window),
                  selection.bounds == before.bounds, selection.matches(in: target)
            else { throw OperationFailure.changed }
        }
        if let initial {
            guard continuation == nil, kind == "press", target.operationApp == "calculator",
                  before.result || before.value == "0",
                  initial["display"] as? String == before.value,
                  initial["result"] as? Bool == before.result else { throw OperationFailure.initial }
        }
        if let scene {
            guard kind == "press", target.operationApp == "calculator", scene.display?.value == before.value,
                  scene.controls.contains(where:{ $0.role == "AXButton" && $0.bounds == before.bounds && CFEqual($0.node,before.control) })
            else { throw OperationFailure.changed }
        }
        if let continuation {
            guard let last = previous, last.0 == continuation, last.1 == target, last.2 == before.value,
                  last.3 == before.result, last.4 == epoch else { throw OperationFailure.changed }
        } else if kind == "press" && argument.count == 1 && "0123456789".contains(argument) &&
                    !before.result && before.value != "0" && !before.value.hasSuffix("+") &&
                    !before.value.hasSuffix("-") && !before.value.hasSuffix("*") && !before.value.hasSuffix("/") {
            throw OperationFailure.initial
        }
        if ["fill", "searchFonts", "axSearch", "axType", "axDraft"].contains(kind), !before.value.isEmpty { throw OperationFailure.initial }
        if kind == "axClear" {
            guard let saved = searchOwner, saved.0 == target, CFEqual(saved.1, before.control),
                  saved.2 == argument else { throw OperationFailure.initial }
        }
        if ["clearSearch","axClear"].contains(kind), before.value != argument { throw OperationFailure.initial }
        if kind == "press", argument == "=", before.result { throw OperationFailure.initial }
        guard epoch == Intervention.shared.generation else { throw OperationFailure.interrupted }
        let pending = Ticket(epoch: epoch, target: target, kind: kind, argument: argument, before: before)
        ticket = pending
        lease = held
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.setEventHandler { [weak self] in if self?.ticket?.id == pending.id { self?.clear() } }
        timer.schedule(deadline: .now() + 15)
        timer.resume()
        expiry = timer
        return pending.id
    }

    func commit(_ target: ProbeWindow, id: String) throws -> ([String: Any], ProbeWindow?) {
        defer { lease = nil }
        guard let pending = ticket, pending.id == id, pending.target == target, lease != nil else {
            clear()
            throw OperationFailure.expired
        }
        ticket = nil
        expiry?.cancel()
        let (kind, argument, before) = (pending.kind, pending.argument, pending.before)
        let live = try Observation(target, kind: kind, argument: argument)
        guard live.matches(before) else { throw OperationFailure.changed }
        guard pending.deadline > ProcessInfo.processInfo.systemUptime else { throw OperationFailure.expired }
        guard compatibleHelpers(), target.current, target.uncovered(live.bounds),
              NSWorkspace.shared.frontmostApplication?.processIdentifier == target.pid,
              Intervention.shared.generation == pending.epoch else { throw OperationFailure.interrupted }
        let error: AXError
        switch kind {
        case "axPlace":
            var point = try GenericControl.placement(target.bounds,argument)
            guard "\(point.x)/\(point.y)" == live.value, let position = AXValueCreate(.cgPoint,&point),
                  Intervention.shared.generation == pending.epoch else { throw OperationFailure.changed }
            if target.bounds.origin != point {
                guard AXUIElementSetAttributeValue(live.window,kAXPositionAttribute as CFString,position) == .success
                else { throw OperationFailure.unknown }
            }
            // Moving invalidates the old geometry. Update the binding only if
            // process lifetime, window number, AX object, size and focus agree.
            let deadline = ProcessInfo.processInfo.systemUptime + 1.25
            repeat {
                Thread.sleep(forTimeInterval:0.045)
                guard Intervention.shared.generation == pending.epoch else { throw OperationFailure.unknown }
                guard let next = ProbeWindow.lookup(pid:target.pid,id:target.id),
                      next.launched == target.launched, next.bundle == target.bundle,
                      next.bounds.size == target.bounds.size, abs(next.bounds.minX-point.x) <= 1,
                      abs(next.bounds.minY-point.y) <= 1, let root = try? next.focusedWindow(),
                      CFEqual(root,live.window) else { continue }
                forgetSearch()
                return (["verified":true,"receipt":UUID().uuidString],next)
            } while ProcessInfo.processInfo.systemUptime < deadline
            throw OperationFailure.unknown
        case "press", "tab": error = AXUIElementPerformAction(live.control, kAXPressAction as CFString)
        case "axClick", "axPanel", "axView": error = live.value == "1" ? .success : AXUIElementPerformAction(live.control, kAXPressAction as CFString)
        case "axFocus": error = live.value == "1" ? .success : AXUIElementSetAttributeValue(live.control, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        case "searchFonts", "clearSearch", "axSearch", "axClear":
            // Font Book accepts AXValue without updating its list unless the field is focused.
            if target.attribute(live.control, kAXFocusedAttribute) as? Bool != true {
                guard AXUIElementSetAttributeValue(live.control, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success
                else { throw OperationFailure.unsupported }
            }
            let focused = try Observation(target, kind: kind, argument: argument)
            guard CFEqual(focused.control, live.control), CFEqual(focused.window, live.window),
                  focused.value == live.value, focused.page == live.page,
                  target.attribute(focused.control, kAXFocusedAttribute) as? Bool == true,
                  target.uncovered(focused.bounds), Intervention.shared.generation == pending.epoch
            else { throw OperationFailure.interrupted }
            let text = ["clearSearch","axClear"].contains(kind) ? "" : argument
            error = AXUIElementSetAttributeValue(focused.control, kAXValueAttribute as CFString, text as CFString)
        case "fill", "axType", "axDraft": error = AXUIElementSetAttributeValue(live.control, kAXValueAttribute as CFString, argument as CFString)
        case "scroll", "axScroll":
            guard let start = Double(live.value) else { throw OperationFailure.unknown }
            let fraction = argument == "top" ? 0.0 : argument == "bottom" ? 1.0 : min(1, max(0, start + (argument == "down" ? 0.1 : -0.1)))
            guard fraction != start else { throw OperationFailure.initial }
            error = AXUIElementSetAttributeValue(live.control, kAXValueAttribute as CFString, NSNumber(value: fraction))
        default: throw OperationFailure.unsupported
        }
        guard error == .success else { throw OperationFailure.unknown }
        // Poll reads only. A timeout or a changed target must never replay the write.
        let end = ProcessInfo.processInfo.systemUptime + 1.25
        repeat {
            Thread.sleep(forTimeInterval: 0.045)
            guard Intervention.shared.generation == pending.epoch else { throw OperationFailure.unknown }
            guard let next = try? Observation(target, kind: kind, argument: argument),
                  CFEqual(next.window, before.window) else { continue }
            var verified = false
            switch kind {
            case "axFocus","axClick","axPanel": verified = CFEqual(next.control,before.control) && next.value == "1"
            case "axSearch","axType","axDraft": verified = CFEqual(next.control,before.control) && next.value == argument
            case "axClear": verified = CFEqual(next.control,before.control) && next.value.isEmpty
            case "tab","axView": verified = next.value == "1"
            case "clearSearch": verified = next.value.isEmpty && next.page != before.page
            case "searchFonts": verified = next.value == argument && next.page != before.page
            case "fill": verified = next.value == argument
            case "scroll", "axScroll":
                if CFEqual(before.control,next.control), let a = Double(before.value), let b = Double(next.value) { verified = argument == "top" ? b == 0 : argument == "bottom" ? b == 1 : argument == "down" ? b > a : b < a }
            default:
                if argument == "=" { verified = next.result && !before.result && Double(next.value) != nil }
                else {
                    let digit = "0123456789".contains(argument)
                    let prefix = digit && (before.result || before.value == "0") ? "" : before.value
                    verified = next.value == prefix + argument && (next.value != before.value || next.result != before.result)
                }
            }
            if verified {
                if kind == "axClear" { forgetSearch() }
                if kind == "axSearch" || (kind == "axType" &&
                    (target.attribute(next.control,kAXSubroleAttribute) as? String == "AXSearchField" ||
                     target.attribute(next.control,kAXRoleAttribute) as? String == "AXSearchField")) {
                    searchOwner = (target, next.control, argument)
                }
                let proof = UUID().uuidString
                receipt = (proof, target, next.value, next.result, pending.epoch)
                return (["verified": true, "receipt": proof, "result": next.result, "previousResult": before.result, "display": kind == "press" ? next.value : ""],nil)
            }
        } while ProcessInfo.processInfo.systemUptime < end
        throw OperationFailure.unknown
    }
}
