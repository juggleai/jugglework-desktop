import Foundation

@main enum SecurityTests {
    static func main() throws {
        let signed = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
        let rights = try PropertyListSerialization.propertyList(from: signed, format: nil) as? [String: Bool]
        precondition(rights == ["com.apple.security.app-sandbox": true])
        let start = #"<div data-composition-id="demo" data-width="1280" data-height="720" data-duration="3">"#
        let layer = #"<div data-start="1" data-duration="2" data-track-index="0">文本</div>"#
        let html = start + layer + "</div>"
        func request(_ content: String, version: Any = 1) throws -> Composition {
            try Composition.decode(JSONSerialization.data(withJSONObject: ["protocol": version, "html": content]))
        }
        let good = try request(html)
        precondition(good.frames == 72 && good.document.contains(html))
        for payload in ["<script></script>", "<img src=file:///dummy>", "<iframe></iframe>",
                        "<video></video>", "<style>@import 'https://invalid.test'</style>",
                        "&#60;", "<svg/>", "\u{0}", String(repeating: "a", count: 257)] {
            precondition((try? request(html.replacingOccurrences(of: "文本", with: payload))) == nil)
        }
        for bad in [html + "!", start + String(repeating: layer, count: 13) + "</div>",
                    html.replacingOccurrences(of: "demo", with: "x\" onclick=\"x"),
                    html.replacingOccurrences(of: "start=\"1", with: "start=\"4"),
                    String(repeating: " ", count: 65536) + html] {
            precondition((try? request(bad)) == nil)
        }
        for version: Any in [true, "1", 2] as [Any] {
            precondition((try? request(html, version: version)) == nil)
        }
        print("Signed entitlement and offline grammar checks passed")
    }
}
