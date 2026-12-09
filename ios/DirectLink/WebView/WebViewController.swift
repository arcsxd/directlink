import SwiftUI
import UIKit
import WebKit

struct WebViewContainer: UIViewControllerRepresentable {
    let model: AppModel

    func makeUIViewController(context: Context) -> WebViewController {
        let vc = WebViewController()
        model.attach(vc)
        return vc
    }

    func updateUIViewController(_ uiViewController: WebViewController, context: Context) {}
}

/// Hosts the shared web frontend in a WKWebView and wires the NativeBridge.
final class WebViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private(set) var webView: WKWebView!
    private(set) var bridge: NativeBridge!
    private let config = AppConfig.current

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(named: "AccentColor")

        let wk = WKWebViewConfiguration()
        wk.allowsInlineMediaPlayback = true
        wk.mediaTypesRequiringUserActionForPlayback = []
        wk.websiteDataStore = .default() // persistent: settings + history survive relaunches
        if config.mode == .bundled {
            wk.setURLSchemeHandler(AppSchemeHandler(), forURLScheme: AppConfig.bundledScheme)
        }

        let controller = WKUserContentController()
        // Marks the page as running inside the app before any page script runs.
        let marker = WKUserScript(
            source: "window.__DIRECTLINK_NATIVE__ = Object.freeze({ platform: 'ios', bridgeVersion: \(NativeBridge.version) });",
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        controller.addUserScript(marker)
        wk.userContentController = controller

        webView = WKWebView(frame: .zero, configuration: wk)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.bounces = false
        webView.isOpaque = false
        webView.backgroundColor = .systemBackground
        #if DEBUG
        if #available(iOS 16.4, *) { webView.isInspectable = true } // Safari › Develop
        #endif
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: view.topAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])

        bridge = NativeBridge(webView: webView, presenter: self, config: config)
        // Reply-capable handler, restricted to the page content world.
        controller.addScriptMessageHandler(bridge, contentWorld: .page, name: NativeBridge.handlerName)

        webView.load(URLRequest(url: config.startURL))
    }

    // MARK: Navigation policy — only our own origin is loaded inside the app.

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { return decisionHandler(.cancel) }
        if config.isAllowed(url) || url.scheme == "about" || url.scheme == "blob" || url.scheme == "data" {
            if url.scheme == "blob" || url.scheme == "data", navigationAction.targetFrame?.isMainFrame == true {
                return decisionHandler(.cancel) // never replace the app with a blob/data document
            }
            return decisionHandler(.allow)
        }
        if url.scheme == "directlink" {
            bridge.emit("link.open", ["url": url.absoluteString])
            return decisionHandler(.cancel)
        }
        // External links (http/https/mailto/tel…) open outside the app.
        if ["http", "https", "mailto", "tel", "sms"].contains(url.scheme?.lowercased() ?? "") {
            UIApplication.shared.open(url)
        }
        decisionHandler(.cancel)
    }

    /// target=_blank / window.open → open externally, never a second web view.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url, ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
            UIApplication.shared.open(url)
        }
        return nil
    }

    /// Camera for the web QR scanner fallback — only for our own origin.
    @available(iOS 15.0, *)
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(config.isAllowed(origin: (origin.protocol, origin.host, origin.port)) && type == .camera ? .prompt : .deny)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // iOS may kill the web content process under memory pressure: reload the app.
        webView.load(URLRequest(url: config.startURL))
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancelar", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }

    /// Topmost presented controller, for presenting pickers/sheets.
    var topController: UIViewController {
        var top: UIViewController = self
        while let next = top.presentedViewController { top = next }
        return top
    }
}
