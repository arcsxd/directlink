import Foundation

/// Web content configuration, read from Info.plist (filled from Config/*.xcconfig).
struct AppConfig {
    enum Mode { case bundled, remote }

    /// Custom scheme used to serve the bundled frontend (see AppSchemeHandler).
    static let bundledScheme = "dlapp"
    static let bundledHost = "localhost"

    let mode: Mode
    let startURL: URL
    /// Origin allowed to use the NativeBridge and to be navigated inside the web view.
    let allowedOrigin: (scheme: String, host: String, port: Int?)
    let appGroup: String?

    static let current: AppConfig = {
        let info = Bundle.main.infoDictionary ?? [:]
        let modeString = (info["DLWebMode"] as? String)?.lowercased() ?? "bundled"
        let group = (info["DLAppGroup"] as? String).flatMap { $0.isEmpty || $0.contains("$(") ? nil : $0 }
        if modeString == "remote",
           let raw = info["DLRemoteURL"] as? String,
           let url = URL(string: raw),
           let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
           let host = url.host?.lowercased() {
            return AppConfig(mode: .remote, startURL: url, allowedOrigin: (scheme, host, url.port), appGroup: group)
        }
        let url = URL(string: "\(bundledScheme)://\(bundledHost)/index.html")!
        return AppConfig(mode: .bundled, startURL: url, allowedOrigin: (bundledScheme, bundledHost, nil), appGroup: group)
    }()

    func isAllowed(_ url: URL?) -> Bool {
        guard let url, let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased() else { return false }
        return scheme == allowedOrigin.scheme && host == allowedOrigin.host && url.port == allowedOrigin.port
    }

    func isAllowed(origin: (scheme: String, host: String, port: Int)) -> Bool {
        let expectedPort = allowedOrigin.port ?? 0
        return origin.scheme.lowercased() == allowedOrigin.scheme
            && origin.host.lowercased() == allowedOrigin.host
            && (origin.port == expectedPort || (allowedOrigin.port == nil && origin.port == 0))
    }
}
