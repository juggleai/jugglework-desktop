import AppKit
import ScreenCaptureKit
import Vision
import CryptoKit
import CoreImage

// Single-window feed. No audio, display fallback, cursor, frame history or file output.
// The worker only keeps the most recent complete frame, even while OCR or inference is busy.
final class WindowFeed: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    struct Frame {
        let image: CGImage
        let revision: Int
    }
    private let lock = NSLock()
    private let context = CIContext(options: [.cacheIntermediates: false])
    private let samples = DispatchQueue(label: "com.jugglework.guide.video", qos: .userInitiated)
    private var capture: SCStream?
    private var digest: SHA256.Digest?
    private var last: Frame?
    private var failed = false
    private var closed = false
    var frame: Frame? { lock.withLock { last } }
    var unavailable: Bool { lock.withLock { failed || closed } }

    func start(id: CGWindowID, pid: pid_t, bounds: CGRect) {
        Task {
            do {
                let content: SCShareableContent
                if #available(macOS 14.4, *), pid == getpid() {
                    content = try await SCShareableContent.currentProcess
                } else {
                    guard CGPreflightScreenCaptureAccess() else { return stop(failure: true) }
                    content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
                }
                guard let window = content.windows.first(where: {
                    $0.windowID == id && $0.owningApplication?.processID == pid && $0.isOnScreen
                }), !bounds.isEmpty, !unavailable else { return stop(failure: true) }
                let filter = SCContentFilter(desktopIndependentWindow: window)
                let config = SCStreamConfiguration()
                let scale = min(2, 1280 / max(bounds.width, bounds.height))
                config.width = max(2, Int((bounds.width * scale).rounded()))
                config.height = max(2, Int((bounds.height * scale).rounded()))
                config.showsCursor = false
                config.capturesAudio = false
                config.ignoreShadowsSingleWindow = true
                config.queueDepth = 3
                config.pixelFormat = kCVPixelFormatType_32BGRA
                config.minimumFrameInterval = CMTime(value: 1, timescale: 5)
                let stream = SCStream(filter: filter, configuration: config, delegate: self)
                try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: samples)
                guard !unavailable else { return }
                try await stream.startCapture()
                let discard = lock.withLock {
                    if closed { return true }
                    capture = stream
                    return false
                }
                if discard { try? await stream.stopCapture() }
            } catch { stop(failure: true) }
        }
    }

    func stop(failure: Bool = false) {
        let stream = lock.withLock {
            closed = true
            failed = failed || failure
            last = nil
            digest = nil
            defer { capture = nil }
            return capture
        }
        stream?.stopCapture(completionHandler: nil)
    }
    func stream(_ stream: SCStream, didStopWithError error: Error) { stop(failure: true) }
    func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard !unavailable, type == .screen, buffer.isValid,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(buffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let status = attachments.first?[.status] as? Int, let state = SCFrameStatus(rawValue: status) else { return }
        if state == .blank || state == .stopped || state == .suspended { return stop(failure: true) }
        guard state == .complete, let pixels = buffer.imageBuffer else { return }
        let input = CIImage(cvPixelBuffer: pixels)
        guard let image = context.createCGImage(input, from: input.extent),
              let bytes = image.dataProvider?.data else { return }
        let hash = SHA256.hash(data: bytes as Data)
        lock.withLock {
            guard !closed, hash != digest else { return }
            digest = hash
            last = Frame(image: image, revision: (last?.revision ?? 0) + 1)
        }
    }
}

struct VisionText {
    let label: String
    let bounds: CGRect
}

struct WindowReading {
    let image: CGImage
    let text: [VisionText]
    let revision: Int

    init?(frame: WindowFeed.Frame, bounds: CGRect, masks: [CGRect]) {
        let w = frame.image.width, h = frame.image.height
        guard w > 0, h > 0, !bounds.isEmpty,
              let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        ctx.draw(frame.image, in: CGRect(x: 0, y: 0, width: w, height: h))
        ctx.setFillColor(gray: 0.25, alpha: 1)
        for mask in masks {
            let clipped = mask.insetBy(dx: -5, dy: -5).intersection(bounds)
            if clipped.isNull { continue }
            ctx.fill(CGRect(x: (clipped.minX - bounds.minX) / bounds.width * CGFloat(w),
                            y: (bounds.maxY - clipped.maxY) / bounds.height * CGFloat(h),
                            width: clipped.width / bounds.width * CGFloat(w),
                            height: clipped.height / bounds.height * CGFloat(h)).integral)
        }
        guard let safe = ctx.makeImage() else { return nil }
        image = safe
        revision = frame.revision
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["zh-Hans", "en-US"]
        request.usesLanguageCorrection = false
        request.minimumTextHeight = 0.009
        do { try VNImageRequestHandler(cgImage: safe).perform([request]) } catch { return nil }
        text = (request.results ?? []).prefix(80).compactMap { observation in
            guard let top = observation.topCandidates(1).first, top.confidence >= 0.4 else { return nil }
            let label = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
            let b = observation.boundingBox
            let rect = CGRect(x: bounds.minX + b.minX * bounds.width, y: bounds.minY + (1 - b.maxY) * bounds.height,
                              width: b.width * bounds.width, height: b.height * bounds.height).intersection(bounds)
            guard !label.isEmpty, label.count <= 100, !rect.isEmpty, !masks.contains(where: { $0.intersects(rect) }) else { return nil }
            return VisionText(label: label, bounds: rect)
        }
    }

