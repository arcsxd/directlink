import SwiftUI

/// Entry point. The whole UI lives in the shared web frontend, hosted by a
/// WKWebView; Swift provides the container and the native capabilities
/// (pickers, file storage, share sheet, QR scanner, Photos…) via NativeBridge.
@main
struct DirectLinkApp: App {
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            WebViewContainer(model: model)
                .ignoresSafeArea()
                .onOpenURL { url in model.handleIncoming(url: url) }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    if let url = activity.webpageURL { model.handleIncoming(url: url) }
                }
        }
        .onChange(of: scenePhase) { phase in
            model.scenePhaseChanged(phase)
        }
    }
}

/// Holds the web view controller and forwards app-level events to the web app.
@MainActor
final class AppModel: ObservableObject {
    weak var controller: WebViewController?
    private var pendingURL: URL?

    func attach(_ controller: WebViewController) {
        self.controller = controller
        if let url = pendingURL {
            pendingURL = nil
            controller.bridge.emit("link.open", ["url": url.absoluteString])
        }
    }

    func handleIncoming(url: URL) {
        guard let controller else {
            pendingURL = url
            return
        }
        controller.bridge.emit("link.open", ["url": url.absoluteString])
    }

    func scenePhaseChanged(_ phase: ScenePhase) {
        guard let controller else { return }
        let state: String
        switch phase {
        case .active: state = "active"
        case .inactive: state = "inactive"
        case .background: state = "background"
        @unknown default: state = "inactive"
        }
        controller.bridge.appStateChanged(state)
    }
}
