import AppKit
import ApplicationServices

// Only native controls from the bound window. Never send key events, coordinates,
// the clipboard, form values or an arbitrary accessibility action to the renderer.
struct GenericControl {
    let element: AXUIElement
    let rect: CGRect
    let value: String
    let label: String

    // Work in Quartz points, on the display containing the window centre.
    // Only three named placements are accepted; no caller-supplied coordinates.
    static func placement(_ rect: CGRect, _ side: String) throws -> CGPoint {
        guard ["left","center","right"].contains(side) else { throw OperationFailure.unsupported }
        let visible: CGRect? = DispatchQueue.main.sync {
            let top = CGDisplayBounds(CGMainDisplayID()).maxY
            let mid = CGPoint(x:rect.midX, y:top-rect.midY)
            guard let frame = NSScreen.screens.first(where: { $0.frame.contains(mid) })?.visibleFrame else { return nil }
            return CGRect(x:frame.minX,y:top-frame.maxY,width:frame.width,height:frame.height)
        }
        guard let area = visible, area.width >= rect.width, area.height >= rect.height else { throw OperationFailure.unsupported }
        let x = side == "left" ? area.minX : side == "right" ? area.maxX-rect.width : area.midX-rect.width/2
        return CGPoint(x:x.rounded(),y:(area.midY-rect.height/2).rounded())
    }