    func jpeg() -> String? {
        guard let data = NSBitmapImageRep(cgImage: image).representation(using: .jpeg, properties: [.compressionFactor: 0.84]),
              data.count < 1_600_000 else { return nil }
        return data.base64EncodedString()
    }
}

// OCR regions may point to a label without an AX counterpart. Only the native
// helper knows the rectangle. Neither kind of reference is an operation ticket.
struct VisualScene {
    let display: CalculatorReading?
    let reading: WindowReading
    let controls: [GuideControl]
    let elements: [[String: Any]]
    let regions: [String: CGRect]
    let matched: Int
    let masks: [CGRect]

    init(reading: WindowReading, bounds: CGRect, controls: [GuideControl], masks: [CGRect], display: CalculatorReading? = nil) {
        self.display = display
        self.reading = reading
        self.controls = controls
        self.masks = masks
        func box(_ rect: CGRect) -> [Int] {
            [ (rect.minX - bounds.minX) / bounds.width, (rect.minY - bounds.minY) / bounds.height,
              (rect.maxX - bounds.minX) / bounds.width, (rect.maxY - bounds.minY) / bounds.height ]
                .map { Int(($0 * 1000).rounded()) }
        }
        var items: [[String: Any]] = controls.map { item in
            ["ref":item.ref, "label":item.label, "role":item.role, "box":box(item.bounds)]
        }
        var regions = [String:CGRect]()
        var matched = Set<Int>()
        for text in reading.text {
            let center = CGPoint(x:text.bounds.midX,y:text.bounds.midY)
            let hits = controls.indices.filter { controls[$0].bounds.contains(center) }
            if hits.count == 1, let i = hits.first {
                matched.insert(i)
                items[i]["visual"] = text.label
            } else if hits.isEmpty && items.count < 120 {
                let ref = "v\(regions.count + 1)"
                regions[ref] = text.bounds.insetBy(dx:-3,dy:-3).intersection(bounds)
                items.append(["ref":ref, "label":text.label, "role":"VisionText", "box":box(text.bounds)])
            }
        }
        self.elements = items
        self.regions = regions
        self.matched = matched.count
    }
}

final class LiveGuide {
    let feed = WindowFeed()
    private(set) var scene: VisualScene?
    private let start = ProcessInfo.processInfo.systemUptime
    let window: ProbeWindow
    init(_ window: ProbeWindow) {
        self.window = window
        feed.start(id:window.id, pid:window.pid, bounds:window.bounds)
    }
    deinit { feed.stop() }

    // Keep AX calls on the probe's serial queue. Vision can compile its model on
    // first use, so run it separately with a single in-flight frame and no backlog.
    private final class Job: @unchecked Sendable {
        private let lock = NSLock()
        private var value: WindowReading?
        private var finished = false
        let controls: [GuideControl]
        let masks: [CGRect]
        let started = ProcessInfo.processInfo.systemUptime
        init(frame: WindowFeed.Frame, bounds: CGRect, masks: [CGRect], controls: [GuideControl]) {
            self.controls = controls
            self.masks = masks
            DispatchQueue.global(qos:.userInitiated).async { [weak self] in
                guard self != nil else { return }
                let result = WindowReading(frame:frame,bounds:bounds,masks:masks)
                self?.lock.withLock { self?.value = result; self?.finished = true }
            }
        }
        func poll() -> (Bool, WindowReading?) { lock.withLock { (finished, value) } }
    }
    private var pending: Job?
    private var pendingDisplay: CalculatorReading?
    private(set) var details: [String:Any] = [:]

    func refresh() throws -> [String:Any] {
        guard window.current, window.pid == getpid() || (AXIsProcessTrusted() && CGPreflightScreenCaptureAccess()) else { throw VisionError.lost }
        guard let frame = feed.frame else {
            if feed.unavailable || ProcessInfo.processInfo.systemUptime - start > 7 { throw VisionError.unavailable }
            return ["ready":false]
        }
        if let job = pending {
            let (done, result) = job.poll()
            if !done && ProcessInfo.processInfo.systemUptime - job.started > 45 { throw VisionError.unavailable }
            if !done { return ["ready":false] }
            pending = nil
            guard let result else { throw VisionError.unavailable }
            scene = VisualScene(reading:result,bounds:window.bounds,controls:job.controls,masks:job.masks,display:pendingDisplay)
            details = scene?.liveDetails(window) ?? [:]
        }
        if scene?.reading.revision != frame.revision {
            let ax = window.guideControls()
            // The built-in, fixed demo has no editable fields and never shows user data.
            guard let masks = ax.masks ?? (window.pid == getpid() ? [] : nil) else { throw VisionError.privateWindow }
            guard window.current else { throw VisionError.lost }
            pendingDisplay = ax.display
            pending = Job(frame:frame,bounds:window.bounds,masks:masks,controls:ax.controls)
            if scene == nil { return ["ready":false] }
        }
        guard let scene else { throw VisionError.unavailable }
        return ["ready":true, "revision":scene.reading.revision, "texts":scene.reading.text.count,
                "controls":scene.controls.count, "matched":scene.matched]
    }

    func current(_ revision: Int) -> Bool {
        window.current && revision == scene?.reading.revision && revision == feed.frame?.revision
    }
}

enum VisionError: String, Error {
    case lost = "target_changed", unavailable = "vision_unavailable", privateWindow = "vision_private"
}
