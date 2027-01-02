import AppKit
import Carbon.HIToolbox

// Read-only discovery and guidance. Writes live in a separate, opt-in, per-action transaction.
struct ProbeWindow: Equatable {
    let pid: pid_t
    let id: CGWindowID
    let launched: UInt64
    let bundle: String
    let bounds: CGRect

    static func lookup(pid: pid_t, id: CGWindowID) -> ProbeWindow? {
        // LaunchServices may not supply launchDate for a directly spawned Electron.
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard pid > 0, id > 0,
              let app = NSRunningApplication(processIdentifier: pid),
              !app.isTerminated, let bundle = app.bundleIdentifier,
              proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size, info.pbi_start_tvsec > 0,
              let rows = CGWindowListCopyWindowInfo([.optionIncludingWindow], id) as? [[String: Any]],
              let row = rows.first, rows.count == 1,
              row[kCGWindowOwnerPID as String] as? pid_t == pid,
              row[kCGWindowNumber as String] as? CGWindowID == id,
              row[kCGWindowLayer as String] as? Int == 0,
              row[kCGWindowIsOnscreen as String] as? Bool == true,
              let rect = row[kCGWindowBounds as String] as? [String: Any],
              let bounds = CGRect(dictionaryRepresentation: rect as CFDictionary),
              !bounds.isEmpty else { return nil }
        return ProbeWindow(pid: pid, id: id, launched: info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec, bundle: bundle, bounds: bounds)
    }

    func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
        return value
    }

    func frame(_ element: AXUIElement) -> CGRect? {
        var point = CGPoint.zero
        var size = CGSize.zero
        guard let p = attribute(element, kAXPositionAttribute), CFGetTypeID(p) == AXValueGetTypeID(),
              let s = attribute(element, kAXSizeAttribute), CFGetTypeID(s) == AXValueGetTypeID(),
              AXValueGetValue(p as! AXValue, .cgPoint, &point),
              AXValueGetValue(s as! AXValue, .cgSize, &size) else { return nil }
        return CGRect(origin: point, size: size)
    }

    func inspectAX() -> String {
        guard AXIsProcessTrusted() else { return "permission_denied" }
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.25)
        guard let windows = attribute(app, kAXWindowsAttribute) as? [AXUIElement] else { return "unavailable" }
        // Titles are neither unique nor stable. Ambiguous matches must not fall back to first.
        let candidates = windows.filter { frame($0) == bounds }
        guard candidates.count == 1 else { return "ambiguous_or_missing" }
        var pending = [candidates[0]]
        var remaining = 300
        while remaining > 0, let node = pending.popLast() {
            remaining -= 1
            guard let role = attribute(node, kAXRoleAttribute) as? String,
                  role != "AXSecureTextField", role != "AXTextField", role != "AXTextArea",
                  attribute(node, kAXSubroleAttribute) as? String != "AXSecureTextField" else { continue }
            if role == kAXButtonRole, [kAXTitleAttribute, kAXDescriptionAttribute].contains(where: {
                attribute(node, $0) as? String == "导出报表"
            }) { return "fixture_button" }
            if let children = attribute(node, kAXChildrenAttribute) as? [AXUIElement] {
                pending.append(contentsOf: children.prefix(remaining))
            }
        }
        return "not_found"
    }
}

private func emitProbe(_ payload: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: payload) else { return }
    print(String(decoding: data, as: UTF8.self))
}

private final class AssistantProbe: @unchecked Sendable {
    let operations: AssistantOperations?
    init(operations: AssistantOperations?) { self.operations = operations }
    var catalog: [String: ProbeWindow] = [:]
    var controls: [GuideControl] = []
    var snapshot = ""
    var target: ProbeWindow?
    var token = ""
    var live: LiveGuide?
    var visualRevision: Int?
    let dialogue = CommandLine.arguments.contains("--dialogue")
    let crossApp = CommandLine.arguments.contains("--cross-app")
    var pressRevision: Int?
    var activatedToken: String?

    func endVision() {
        pressRevision = nil
        live?.feed.stop()
        live = nil
        visualRevision = nil
        snapshot = ""
        controls = []
    }

