import AppKit
import CryptoKit

// Numeric AX values are allowed only for the standard system calculator display.
// Never copy arbitrary text fields into live status or persisted diagnostics.
struct CalculatorReading {
    let value: String
    let rect: CGRect

    init?(_ node: AXUIElement, window: ProbeWindow) {
        let prefix = "StandardInputView;value:"
        guard let id = window.attribute(node, kAXIdentifierAttribute) as? String, id.hasPrefix(prefix),
              let frame = window.frame(node), !frame.isEmpty, window.bounds.contains(frame) else { return nil }
        let text = Self.normalized(String(id.dropFirst(prefix.count)))
        guard !text.isEmpty, text.count <= 30, text.allSatisfy({ "0123456789.+-*/".contains($0) }) else { return nil }
        value = text
        rect = frame
    }

    static func normalized(_ raw: String) -> String {
        raw.replacingOccurrences(of:" ",with:"").replacingOccurrences(of:",",with:"")
            .replacingOccurrences(of:"−",with:"-").replacingOccurrences(of:"×",with:"*")
            .replacingOccurrences(of:"÷",with:"/")
    }
}

extension VisualScene {
    // Only inspect the display strip. Changes to the title bar or key highlights
    // must not be accepted as evidence that pressing a key changed the display.
    func liveDetails(_ window: ProbeWindow) -> [String:Any] {
        let bounds = window.bounds
        if window.pid == getpid() {
            let names = reading.text.filter { ["海风项目","青山项目"].contains($0.label) }.sorted { $0.bounds.midX < $1.bounds.midX }
            if names.count == 2 && names[0].label != names[1].label { return ["card":names[0].label] }
        }
        guard let display else {
            // Ignore mere cursor, selection and window shadow changes.
            let labels = reading.text.map { $0.label } + controls.map { $0.label }
            return ["signature": Data(SHA256.hash(data:Data(labels.joined(separator:"\n").utf8))).base64EncodedString()]
        }
        let texts = reading.text.filter { display.rect.contains(CGPoint(x:$0.bounds.midX,y:$0.bounds.midY)) }
        let match = texts.contains { CalculatorReading.normalized($0.label) == display.value }
        let sx = CGFloat(reading.image.width)/bounds.width
        let sy = CGFloat(reading.image.height)/bounds.height
        let crop = CGRect(x:(display.rect.minX-bounds.minX)*sx,y:(display.rect.minY-bounds.minY)*sy,
                          width:display.rect.width*sx,height:display.rect.height*sy).integral
        guard let pixels = reading.image.cropping(to:crop),
              let ctx = CGContext(data:nil,width:pixels.width,height:pixels.height,bitsPerComponent:8,bytesPerRow:pixels.width,
                                  space:CGColorSpaceCreateDeviceGray(),bitmapInfo:CGImageAlphaInfo.none.rawValue),
              let ptr = ctx.data else { return [:] }
        ctx.draw(pixels,in:CGRect(origin:.zero,size:crop.size))
        let digest = Data(SHA256.hash(data:Data(bytes:ptr,count:pixels.width*pixels.height))).base64EncodedString()
        var details: [String:Any] = ["display":display.value,"corroborated":match,"strip":digest]
        // The result line above the entry disappears on a fresh calculation.
        // Hash only its right-hand interior, excluding the toolbar, keypad and cursor.
        let h = min(32, display.rect.minY - bounds.minY - 32)
        if h >= 12 {
            let row = CGRect(x:crop.minX + crop.width * 0.35, y:crop.minY - h * sy,
                             width:crop.width * 0.6, height:h * sy).integral
            if let line = reading.image.cropping(to:row), let bytes = line.dataProvider?.data {
                details["expressionStrip"] = Data(SHA256.hash(data:bytes as Data)).base64EncodedString()
            }
        }
        return details
    }
}
