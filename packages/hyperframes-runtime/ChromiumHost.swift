import Darwin
import Foundation
import Virtualization

private enum Failure: Error { case invalid }
private let probe = Data(#"{"protocol":1,"preflight":true}"#.utf8)
private let report = Data(#"{"protocol":1,"isolated":true,"engine":"chromium","network":"none","sandbox":true}"#.utf8)

// Both messages are flat. Count members before decoding (decoders collapse duplicate keys).
private func object(_ data: Data, fields: Int) throws -> [String: Any] {
    var quoted = false, escaped = false, members = 0
    for byte in data {
        if escaped { escaped = false; continue }
        if quoted && byte == 92 { escaped = true; continue }
        if byte == 34 { quoted.toggle() }
        if !quoted && byte == 58 { members += 1 }
    }
    guard members == fields, !data.contains(0), String(data: data, encoding: .utf8) != nil,
          let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          obj.count == fields, let version = obj["protocol"] as? NSNumber,
          CFGetTypeID(version) != CFBooleanGetTypeID(), version == 1 else { throw Failure.invalid }
    return obj
}

private func isTrue(_ value: Any?) -> Bool {
    guard let n = value as? NSNumber else { return false }
    return CFGetTypeID(n) == CFBooleanGetTypeID() && n.boolValue
}

private func request() throws -> Data {
    var data = Data()
    while data.count <= 65536 {
        let chunk = try FileHandle.standardInput.read(upToCount: min(4096, 65537 - data.count)) ?? Data()
        if chunk.isEmpty { break }
        data.append(chunk)
        if let end = data.firstIndex(of: 10) {
            guard end == data.count - 1 else { throw Failure.invalid }
            data.removeLast()
            break
        }
    }
    guard data.count <= 65536, let html = try object(data, fields: 2)["html"] as? String,
          !html.contains("\0"), !html.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    else { throw Failure.invalid }
    return data
}

private func response(_ stream: FileHandle, preflight: Bool) throws -> Data {
    func exact(_ size: Int) throws -> Data {
        var bytes = Data()
        while bytes.count < size {
            guard let chunk = try stream.read(upToCount: min(65536, size - bytes.count)), !chunk.isEmpty
            else { throw Failure.invalid }
            bytes.append(chunk)
        }
        return bytes
    }
    let size = try exact(4).reduce(0) { ($0 << 8) | Int($1) }
    guard size > 0, size <= (preflight ? 4096 : 16 * 1024 * 1024) else { throw Failure.invalid }
    let bytes = try exact(size)
    if preflight {
        let obj = try object(bytes, fields: 5)
        guard isTrue(obj["isolated"]), isTrue(obj["sandbox"]),
              obj["engine"] as? String == "chromium", obj["network"] as? String == "none"
        else { throw Failure.invalid }
        return report + Data([10])
    }
    guard bytes.count >= 12, bytes[4..<8].elementsEqual("ftyp".utf8) else { throw Failure.invalid }
    return bytes
}

private struct Images {
    let kernel, ramdisk, disk: URL
    init() throws {
        guard let executable = Bundle.main.executableURL else { throw Failure.invalid }
        let root = executable.resolvingSymlinksInPath().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("Resources", isDirectory: true)
        guard try root.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink == false
        else { throw Failure.invalid }
        func image(_ name: String) throws -> URL {
            let url = root.appendingPathComponent(name)
            let info = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey, .isReadableKey])
            guard info.isRegularFile == true, info.isSymbolicLink == false, info.isReadable == true,
                  (info.fileSize ?? 0) > 0 else { throw Failure.invalid }
            return url
        }
        kernel = try image("vmlinuz")
        ramdisk = try image("initramfs")
        disk = try image("rootfs.img")
    }
}

// VZ state and lifecycle are serialized on the main queue. Blocking pipe I/O never runs there.
private final class Host: NSObject, VZVirtualMachineDelegate {
    let input = Pipe(), output = Pipe()
    private var vm: VZVirtualMachine!
    private var finishing = false

    init(_ images: Images) throws {
        super.init()
        let boot = VZLinuxBootLoader(kernelURL: images.kernel)
        boot.initialRamdiskURL = images.ramdisk
        boot.commandLine = "root=/dev/vda rootfstype=squashfs ro rootwait quiet panic=1"
        let config = VZVirtualMachineConfiguration()
        config.bootLoader = boot
        config.cpuCount = 2
        config.memorySize = 4 * 1024 * 1024 * 1024
        config.networkDevices = []
        config.directorySharingDevices = []
        config.socketDevices = []
        config.serialPorts = []
        let disk = try VZDiskImageStorageDeviceAttachment(url: images.disk, readOnly: true)
        config.storageDevices = [VZVirtioBlockDeviceConfiguration(attachment: disk)]
        let console = VZVirtioConsoleDeviceConfiguration()
        let port = VZVirtioConsolePortConfiguration()
        port.name = "hyperframes"
        port.isConsole = false
        port.attachment = VZFileHandleSerialPortAttachment(fileHandleForReading: input.fileHandleForReading,
                                                           fileHandleForWriting: output.fileHandleForWriting)
        console.ports[0] = port
        config.consoleDevices = [console]
        try config.validate()
        vm = VZVirtualMachine(configuration: config, queue: .main)
        vm.delegate = self
    }

    func run(_ message: Data, preflight: Bool) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 120) { self.finish(nil) }
        vm.start { result in
            if case .failure(let error) = result {
                let cause = error as NSError
                fputs("VM start failed: \(cause.domain) \(cause.code)\n", stderr)
                exit(69)
            }
            DispatchQueue.global().async {
                do {
                    try self.input.fileHandleForWriting.write(contentsOf: message + Data([10]))
                    let payload = try response(self.output.fileHandleForReading, preflight: preflight)
                    DispatchQueue.main.async { self.finish(payload) }
                } catch {
                    DispatchQueue.main.async { self.finish(nil) }
                }
            }
        }
    }

    private func finish(_ payload: Data?) {
        guard !finishing else { return }
        finishing = true
        alarm(5)
        guard vm.canStop else { exit(69) }
        vm.stop { error in
            guard error == nil, let payload else { exit(69) }
            alarm(10)
            do { try FileHandle.standardOutput.write(contentsOf: payload) }
            catch { exit(74) }
            exit(0)
        }
    }

    func guestDidStop(_ virtualMachine: VZVirtualMachine) { if !finishing { exit(69) } }
    func virtualMachine(_ virtualMachine: VZVirtualMachine, didStopWithError error: Error) { exit(69) }
}

@main
private enum Entry {
    static func main() {
        signal(SIGPIPE, SIG_IGN)
        signal(SIGALRM, SIG_DFL)
        alarm(10)
        let args = CommandLine.arguments.dropFirst()
        let preflight = args.elementsEqual(["--preflight"])
        guard preflight || args.elementsEqual(["--render"]) else { exit(64) }
        guard let images = try? Images() else {
            fputs("hyperframes: resources unavailable\n", stderr)
            exit(69)
        }
        guard let message = preflight ? probe : try? request() else { exit(65) }
        alarm(130)
        guard VZVirtualMachine.isSupported else { fputs("virtualization unavailable\n", stderr); exit(69) }
        let host: Host
        do { host = try Host(images) } catch {
            let cause = error as NSError
            fputs("configuration failed: \(cause.domain) \(cause.code)\n", stderr)
            exit(69)
        }
        host.run(message, preflight: preflight)
        dispatchMain()
    }
}
