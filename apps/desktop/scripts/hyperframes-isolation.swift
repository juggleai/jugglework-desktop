import Darwin
import Foundation

private let marker: UInt8 = 0x48

private func report(_ line: String) {
    print(line)
    fflush(stdout)
}

private func stop(_ message: String) -> Never {
    fputs("\(message)\n", stderr)
    exit(1)
}

private func denied(_ error: Int32) -> Bool {
    error == EPERM || error == EACCES
}

private func readMarker(_ path: String, mode: String, check: String, blocked: Bool) {
    let fd = open(path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
    if fd == -1 {
        let error = errno
        if blocked && denied(error) {
            report("\(mode) \(check) denied errno=\(error)")
            return
        }
        stop("\(mode) \(check): open errno=\(error)")
    }
    if blocked {
        close(fd)
        stop("\(mode) \(check): unexpectedly opened for reading")
    }
    var byte: UInt8 = 0
    let count = read(fd, &byte, 1)
    let closed = close(fd)
    guard count == 1, byte == marker, closed == 0 else { stop("\(mode) \(check): marker read failed") }
    report("\(mode) \(check) allowed")
}

private func writeMarker(_ path: String, mode: String, check: String, blocked: Bool) {
    let fd = open(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
    if fd == -1 {
        let error = errno
        if blocked && denied(error) {
            report("\(mode) \(check) denied errno=\(error)")
            return
        }
        stop("\(mode) \(check): open errno=\(error)")
    }
    if blocked {
        close(fd)
        stop("\(mode) \(check): unexpectedly created a file")
    }
    var byte = marker
    let count = write(fd, &byte, 1)
    let closed = close(fd)
    guard count == 1, closed == 0 else { stop("\(mode) \(check): marker write failed") }
    report("\(mode) \(check) allowed")
}

private func connectLoopback(_ port: UInt16, mode: String, blocked: Bool) {
    let fd = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP)
    guard fd >= 0 else { stop("\(mode) loopback: socket errno=\(errno)") }
    var address = sockaddr_in()
    address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    address.sin_family = sa_family_t(AF_INET)
    address.sin_port = port.bigEndian
    address.sin_addr.s_addr = in_addr_t(INADDR_LOOPBACK).bigEndian
    let result = withUnsafePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
        }
    }
    let error = errno
    close(fd)
    if blocked && result == -1 && denied(error) {
        report("\(mode) loopback denied errno=\(error)")
    } else if !blocked && result == 0 {
        report("\(mode) loopback allowed")
    } else {
        stop("\(mode) loopback: unexpected connect result=\(result) errno=\(result == 0 ? 0 : error)")
    }
}

private func checkTemporaryFile(_ mode: String) {
    let path = (NSTemporaryDirectory() as NSString).appendingPathComponent("hyperframes-isolation.XXXXXX")
    var buffer = Array(path.utf8CString)
    guard let directory = mkdtemp(&buffer) else { stop("\(mode) scratch: mkdtemp errno=\(errno)") }
    let scratch = String(cString: directory)
    let file = scratch + "/marker"
    writeMarker(file, mode: mode, check: "scratch-write", blocked: false)
    readMarker(file, mode: mode, check: "scratch-read", blocked: false)
    guard unlink(file) == 0, rmdir(scratch) == 0 else { stop("\(mode) scratch: cleanup errno=\(errno)") }
    report("\(mode) scratch removed")
}

private func checkChild(_ executable: String, _ fixture: String, _ port: String) {
    // Explicit executable, no shell, no passed descriptors, same process group for timeout cleanup.
    let child = (executable as NSString).deletingLastPathComponent + "/inherit"
    let args = [child, "child", fixture, port].map { strdup($0) } + [nil]
    defer { for arg in args { free(arg) } }
    var pid: pid_t = 0
    let environment: [UnsafeMutablePointer<CChar>?] = [nil]
    let error = posix_spawn(&pid, child, nil, nil, args, environment)
    guard error == 0 else { stop("parent spawn: errno=\(error)") }
    var status: Int32 = 0
    var waited: pid_t
    repeat { waited = waitpid(pid, &status, 0) } while waited == -1 && errno == EINTR
    guard waited == pid, status == 0 else { stop("parent wait: pid=\(waited) status=\(status)") }
    report("parent child reaped")
}

private func runRenderWorker(_ executable: String, _ work: String, _ fixture: String, _ port: String, packed: Bool) -> Never {
    let node = packed ? (executable as NSString).deletingLastPathComponent + "/node" : "/opt/homebrew/bin/node"
    let args = [node, work + "/hyperframes-isolated-smoke.mjs", work, fixture, port].map { strdup($0) } + [nil]
    let env = ["PATH=/usr/bin:/bin", "LC_ALL=C", "HOME=\(work)", "TMPDIR=\(work)/scratch/"].map {
        $0.withCString { strdup($0) }
    } + [nil]
    execve(node, args, env)
    stop("render worker exec: errno=\(errno)")
}

private let args = CommandLine.arguments
guard (args.count == 4 && ["control", "parent", "child"].contains(args[1]) ||
       args.count == 5 && ["render", "render-packed"].contains(args[1])),
      args[2].hasPrefix("/"), (args[2] as NSString).lastPathComponent.hasPrefix(".hyperframes-isolation-"),
      let port = UInt16(args[3]), port != 0 else { stop("invalid probe invocation") }

private let mode = args[1]
private let fixture = args[2]
private let blocked = mode != "control"
readMarker(fixture + "/read-marker", mode: mode, check: "outside-read", blocked: blocked)
writeMarker(fixture + "/write-marker", mode: mode, check: "outside-create", blocked: blocked)
connectLoopback(port, mode: mode, blocked: blocked)
if blocked { checkTemporaryFile(mode) }
if mode == "parent" || mode.hasPrefix("render") { checkChild(args[0], fixture, args[3]) }
if mode.hasPrefix("render") { runRenderWorker(args[0], args[4], fixture, args[3], packed: mode == "render-packed") }
