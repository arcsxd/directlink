import UIKit
import UserNotifications
import WebKit

/// JavaScript ⇄ Swift bridge.
///
/// Security model:
///  - Registered with `addScriptMessageHandler(_:contentWorld:name:)` (reply-capable).
///  - Every message must come from the MAIN FRAME of the configured app origin
///    (bundled `dlapp://localhost` or the configured remote HTTPS origin).
///    Any other page (e.g. a link that somehow got loaded) gets "forbidden".
///  - Only whitelisted methods with validated, typed parameters are executed.
///  - JavaScript never handles filesystem paths, only opaque file ids.
@MainActor
final class NativeBridge: NSObject, WKScriptMessageHandlerWithReply {
    static let handlerName = "directlink"
    static let version = 1

    private weak var webView: WKWebView?
    private weak var presenter: WebViewController?
    private let config: AppConfig
    let store: FileStore
    private lazy var pickers = Pickers(store: store)
    private let shareService = ShareService()
    private let io = DispatchQueue(label: "app.directlink.bridge.io", qos: .userInitiated)
    private var busy = false
    /// Connected to a peer with notifications on: keep running briefly in the background.
    private var stayConnected = false
    private var backgroundTask: UIBackgroundTaskIdentifier = .invalid

    init(webView: WKWebView, presenter: WebViewController, config: AppConfig) {
        self.webView = webView
        self.presenter = presenter
        self.config = config
        self.store = FileStore(appGroup: config.appGroup)
        super.init()
    }