    func clearGuide() {
        DispatchQueue.main.sync { GuideOverlay.shared.clear() }
    }

    func handle(_ line: String) -> [String: Any] {
        guard line.utf8.count <= 1024,
              let msg = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
              let op = msg["op"] as? String, let request = msg["request"] as? Int else {
            return ["error": "invalid_request"]
        }
        func error(_ code: String) -> [String: Any] { ["request": request, "error": code] }
        if !["prepare","commit","visionStatus"].contains(op) { operations?.clear(); pressRevision = nil }
        if ["windows","select","bind","release","visionDemo","activateApp","cancelSwitch"].contains(op) {
            operations?.forgetSearch()
            activatedToken = nil
            endVision()
            DispatchQueue.main.sync { GuideDemo.close() }
        }
        switch op {
        case "catalog":
            guard crossApp else { return error("unsupported") }
            let additional: [[String: Any]] = AssistantApp.directory.map {
                ["key": $0.rawValue, "bundle": $0.identifier, "labels": $0.labels]
            }
            return ["request":request, "installed":AssistantApp.builtins.filter { $0.installed }.map { $0.rawValue },
                    "additional": additional]
        case "cancelSwitch":
            target = nil
            token = ""
            controls = []
            return ["request":request]
        case "activateApp":
            guard crossApp, dialogue, operations != nil, let name = msg["app"] as? String,
                  let app = AssistantApp.lookup(name) else { return error("unsupported") }
            target = nil
            token = ""
            controls = []
            catalog.removeAll()
            clearGuide()
            do {
                let cold = NSRunningApplication.runningApplications(withBundleIdentifier: app.identifier).isEmpty
                let window = try app.activate()
                target = window
                token = UUID().uuidString
                activatedToken = token
                return ["request":request, "token":token, "operationApp":name, "number":window.id, "cold":cold,
                        "identity":"\(window.pid)-\(window.launched)-\(window.id)"]
            } catch let failure as OperationFailure { return error(failure.rawValue) }
            catch { return ["request":request, "error":"unknown"] }
        case "calculatorReading":
            guard dialogue, let operations, let window = target, msg["token"] as? String == token,
                  window.operationApp == "calculator" else { return error("unbound") }
            do {
                let state = try operations.calculatorReading(window)
                return state.merging(["request": request]) { _, new in new }
            } catch let failure as OperationFailure { return error(failure.rawValue) }
            catch { return ["request": request, "error": "unknown"] }
        case "inspect":
            guard dialogue, crossApp, let operations, let window = target,
                  msg["token"] as? String == token, activatedToken == token,
                  let kind = msg["kind"] as? String, let argument = msg["argument"] as? String
            else { return error("unbound") }
            do {
                return ["request":request,"state":try operations.inspect(window,kind:kind,argument:argument)]
            } catch let reason as OperationFailure { return error(reason.rawValue) }
            catch { return ["request":request,"error":"unknown"] }
        case "boundFocus":
            guard crossApp, dialogue, let window = target, msg["token"] as? String == token,
                  activatedToken == token else { return error("unbound") }
            do {
                _ = try window.focusedWindow(allowSearchPanel: window.operationApp == "fonts")
                return ["request": request, "focused": true]
            } catch let reason as OperationFailure {
                // Full coverage is checked after AX identity, sheet and frontmost.
                // A live capture may add a sharing indicator over the window.
                // This signal authorizes read-only observation, never a ticket.
                return ["request":request, "focused":false, "reason":reason.rawValue,
                        "observing":live != nil && window.operationApp != "calculator" && reason == .obscured]
            } catch { return ["request":request, "focused":false] }
        case "calculatorFocus":
            guard dialogue, operations != nil, let window = target, msg["token"] as? String == token,
                  window.operationApp == "calculator", let raise = msg["raise"] as? Bool else { return error("unbound") }
            clearGuide()
            do {
                try window.checkCalculatorFocus(raise: raise)
                return ["request": request, "focused": true]
            } catch let failure as OperationFailure { return error(failure.rawValue) }
            catch { return ["request": request, "error": "unknown"] }
        case "visionDemo":
            guard #available(macOS 14.4, *) else { return error("vision_unavailable") }
            clearGuide()
            let number = DispatchQueue.main.sync { GuideDemo.open() }
            var candidate: ProbeWindow?
            Thread.sleep(forTimeInterval: 0.45)
            for _ in 0..<20 {
                Thread.sleep(forTimeInterval: 0.05)
                candidate = ProbeWindow.lookup(pid:getpid(),id:number)
                if candidate != nil { break }
            }
            guard let demo = candidate else { return error("target_missing") }
            target = demo
            token = UUID().uuidString
            return ["request":request,"token":token,"number":demo.id]
        case "demoSwap":
            guard dialogue, let window = target, window.pid == getpid(), msg["token"] as? String == token,
                  let live, let rev = msg["revision"] as? Int, live.current(rev), live.details["card"] != nil,
                  DispatchQueue.main.sync(execute: { GuideDemo.pressSwap(window.id) }) else { return error("stale_snapshot") }
            return ["request":request,"clicked":true]
        case "visionStart", "visionStatus", "visionStop", "visionCheck", "visionImage":
            guard let window = target, msg["token"] as? String == token else { return error("unbound") }
            if op == "visionStop" {
                endVision()
                clearGuide()
                return ["request":request]
            }
            guard window.current else { endVision(); return error("target_changed") }
            if op == "visionStart" {
                endVision()
                clearGuide()
                if window.pid != getpid() {
                    guard CGPreflightScreenCaptureAccess() else { return error("vision_permission") }
                    guard AXIsProcessTrusted() else { return error("vision_ax") }
                }
                live = LiveGuide(window)
                return ["request":request]
            }
            guard let live else { return error("vision_unavailable") }
            if op == "visionStatus" {
                do {
                    var state = try live.refresh()
                    if dialogue {
                        if let rev = state["revision"] as? Int, live.current(rev) { state.merge(live.details) { a,_ in a } }
                        else { state = ["ready":false] }
                    }
                    state["request"] = request
                    return state
                }
                catch let e as VisionError { endVision(); return error(e.rawValue) }
                catch { endVision(); return ["request":request,"error":"vision_unavailable"] }
            }
            guard let revision = visualRevision, live.current(revision), let scene = live.scene,
                  msg["snapshot"] as? String == snapshot else { return error("stale_snapshot") }
            if op == "visionCheck" { return ["request":request] }
            guard let jpeg = scene.reading.jpeg() else { return error("vision_unavailable") }
            return ["request":request,"jpeg":jpeg]
        case "prepare", "commit":
            var selection: GuideControl?
            if let raw = msg["selection"] {
                // A model may nominate an existing accessible element. It cannot
                // supply an action, body text, coordinates, or an OCR-only target.
                guard op == "prepare", dialogue, crossApp, activatedToken == token,
                      msg["token"] as? String == token, let window = target,
                      let kind = msg["kind"] as? String, ["axClick","axFocus","axSearch","tab"].contains(kind),
                      let live, CGPreflightScreenCaptureAccess(),
                      let data = raw as? [String:Any], data["snapshot"] as? String == snapshot,
                      let ref = data["ref"] as? String, let rev = visualRevision, live.current(rev),
                      let item = controls.first(where: { $0.ref == ref }), item.matches(in: window)
                else { return error("stale_snapshot") }
                selection = item
                endVision()
            }
            if let live {
                guard dialogue, target?.operationApp == "calculator", CGPreflightScreenCaptureAccess(),
                      let rev = msg["revision"] as? Int, live.current(rev), live.scene?.display != nil,
                      op == "prepare" || rev == pressRevision else { operations?.clear(); return error("stale_snapshot") }
            } else if msg["revision"] != nil { return error("stale_snapshot") }
            guard let operations, let window = target, msg["token"] as? String == token else { return error("unbound") }
            do {
                if op == "prepare" {
                    clearGuide()
                    guard let kind = msg["kind"] as? String, let argument = msg["argument"] as? String else { return error("unsupported") }
                    if kind.hasPrefix("ax") && (!crossApp || !dialogue || token != activatedToken || live != nil) { return error("unsupported") }
                    if ["tab", "clearSearch", "searchFonts"].contains(kind) && !crossApp { return error("unsupported") }
                    let ticket = try operations.prepare(window, kind: kind, argument: argument, continuation: msg["receipt"] as? String, scene:live?.scene, initial: msg["initial"] as? [String: Any], selection:selection)
                    pressRevision = msg["revision"] as? Int
                    return ["request": request, "ticket": ticket]
                }
                let (result,moved) = try operations.commit(window, id: msg["ticket"] as? String ?? "")
                if let moved {
                    target = moved
                    controls = []
                    snapshot = ""
                }
                return result.merging(["request": request]) { _, new in new }
            } catch let failure as OperationFailure { return error(failure.rawValue) }
            catch { return ["request": request, "error": "unknown"] }
        case "windows":
            clearGuide()
            target = nil
            catalog.removeAll()
            var items: [[String: Any]] = []
            for window in ProbeWindow.visibleWindows() {
                let key = UUID().uuidString
                catalog[key] = window
                items.append(["id": key, "name": window.name, "number": window.id,
                              "width": Int(window.bounds.width), "height": Int(window.bounds.height)])
            }
            return ["request": request, "windows": items]
        case "select":
            clearGuide()
            target = nil
            guard let key = msg["id"] as? String, let window = catalog[key],
                  window.current else { return error("target_changed") }
            target = window
            token = UUID().uuidString
            return ["request": request, "token": token, "operationApp": ["calculator","fonts"].contains(window.operationApp ?? "") ? window.operationApp ?? "" : ""]
        case "scan", "mark", "clear":
            guard let window = target, msg["token"] as? String == token else { return error("unbound") }
            clearGuide()
            if op == "clear" { controls = []; snapshot = ""; return ["request": request] }
            guard window.current else { target = nil; return error("target_changed") }
            if op == "scan" {
                snapshot = UUID().uuidString
                visualRevision = nil
                if let live {
                    guard let scene = live.scene, live.current(scene.reading.revision) else { return error("stale_snapshot") }
                    visualRevision = scene.reading.revision
                    controls = scene.controls
                    return ["request":request,"snapshot":snapshot,"ax":controls.isEmpty ? "no_controls" : "available",
                            "elements":scene.elements,"revision":scene.reading.revision]
                }
                if msg["controls"] as? Bool == false {
                    controls = []
                    return ["request": request, "snapshot": snapshot, "ax": "skipped", "elements": []]
                }
                let scan = window.guideControls()
                guard window.current else { target = nil; return error("target_changed") }
                controls = scan.controls
                return ["request": request, "snapshot": snapshot, "ax": scan.status,
                        "elements": controls.map { $0.summary }]
            }
            guard let ref = msg["ref"] as? String, !snapshot.isEmpty,
                  msg["snapshot"] as? String == snapshot else { return error("stale_snapshot") }
            var rect = window.bounds
            var selected: GuideControl?
            let owner = live
            let revision = visualRevision
            let valid = { () -> Bool in
                guard let owner, let revision else { return owner == nil }
                return owner.feed.frame?.revision == revision
            }
            guard valid() else { return error("stale_snapshot") }
            if let region = owner?.scene?.regions[ref] {
                rect = region
            } else if ref != "window" {
                guard let old = controls.first(where: { $0.ref == ref }),
                      old.matches(in: window) else { return error("stale_snapshot") }
                rect = old.bounds
                selected = old
            }
            guard window.current && window.uncovered(rect) else { return error("covered") }
            let shown = DispatchQueue.main.sync { GuideOverlay.shared.show(window, rect, selected, valid:valid) }
            guard shown else { return error("target_changed") }
            return ["request": request, "shown": true]
        case "bind":
            clearGuide()
            target = nil
            guard let pid = msg["pid"] as? pid_t, let id = msg["windowId"] as? CGWindowID,
                  let window = ProbeWindow.lookup(pid: pid, id: id) else { return error("target_missing") }
            target = window
            token = UUID().uuidString
            return ["request": request, "token": token, "windowId": window.id]
        case "observe":
            guard let window = target, msg["token"] as? String == token else { return error("unbound") }
            guard ProbeWindow.lookup(pid: window.pid, id: window.id) == window else {
                target = nil
                return error("target_changed")
            }
            let ax = window.inspectAX()
            guard ProbeWindow.lookup(pid: window.pid, id: window.id) == window else {
                target = nil
                return error("target_changed")
            }
            return ["request": request, "windowId": window.id, "pid": window.pid, "ax": ax,
                    "frontmostApp": NSWorkspace.shared.frontmostApplication?.processIdentifier == window.pid]
        case "release":
            guard msg["token"] as? String == token else { return error("unbound") }
            clearGuide()
            target = nil
            controls = []
            return ["request": request, "released": true]
        default: return error("unsupported")
        }
    }
}

