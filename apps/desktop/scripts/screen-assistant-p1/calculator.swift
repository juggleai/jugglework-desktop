import AppKit

let configuration = NSWorkspace.OpenConfiguration()
configuration.createsNewApplicationInstance = true
let path = URL(fileURLWithPath: "/System/Applications/Calculator.app")
NSWorkspace.shared.openApplication(at: path, configuration: configuration) { instance, _ in
    guard let instance, instance.bundleIdentifier == "com.apple.calculator" else { exit(1) }
    print(instance.processIdentifier)
    exit(0)
}
RunLoop.main.run()