    // MARK: WKScriptMessageHandlerWithReply

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, config.isAllowed(origin: (origin.protocol, origin.host, origin.port)) else {
            replyHandler(["ok": false, "error": "forbidden"], nil)
            return
        }
        let request: BridgeRequest
        do {
            request = try BridgeRequest(body: message.body)
        } catch {
            replyHandler(["ok": false, "error": error.localizedDescription], nil)
            return
        }
        Task {
            do {
                let result = try await self.handle(request)
                replyHandler(["ok": true, "result": result ?? NSNull()], nil)
            } catch {
                replyHandler(["ok": false, "error": error.localizedDescription], nil)
            }
        }
    }

    // MARK: Native → JS events

    func emit(_ name: String, _ payload: [String: Any]) {
        Task {
            _ = try? await webView?.callAsyncJavaScript(
                "if (window.__directlinkNativeEmit) window.__directlinkNativeEmit(name, payload);",
                arguments: ["name": name, "payload": payload],
                contentWorld: .page
            )
        }
    }

    func appStateChanged(_ state: String) {
        emit("app.state", ["state": state])
        if state == "background", busy || stayConnected { beginBackgroundTask() }
        if state == "active" {
            endBackgroundTask()
            let count = store.inboxCount()
            if count > 0 { emit("inbox.available", ["count": count]) }
        }
    }

    /// iOS gives a backgrounded app only a short grace period (typically ~30 s).
    /// We use it so a transfer in progress is not cut instantly when the user
    /// switches apps; long transfers still need the app in the foreground.
    private func beginBackgroundTask() {
        guard backgroundTask == .invalid else { return }
        backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "DirectLinkTransfer") { [weak self] in
            self?.endBackgroundTask()
        }
    }

    private func endBackgroundTask() {
        guard backgroundTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTask)
        backgroundTask = .invalid
    }

    // MARK: Dispatch

    private func onIO<T>(_ work: @escaping () throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { cont in
            io.async { cont.resume(with: Result { try work() }) }
        }
    }

    private func handle(_ r: BridgeRequest) async throws -> Any? {
        guard let presenter else { throw BridgeRequest.ParseError.malformed }
        let store = self.store
        switch r.method {
        case "app.info":
            let device = UIDevice.current
            return [
                "platform": "ios",
                "appVersion": Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0",
                "osVersion": device.systemVersion,
                "model": device.model,
                "deviceName": device.name,
                "bridgeVersion": NativeBridge.version,
            ]
        case "app.keepAwake":
            busy = try r.bool("on")
            UIApplication.shared.isIdleTimerDisabled = busy
            if !busy { endBackgroundTask() }
            return nil
        case "app.backgroundTask":
            if try r.bool("begin") { beginBackgroundTask() } else { endBackgroundTask() }
            return nil
        case "app.stayConnected":
            stayConnected = try r.bool("on")
            return nil
        case "notify.permission":
            let center = UNUserNotificationCenter.current()
            var status = await center.notificationSettings().authorizationStatus
            if try r.bool("request"), status == .notDetermined {
                _ = try? await center.requestAuthorization(options: [.alert, .sound, .badge])
                status = await center.notificationSettings().authorizationStatus
            }
            switch status {
            case .authorized, .provisional, .ephemeral: return "granted"
            case .denied: return "denied"
            default: return "default"
            }
        case "notify.show":
            // Only raised by the web app while it is in the background.
            let content = UNMutableNotificationContent()
            content.title = try r.string("title", max: 120)
            content.body = try r.string("body", max: 400)
            content.sound = .default
            let tag = try r.string("tag", max: 64)
            try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: tag, content: content, trigger: nil))
            return nil
        case "app.openExternal":
            guard let url = URL(string: try r.string("url", max: 2048)), ["http", "https"].contains(url.scheme?.lowercased() ?? "") else {
                throw BridgeRequest.ParseError.invalid("url")
            }
            await UIApplication.shared.open(url)
            return nil
        case "haptics.impact":
            switch try r.string("style", max: 16) {
            case "success": UINotificationFeedbackGenerator().notificationOccurred(.success)
            case "warning": UINotificationFeedbackGenerator().notificationOccurred(.warning)
            case "error": UINotificationFeedbackGenerator().notificationOccurred(.error)
            case "heavy": UIImpactFeedbackGenerator(style: .heavy).impactOccurred()
            case "medium": UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            default: UIImpactFeedbackGenerator(style: .light).impactOccurred()
            }
            return nil

        case "picker.documents":
            let multiple = (try? r.bool("multiple")) ?? true
            return try await pickers.pickDocuments(from: presenter.topController, multiple: multiple).map(\.dictionary)
        case "picker.media":
            let limit = Int((try? r.int("limit", max: 500)) ?? 0)
            return try await pickers.pickMedia(from: presenter.topController, limit: limit).map(\.dictionary)
        case "scanner.scanQR":
            guard let text = await QRScannerViewController.scan(from: presenter.topController) else { return nil }
            return ["text": text]

        case "clipboard.read":
            let pb = UIPasteboard.general
            if pb.hasImages, let image = pb.image, let data = image.pngData() {
                let d = try await onIO { try store.registerOutgoing(data: data, name: "colado-\(Int(Date().timeIntervalSince1970)).png") }
                return ["file": d.dictionary]
            }
            if let text = pb.string { return ["text": text] }
            if let url = pb.url { return ["text": url.absoluteString] }
            return nil
        case "clipboard.write":
            UIPasteboard.general.string = try r.string("text", max: 5_000_000)
            return nil

        case "file.read":
            let id = try r.fileId()
            let offset = try r.int("offset")
            let length = Int(try r.int("length", max: Int64(FileStore.maxReadChunk)))
            return try await onIO { try store.read(id: id, offset: offset, length: length).base64EncodedString() }
        case "file.release":
            let id = try r.fileId()
            try await onIO { store.release(id: id) }
            return nil
        case "file.beginWrite":
            let name = try r.string("name", max: 1024)
            let size = try r.int("size")
            let mime = (try? r.string("mime", max: 256)) ?? "application/octet-stream"
            let id = try await onIO { try store.beginWrite(name: name, size: size, mime: mime) }
            return ["id": id]
        case "file.write":
            let id = try r.fileId()
            let offset = try r.int("offset")
            let b64 = try r.string("data", max: 12 * 1024 * 1024)
            guard let data = Data(base64Encoded: b64) else { throw BridgeRequest.ParseError.invalid("data") }
            try await onIO { try store.write(id: id, offset: offset, data: data) }
            return nil
        case "file.finish":
            let id = try r.fileId()
            return try await onIO { try store.finishWrite(id: id) }.dictionary
        case "file.abort":
            let id = try r.fileId()
            try await onIO { store.abortWrite(id: id) }
            return nil
        case "file.exists":
            let id = try r.fileId()
            return store.exists(id: id)
        case "file.delete":
            let id = try r.fileId()
            try await onIO { try store.delete(id: id) }
            return nil
        case "file.share":
            let url = try store.url(for: try r.fileId())
            return ["completed": await shareService.share(items: [url], from: presenter.topController)]
        case "file.preview":
            shareService.preview(url: try store.url(for: try r.fileId()), from: presenter.topController)
            return nil
        case "file.saveToPhotos":
            try await shareService.saveToPhotos(url: try store.url(for: try r.fileId()))
            return nil
        case "file.export":
            let url = try store.url(for: try r.fileId())
            return ["completed": await shareService.export(url: url, from: presenter.topController)]
        case "share.text":
            let text = try r.string("text", max: 5_000_000)
            let item: Any
            if let url = URL(string: text), ["http", "https"].contains(url.scheme?.lowercased() ?? "") { item = url } else { item = text }
            return ["completed": await shareService.share(items: [item], from: presenter.topController)]
        case "inbox.take":
            return try await onIO { store.takeInbox().map(\.dictionary) }
        default:
            throw BridgeRequest.ParseError.unknownMethod(r.method)
        }
    }
}