@MainActor
func runAssistantProbe() async {
    NSApplication.shared.setActivationPolicy(.accessory)
    var ref: EventHotKeyRef?
    var handler: EventHandlerRef?
    var types = [EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed)),
                 EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyReleased))]
    let code = InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
        guard let event else { return OSStatus(eventNotHandledErr) }
        emitProbe(["event": GetEventKind(event) == UInt32(kEventHotKeyPressed) ? "down" : "up"])
        return noErr
    }, 2, &types, nil, &handler)
    let status = CommandLine.arguments.contains("--no-hotkey") ? OSStatus(-1) : code == noErr ? RegisterEventHotKey(
        UInt32(kVK_ANSI_J), UInt32(controlKey | optionKey), EventHotKeyID(signature: 0x4A575030, id: 1),
        GetApplicationEventTarget(), UInt32(kEventHotKeyExclusive), &ref
    ) : code
    let enabled = CommandLine.arguments.contains("--operations") && AXIsProcessTrusted()
    let monitor = AXIsProcessTrusted() ? NSEvent.addGlobalMonitorForEvents(
        matching: enabled ? [.keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel, .leftMouseDragged] : [.keyDown]
    ) { event in
        let escape = event.type == .keyDown && event.keyCode == kVK_Escape
        if !escape {
            guard enabled else { return }
            if event.type == .keyDown && event.keyCode == kVK_ANSI_J &&
                event.modifierFlags.contains([.control, .option]) { return }
            // Confirm/stop is a click in the non-activating parent pet window.
            if event.type == .leftMouseDown, event.cgEvent?.getIntegerValueField(.eventTargetUnixProcessID) == Int64(getppid()) { return }
        }
        Intervention.shared.cancel()
        let reason = event.type == .scrollWheel ? "scroll" : event.type == .keyDown ? "key" : "pointer"
        emitProbe(["event": escape ? "escape" : "interrupt", "reason":reason])
    } : nil
    defer { if let monitor { NSEvent.removeMonitor(monitor) } }
    let canOperate = enabled && monitor != nil
    let changes = NSWorkspace.shared.notificationCenter
    let activation = canOperate ? changes.addObserver(forName: NSWorkspace.didActivateApplicationNotification,
                                                       object: nil, queue: .main) { notification in
        let activated = notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
        Intervention.shared.cancel()
        if CommandLine.arguments.contains("--cross-app") {
            let name = AssistantApp.identify(activated)?.rawValue ?? ""
            emitProbe(["event":"activation", "app":name])
        } else { emitProbe(["event": "interrupt"]) }
    } : nil
    defer { if let activation { changes.removeObserver(activation) } }
    if canOperate { Intervention.shared.enable() }
    emitProbe(["version": 2, "event": "ready", "hotkey": Int(status), "operations": canOperate,
               "permissions": ComputerUsePermissions.status().dictionary])
    let queue = DispatchQueue(label: "com.jugglework.assistant.ax")
    // stdin, the native takeover monitor and the serial AX worker stay independent.
    DispatchQueue.global(qos: .userInitiated).async {
        let probe = AssistantProbe(operations: canOperate ? AssistantOperations(queue: queue) : nil)
        while let line = readLine() {
            if let input = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
               let op = input["op"] as? String, ["clear","release","windows","select","cancelSwitch"].contains(op) {
                Intervention.shared.cancel()
            }
            queue.async { emitProbe(probe.handle(line)) }
        }
        Intervention.shared.cancel()
        queue.sync {}
        DispatchQueue.main.async { NSApplication.shared.terminate(nil) }
    }
    NSApplication.shared.run()
}
