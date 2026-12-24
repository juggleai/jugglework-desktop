/// Computer Use: semantic AX and background-safe macOS computer use.
///
/// Modes:
///   assistant    — window guidance and opt-in confirmed operations
///   mcp          — run the MCP server over stdio
///   --check      — print permission status as JSON to stdout and exit
///   --request-screen-recording — request Screen Recording and print status
///   --list-apps  — print running regular apps as JSON to stdout and exit
///   (default)    — open the permission setup GUI

import AppKit
import Foundation

setbuf(stdout, nil)

let args = CommandLine.arguments
let subcommand = args.count >= 2 ? args[1] : ""

switch subcommand {
case "assistant":
    await runAssistantProbe()
case "mcp":
    let server = MCPServer()
    if ProcessInfo.processInfo.environment["JUGGLEWORK_COMPUTER_USE_CURSOR_OVERLAY"] == "0" {
        await server.run()
    } else if let firstCall = server.nextToolCall() {
        await runMCPServerWithOverlay(server, firstCall: firstCall)
    }
case "--check":
    // Fresh process → fresh TCC read → always accurate.
    let status = ComputerUsePermissions.status()
    let json = "{\"ok\":\(status.ok),\"accessibility\":\(status.accessibility),\"screenRecording\":\(status.screenRecording)}"
    print(json)
    exit(0)
case "--request-screen-recording":
    // When spawned by JuggleWork, macOS attributes this request to the
    // responsible top-level application (com.juggleai.jugglework), matching
    // the identity used by the MCP subprocess.
    ComputerUsePermissions.request(.screenRecording)
    let status = ComputerUsePermissions.status()
    let json = "{\"ok\":\(status.ok),\"accessibility\":\(status.accessibility),\"screenRecording\":\(status.screenRecording)}"
    print(json)
    exit(0)
case "--list-apps":
    // Running regular apps (Dock-visible). Needs no TCC permissions, so this
    // is safe to call from the composer at any time.
    let apps = NSWorkspace.shared.runningApplications
        .filter { $0.activationPolicy == .regular }
        .compactMap(\.localizedName)
        .sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending }
    let payload: [String: Any] = ["ok": true, "apps": apps]
    let data = (try? JSONSerialization.data(withJSONObject: payload)) ?? Data("{\"ok\":false,\"apps\":[]}".utf8)
    print(String(decoding: data, as: UTF8.self))
    exit(0)
default:
    await runPermissionSetupApp()
}

@MainActor
func runMCPServerWithOverlay(_ server: MCPServer, firstCall: [String: Any]) async {
    NSApplication.shared.setActivationPolicy(.accessory)
    Task.detached {
        await server.run(firstCall: firstCall)
        await MainActor.run {
            NSApplication.shared.terminate(nil)
        }
    }
    NSApplication.shared.run()
}

@MainActor
func runPermissionSetupApp() async {
    NSApplication.shared.setActivationPolicy(.regular)
    let appDelegate = PermissionSetupAppDelegate()
    NSApplication.shared.delegate = appDelegate
    NSApplication.shared.run()
}
