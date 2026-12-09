import Foundation
import UniformTypeIdentifiers
import WebKit

/// Serves the bundled frontend (DirectLink/WebApp) under dlapp://localhost/…
/// Only files inside the WebApp folder can be served (no path traversal).
final class AppSchemeHandler: NSObject, WKURLSchemeHandler {
    private let root: URL

    override init() {
        root = (Bundle.main.resourceURL ?? URL(fileURLWithPath: "/")).appendingPathComponent("WebApp", isDirectory: true).standardizedFileURL
        super.init()
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url, url.host?.lowercased() == AppConfig.bundledHost else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }
        var path = url.path
        if path.isEmpty || path == "/" { path = "/index.html" }
        let fileURL = root.appendingPathComponent(String(path.dropFirst())).standardizedFileURL
        guard fileURL.path.hasPrefix(root.path + "/") else {
            respond(urlSchemeTask, url: url, status: 403, data: Data(), mime: "text/plain")
            return
        }
        var target = fileURL
        var isDir: ObjCBool = false
        if !FileManager.default.fileExists(atPath: target.path, isDirectory: &isDir) || isDir.boolValue {
            // SPA fallback
            target = root.appendingPathComponent("index.html")
        }
        guard let data = try? Data(contentsOf: target) else {
            respond(urlSchemeTask, url: url, status: 404, data: Data("Not found".utf8), mime: "text/plain")
            return
        }
        let mime = UTType(filenameExtension: target.pathExtension)?.preferredMIMEType ?? mimeFallback(target.pathExtension)
        respond(urlSchemeTask, url: url, status: 200, data: data, mime: mime)
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}

    private func mimeFallback(_ ext: String) -> String {
        switch ext.lowercased() {
        case "js", "mjs": return "text/javascript"
        case "css": return "text/css"
        case "html": return "text/html"
        case "svg": return "image/svg+xml"
        case "webmanifest", "json": return "application/json"
        default: return "application/octet-stream"
        }
    }

    private func respond(_ task: WKURLSchemeTask, url: URL, status: Int, data: Data, mime: String) {
        let headers = [
            "Content-Type": mime.hasPrefix("text/") ? "\(mime); charset=utf-8" : mime,
            "Content-Length": "\(data.count)",
            "Cache-Control": "no-cache",
            // Defense in depth: only our own scripts; WebSocket/WebRTC allowed anywhere (signaling URL is configurable).
            "Content-Security-Policy": "default-src 'self' dlapp:; script-src 'self' dlapp:; style-src 'self' dlapp: 'unsafe-inline'; img-src 'self' dlapp: data: blob:; media-src 'self' blob: data:; connect-src *; worker-src 'self' blob:",
        ]
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }
}
