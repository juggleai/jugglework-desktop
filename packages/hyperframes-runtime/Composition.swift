import Foundation

enum Failure: Error { case invalid, unavailable, rendering }

struct Composition {
    static let limit = 65536
    let frames: Int
    let document: String

    static func readRequest() throws -> Composition {
        var data = Data()
        while let part = try FileHandle.standardInput.read(upToCount: 8192), !part.isEmpty {
            data.append(part)
            guard data.count <= limit else { throw Failure.invalid }
        }
        return try decode(data)
    }

    static func decode(_ data: Data) throws -> Composition {
        guard data.count <= limit, String(data: data, encoding: .utf8) != nil,
              let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              obj.count == 2, let version = obj["protocol"] as? NSNumber,
              CFGetTypeID(version) != CFBooleanGetTypeID(), version == 1,
              let html = obj["html"] as? String else { throw Failure.invalid }
        return try Composition(html)
    }

    // Parse a closed grammar, never load the input as a WebKit document.
    init(_ html: String) throws {
        let source = html as NSString
        var pos = 0
        func match(_ pattern: String) throws -> [String]? {
            let re = try NSRegularExpression(pattern: pattern)
            let range = NSRange(location: pos, length: source.length - pos)
            guard let m = re.firstMatch(in: html, options: .anchored, range: range) else { return nil }
            pos = m.range.upperBound
            return (1..<m.numberOfRanges).map { source.substring(with: m.range(at: $0)) }
        }
        guard html.utf8.count <= Self.limit,
              let root = try match(#"\s*<div data-composition-id="([a-zA-Z0-9_-]{1,64})" data-width="1280" data-height="720" data-duration="([1-5])">"#),
              let seconds = Int(root[1]) else { throw Failure.invalid }
        frames = seconds * 24
        var body = ""
        var count = 0
        while let layer = try match(#"\s*<div data-start="([0-4])" data-duration="([1-5])" data-track-index="([0-9]{1,2})">([^<>&\x00-\x1f]{1,256})</div>"#) {
            guard count < 12, let start = Int(layer[0]), let duration = Int(layer[1]),
                  start + duration <= seconds else { throw Failure.invalid }
            body += "<div data-start=\"\(start)\" data-duration=\"\(duration)\" data-track-index=\"\(layer[2])\">\(layer[3])</div>"
            count += 1
        }
        guard count > 0, try match(#"\s*</div>\s*"#) != nil, pos == source.length else { throw Failure.invalid }
        document = """
        <!doctype html><meta charset="utf-8">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; connect-src 'none'; media-src 'none'; frame-src 'none'; worker-src 'none'">
        <style>body{margin:0;background:#101628;color:white;overflow:hidden;font:36px system-ui}div>div{height:60px;line-height:60px;white-space:nowrap;opacity:0}</style>
        <div data-composition-id="\(root[0])" data-width="1280" data-height="720" data-duration="\(seconds)">\(body)</div>
        """
    }

    // Absolute samples; seeking backwards has no dependency on the previous DOM state.
    static let seek = """
    const root = document.querySelector('[data-composition-id]');
    for (const node of root.children) {
      const t = frame - Number(node.dataset.start) * 24;
      const n = Number(node.dataset.duration) * 24;
      node.style.opacity = String(Math.max(0, Math.min(1, (t+1)/6, (n-t)/6)));
      node.style.transform = `translateX(${32 + 80*t/n}px)`;
    }
    return root.offsetHeight > 0;
    """
}
