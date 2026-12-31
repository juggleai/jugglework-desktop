import AppKit
import WebKit
import AVFoundation
import VideoToolbox
import Security

@MainActor private final class DOMProbe: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        Task { @MainActor in
            do {
                try await Page().diagnoseBlank()
                print("offline WebKit blank document ready")
                exit(0)
            } catch { exit(76) }
        }
    }
}

@main enum Runtime {
    // No runtime override. Entitlements are not evidence of effective XPC confinement.
    private static func verifiedIsolation() -> Bool { false }

    @MainActor static func main() {
        guard CommandLine.arguments.count == 2 else { exit(64) }
        let isolated = verifiedIsolation()
        switch CommandLine.arguments[1] {
        case "--diagnose-dom":
            signal(SIGALRM, SIG_DFL)
            alarm(20)
            let app = NSApplication.shared
            app.setActivationPolicy(.accessory)
            let delegate = DOMProbe()
            app.delegate = delegate
            withExtendedLifetime(delegate) { app.run() }
            exit(77)
        case "--diagnose", "--diagnose-webkit":
            guard let task = SecTaskCreateFromSelf(nil),
                  SecTaskCopyValueForEntitlement(task, "com.apple.security.app-sandbox" as CFString, nil) as? Bool == true,
                  let sentinel = ProcessInfo.processInfo.environment["HF_TEST_SENTINEL"],
                  sentinel.hasSuffix("/sandbox-sentinel") else { exit(64) }
            let fd = open(sentinel, O_RDONLY)
            guard fd == -1, errno == EPERM || errno == EACCES else { exit(71) }
            let sock = socket(AF_INET, SOCK_STREAM, 0)
            guard sock >= 0 else { exit(72) }
            var address = sockaddr_in()
            address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            address.sin_family = sa_family_t(AF_INET)
            address.sin_port = UInt16(9).bigEndian
            address.sin_addr.s_addr = inet_addr("127.0.0.1")
            let result = withUnsafePointer(to: &address) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(sock, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
            }
            guard result == -1, errno == EPERM || errno == EACCES else { exit(73) }
            close(sock)
            var session: VTCompressionSession?
            let status = VTCompressionSessionCreate(allocator: nil, width: 1280, height: 720,
                codecType: kCMVideoCodecType_H264, encoderSpecification: nil, imageBufferAttributes: nil,
                compressedDataAllocator: nil, outputCallback: nil, refcon: nil, compressionSessionOut: &session)
            guard status == noErr, let session else { exit(74) }
            guard VTCompressionSessionPrepareToEncodeFrames(session) == noErr else { exit(75) }
            VTCompressionSessionInvalidate(session)
            print("sandbox: external sentinel and TCP denied; H264 encoder prepared")
            if CommandLine.arguments[1] == "--diagnose" { exit(0) }
            signal(SIGALRM, SIG_DFL)
            alarm(20)
            let app = NSApplication.shared
            app.setActivationPolicy(.prohibited)
            Task { @MainActor in
                do {
                    let probe = try Composition(#"<div data-composition-id="probe" data-width="1280" data-height="720" data-duration="1"><div data-start="0" data-duration="1" data-track-index="0">probe</div></div>"#)
                    try await Page().diagnose(probe)
                    print("offline DOM: navigation, script policy and absolute seeking verified")
                    exit(0)
                } catch { exit(76) }
            }
            app.run()
            exit(77)
        case "--preflight":
            print("{\"protocol\":1,\"isolated\":\(isolated)}")
            exit(isolated ? 0 : 69)
        case "--render":
            guard isolated else { exit(69) }
        default: exit(64)
        }
        signal(SIGALRM, SIG_DFL)
        alarm(45)
        do {
            let composition = try Composition.readRequest()
            let app = NSApplication.shared
            app.setActivationPolicy(.prohibited)
            Task { @MainActor in
                do {
                    let movie = try await Page().render(composition)
                    try FileHandle.standardOutput.write(contentsOf: movie)
                    exit(0)
                } catch { exit(70) }
            }
            app.run()
            exit(70)
        } catch { exit(65) }
    }
}

@MainActor private final class Page: NSObject, WKNavigationDelegate {
    private var initial = true
    private var pending: CheckedContinuation<Void, Error>?

    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard initial, action.targetFrame?.isMainFrame == true,
              action.request.url?.absoluteString == "about:blank", !action.shouldPerformDownload else {
               NSLog("HyperFrames: unexpected navigation initial=%d blank=%d main=%d", initial, action.request.url?.absoluteString == "about:blank", action.targetFrame?.isMainFrame == true)
               decisionHandler(.cancel)
            exit(70)
        }
        initial = false
        decisionHandler(.allow)
    }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        guard !initial, view.url?.absoluteString == "about:blank", let ready = pending else { exit(78) }
        pending = nil
        ready.resume()
    }
    func webViewWebContentProcessDidTerminate(_ view: WKWebView) { exit(79) }
    func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { exit(80) }
    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { exit(81) }

    func diagnoseBlank() async throws {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 32, height: 32), configuration: config)
        let window = NSWindow(contentRect: view.frame, styleMask: .borderless, backing: .buffered, defer: false)
        window.contentView = view
        defer { window.contentView = nil }
        view.navigationDelegate = self
        try await withCheckedThrowingContinuation { continuation in
            pending = continuation
            view.loadHTMLString("<!doctype html><title>offline</title>", baseURL: nil)
        }
        guard view.url?.absoluteString == "about:blank" else { throw Failure.unavailable }
    }

    func diagnose(_ composition: Composition) async throws {
        let view = try await load(composition)
        for frame in [0, 23, 6] {
            let result = try await view.callAsyncJavaScript(Composition.seek, arguments: ["frame": frame], in: nil, contentWorld: .defaultClient)
            guard result as? Bool == true else { throw Failure.unavailable }
        }
        guard !view.configuration.defaultWebpagePreferences.allowsContentJavaScript,
              !view.configuration.websiteDataStore.isPersistent,
              view.url?.absoluteString == "about:blank" else { throw Failure.unavailable }
    }

    private func load(_ composition: Composition) async throws -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.mediaTypesRequiringUserActionForPlayback = .all
        config.allowsAirPlayForMediaPlayback = false
        let rules = #"[{"trigger":{"url-filter":"^[a-z][a-z0-9+.-]*:"},"action":{"type":"block"}},{"trigger":{"url-filter":"^about:blank$"},"action":{"type":"ignore-previous-rules"}}]"#
        let blocker = try await WKContentRuleListStore.default().compileContentRuleList(
            forIdentifier: "offline-v1", encodedContentRuleList: rules)
        guard let blocker else { throw Failure.unavailable }
        config.userContentController.add(blocker)
        let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 1280, height: 720), configuration: config)
        view.navigationDelegate = self
        view.setAllMediaPlaybackSuspended(true, completionHandler: nil)
        try await withCheckedThrowingContinuation { continuation in
            pending = continuation
            view.loadHTMLString(composition.document, baseURL: nil)
        }
        return view
    }

    func render(_ composition: Composition) async throws -> Data {
        let view = try await load(composition)
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mp4")
        defer { try? FileManager.default.removeItem(at: url) }
        let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        let track = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: 1280, AVVideoHeightKey: 720,
            AVVideoCompressionPropertiesKey: [AVVideoAllowFrameReorderingKey: false, AVVideoExpectedSourceFrameRateKey: 24]])
        let pixels = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: track, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String: 1280, kCVPixelBufferHeightKey as String: 720])
        guard writer.canAdd(track) else { throw Failure.rendering }
        writer.add(track)
        guard writer.startWriting() else { throw Failure.rendering }
        writer.startSession(atSourceTime: .zero)
        let snapshot = WKSnapshotConfiguration()
        snapshot.afterScreenUpdates = true
        for frame in 0..<composition.frames {
            let ok = try await view.callAsyncJavaScript(Composition.seek, arguments: ["frame": frame],
                                                        in: nil, contentWorld: .defaultClient)
            guard ok as? Bool == true else { throw Failure.rendering }
            let image = try await view.takeSnapshot(configuration: snapshot)
            while !track.isReadyForMoreMediaData {
                guard writer.status == .writing else { throw Failure.rendering }
                try await Task.sleep(nanoseconds: 2_000_000)
            }
            try autoreleasepool {
                let buffer = try raster(image, pool: pixels.pixelBufferPool)
                guard pixels.append(buffer, withPresentationTime: CMTime(value: Int64(frame), timescale: 24))
                else { throw Failure.rendering }
            }
        }
        writer.endSession(atSourceTime: CMTime(value: Int64(composition.frames), timescale: 24))
        track.markAsFinished()
        await writer.finishWriting()
        guard writer.status == .completed else { throw Failure.rendering }
        let movie = try Data(contentsOf: url)
        guard !movie.isEmpty else { throw Failure.rendering }
        return movie
    }

    private func raster(_ image: NSImage, pool: CVPixelBufferPool?) throws -> CVPixelBuffer {
        var storage: CVPixelBuffer?
        guard let pool, CVPixelBufferPoolCreatePixelBuffer(nil, pool, &storage) == kCVReturnSuccess,
              let buffer = storage, CVPixelBufferLockBaseAddress(buffer, []) == kCVReturnSuccess
        else { throw Failure.rendering }
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        guard let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil),
              let address = CVPixelBufferGetBaseAddress(buffer),
              let context = CGContext(data: address, width: 1280, height: 720, bitsPerComponent: 8,
                  bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), space: CGColorSpaceCreateDeviceRGB(),
                  bitmapInfo: CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue)
        else { throw Failure.rendering }
        context.draw(cg, in: CGRect(x: 0, y: 0, width: 1280, height: 720))
        return buffer
    }
}