    static func resolve(_ window: ProbeWindow, root: AXUIElement, kind: String, argument: String) throws -> Self {
        guard CommandLine.arguments.contains("--generic-controls"),
              CommandLine.arguments.contains("--cross-app"), let app = window.operationApp,
              app != "calculator", app != "fonts" || kind == "axScroll" else { throw OperationFailure.unsupported }
        func string(_ item: AXUIElement, _ key: String) -> String {
            window.attribute(item, key) as? String ?? ""
        }
        func normalized(_ text: String) -> String {
            text.precomposedStringWithCompatibilityMapping.filter { !$0.isWhitespace }.lowercased()
        }
        func settable(_ item: AXUIElement, _ key: String) -> Bool {
            var ok = DarwinBoolean(false)
            return AXUIElementIsAttributeSettable(item, key as CFString, &ok) == .success && ok.boolValue
        }
        if kind == "axView" {
            // Only the Finder View menu. Verify the menu title AND unmodified
            // Command shortcut, never synthesize keystrokes in the front app.
            let views = ["图标":("1","asicons"),"列表":("2","aslist"),
                         "分栏":("3","ascolumns"),"画廊":("4","asgallery")]
            guard app == "finder", let (key,english) = views[argument],
                  let bar = window.attribute(AXUIElementCreateApplication(window.pid),kAXMenuBarAttribute),
                  CFGetTypeID(bar) == AXUIElementGetTypeID() else { throw OperationFailure.unsupported }
            func children(_ item: AXUIElement) -> [AXUIElement] {
                window.attribute(item,kAXChildrenAttribute) as? [AXUIElement] ?? []
            }
            let menus = children(bar as! AXUIElement).filter { ["显示","查看","View"].contains(string($0,kAXTitleAttribute)) }
            guard menus.count == 1 else { throw OperationFailure.ambiguous }
            let items = children(menus[0]).filter { string($0,kAXRoleAttribute) == "AXMenu" }.flatMap(children).filter {
                string($0,kAXRoleAttribute) == "AXMenuItem" &&
                [english,argument+"视图","为"+argument,"显示为"+argument,argument].contains(normalized(string($0,kAXTitleAttribute))) &&
                string($0,kAXMenuItemCmdCharAttribute) == key &&
                (window.attribute($0,kAXMenuItemCmdModifiersAttribute) as? NSNumber)?.intValue == 0 &&
                window.attribute($0,kAXEnabledAttribute) as? Bool == true
            }
            guard items.count == 1, let item = items.first else { throw OperationFailure.ambiguous }
            let selected = !string(item,kAXMenuItemMarkCharAttribute).isEmpty
            return Self(element:item,rect:window.bounds,value:selected ? "1":"0",label:argument)
        }
        if kind == "axDraft" {
            guard app == "editor", string(root,kAXDocumentAttribute).isEmpty,
                  string(root,kAXTitleAttribute).range(of: #"^(未命名|无标题|Untitled)( ?[0-9]+)?( ?[—-] ?(已编辑|Edited))?$"#, options:.regularExpression) != nil,
                  argument.range(of: #"^-?[0-9]{1,30}(\.[0-9]{1,20})?$"#, options:.regularExpression) != nil
            else { throw OperationFailure.unsupported }
            var queue = [root], fields: [Self] = []
            var index = 0
            while index < queue.count {
                let item = queue[index]
                index += 1
                let role = string(item,kAXRoleAttribute)
                if role == "AXTextArea", string(item,kAXSubroleAttribute) != "AXSecureTextField",
                   settable(item,kAXValueAttribute), let frame = window.frame(item),
                   frame.intersects(window.bounds), let text = window.attribute(item,kAXValueAttribute) as? String {
                    fields.append(Self(element:item,rect:frame.intersection(window.bounds),
                        value:text.isEmpty || text == argument ? text : "occupied",label:"draft"))
                } else if ["AXWindow","AXGroup","AXSplitGroup","AXScrollArea"].contains(role) {
                    queue += window.attribute(item,kAXChildrenAttribute) as? [AXUIElement] ?? []
                    guard queue.count <= 100 else { throw OperationFailure.ambiguous }
                }
            }
            guard fields.count == 1 else { throw OperationFailure.ambiguous }
            return fields[0]
        }
        if kind == "axPlace" {
            guard settable(root,kAXPositionAttribute),
                  window.attribute(root,"AXFullScreen") as? Bool != true else { throw OperationFailure.unsupported }
            let goal = try placement(window.bounds,argument)
            return Self(element:root,rect:window.bounds,value:"\(goal.x)/\(goal.y)",label:argument)
        }
        // These tools use only a known system application's toolbar. Do not
        // enumerate process rows or calendar entries to select a view.
        if kind == "axPanel" {
            let views: [String:[String]]
            switch window.bundle.lowercased() {
            case "com.apple.activitymonitor":
                views = ["CPU":["CPU","处理器"],"内存":["内存","Memory"],"能耗":["能耗","Energy"],
                         "磁盘":["磁盘","Disk"],"网络":["网络","Network"]]
            case "com.apple.ical":
                views = ["日":["日","Day"],"周":["周","Week"],"月":["月","Month"],"年":["年","Year"]]
            default: throw OperationFailure.unsupported
            }
            guard let labels = views[argument] else { throw OperationFailure.unsupported }
            let children = window.attribute(root,kAXChildrenAttribute) as? [AXUIElement] ?? []
            let bars = children.filter { string($0,kAXRoleAttribute) == "AXToolbar" }
            guard bars.count == 1 else { throw OperationFailure.ambiguous }
            var queue = bars
            var index = 0
            var matches: [Self] = []
            while index < queue.count {
                let item = queue[index]
                index += 1
                let role = string(item,kAXRoleAttribute)
                if ["AXRadioButton","AXTab"].contains(role) {
                    guard [kAXTitleAttribute,kAXDescriptionAttribute].contains(where: {labels.contains(string(item,$0))}),
                          let rect = window.frame(item), !rect.isEmpty, window.bounds.contains(rect),
                          window.attribute(item,kAXEnabledAttribute) as? Bool != false,
                          let selected = window.attribute(item,kAXValueAttribute) as? NSNumber,
                          [0,1].contains(selected.intValue) else { continue }
                    matches.append(Self(element:item,rect:rect,value:selected.boolValue ? "1":"0",label:argument))
                } else if ["AXToolbar","AXGroup","AXRadioGroup","AXTabGroup"].contains(role) {
                    queue += window.attribute(item,kAXChildrenAttribute) as? [AXUIElement] ?? []
                    guard queue.count <= 120 else { throw OperationFailure.ambiguous }
                }
            }
            guard matches.count == 1, let panel = matches.first else { throw OperationFailure.ambiguous }
            return panel
        }
        let search = ["axSearch","axClear","axFocus"].contains(kind)
        if kind == "axScroll" {
            guard ["up","down","top","bottom"].contains(argument) else { throw OperationFailure.unsupported }
        } else if kind == "axFocus" {
            guard argument == "搜索框" else { throw OperationFailure.unsupported }
        } else if kind != "axClick" {
            guard ["axSearch","axClear","axType"].contains(kind),
                  argument.range(of: #"^[\p{L}\p{N} ，。！？、,.!?_-]{1,80}$"#, options:.regularExpression) != nil,
                  !argument.contains(where: { $0.isNewline }) else { throw OperationFailure.unsupported }
        }
        let end = ProcessInfo.processInfo.systemUptime + 1.3
        var queue: [(AXUIElement,Bool)] = [(root,false)]
        var index = 0
        var matches: [Self] = []
        while index < queue.count {
            guard ProcessInfo.processInfo.systemUptime < end else { throw OperationFailure.ambiguous }
            let (item, nav) = queue[index]
            index += 1
            let role = string(item,kAXRoleAttribute)
            if ["AXSecureTextField","AXWebArea","AXStaticText","AXImage","AXMenu","AXTable","AXOutline","AXList","AXGrid","AXCollection"].contains(role) { continue }
            let sub = string(item,kAXSubroleAttribute)
            if sub == "AXSecureTextField" { continue }
            let visible = window.frame(item).flatMap { !$0.isEmpty && window.bounds.contains($0) ? $0 : nil }
            let enabled = window.attribute(item,kAXEnabledAttribute) as? Bool != false
            let isSearch = sub == "AXSearchField" || role == "AXSearchField"
            let field = ["AXTextField","AXTextArea","AXSearchField"].contains(role)
            let focused = window.attribute(item,kAXFocusedAttribute) as? Bool == true
            if let rect = visible, enabled {
                if field && ((search && isSearch) || (kind == "axType" && focused)) {
                    let label = [kAXTitleAttribute,kAXDescriptionAttribute,kAXPlaceholderValueAttribute,kAXIdentifierAttribute]
                        .map { string(item,$0) }.joined(separator:" ").lowercased()
                    guard label.range(of: "密码|口令|验证码|支付|银行卡|地址栏|网址|密码框|pass(word|code)?|token|secret|verification|address bar|urlfield|credit card|otp|pin code", options:.regularExpression) == nil,
                          (isSearch || !["safari","chrome"].contains(app)),
                          settable(item,kAXValueAttribute), let text = window.attribute(item,kAXValueAttribute) as? String
                    else { throw OperationFailure.unsupported }
                    matches.append(Self(element:item,rect:rect,value:kind == "axFocus" ? (focused ? "1":"0") : text,label:label))
                } else if kind == "axClick", ["AXRadioButton","AXTab","AXButton"].contains(role) {
                    let title = [kAXTitleAttribute,kAXDescriptionAttribute].map { string(item,$0) }.first { !$0.isEmpty } ?? ""
                    if normalized(title) == normalized(argument) {
                        let safe = #"^(全部|汉语词典|同义词词典|成语词典|apple|世界时钟|闹钟|秒表|计时器|首页|概览|摘要|列表|图标|分栏|画廊|日|周|月|年|日历|资料库|浏览|搜索|最近使用|收藏|全部项目|all|home|overview|list|icons|columns|gallery|day|week|month|year|library|browse|search|recents|favorites)$"#
                        guard normalized(title).range(of:safe, options:.regularExpression) != nil,
                              role != "AXButton" || nav,
                              let selected = window.attribute(item,kAXValueAttribute) as? NSNumber,
                              [0,1].contains(selected.intValue) else { throw OperationFailure.unsupported }
                        matches.append(Self(element:item,rect:rect,value:selected.boolValue ? "1":"0",label:title))
                    }
                } else if kind == "axScroll", role == "AXScrollArea",
                          let bar = window.attribute(item,kAXVerticalScrollBarAttribute),
                          CFGetTypeID(bar) == AXUIElementGetTypeID() {
                    let element = bar as! AXUIElement
                    if let n = window.attribute(element,kAXValueAttribute) as? NSNumber,
                       (0...1).contains(n.doubleValue), settable(element,kAXValueAttribute),
                       window.attribute(element,kAXEnabledAttribute) as? Bool != false {
                        matches.append(Self(element:element,rect:rect,value:n.stringValue,label:role))
                    }
                }
            }
            if field || ["AXButton","AXRadioButton","AXTab","AXScrollBar"].contains(role) { continue }
            if let children = window.attribute(item,kAXChildrenAttribute) as? [AXUIElement] {
                guard children.count + queue.count <= 500 else { throw OperationFailure.ambiguous }
                let toolbar = nav || ["AXToolbar","AXTabGroup","AXRadioGroup"].contains(role)
                queue += children.map { ($0,toolbar) }
            }
        }
        guard matches.count == 1, let only = matches.first else { throw OperationFailure.ambiguous }
        return only
    }
}
