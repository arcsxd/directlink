import Foundation

/// A validated request coming from JavaScript.
/// Wire format: { v: 1, method: "<name>", params: { ... } }
struct BridgeRequest {
    static let allowedMethods: Set<String> = [
        "app.info", "app.keepAwake", "app.backgroundTask", "app.openExternal", "haptics.impact",
        "picker.documents", "picker.media", "scanner.scanQR",
        "clipboard.read", "clipboard.write",
        "file.read", "file.release", "file.beginWrite", "file.write", "file.finish", "file.abort",
        "file.exists", "file.delete", "file.share", "file.preview", "file.saveToPhotos", "file.export",
        "share.text", "inbox.take",
    ]

    enum ParseError: LocalizedError, Equatable {
        case malformed, unsupportedVersion, unknownMethod(String), missing(String), invalid(String)
        var errorDescription: String? {
            switch self {
            case .malformed: return "Mensagem inválida."
            case .unsupportedVersion: return "Versão da ponte não suportada."
            case .unknownMethod(let m): return "Método não permitido: \(m)"
            case .missing(let k): return "Parâmetro ausente: \(k)"
            case .invalid(let k): return "Parâmetro inválido: \(k)"
            }
        }
    }

    let method: String
    let params: [String: Any]

    init(body: Any) throws {
        guard let dict = body as? [String: Any] else { throw ParseError.malformed }
        guard (dict["v"] as? NSNumber)?.intValue == 1 else { throw ParseError.unsupportedVersion }
        guard let method = dict["method"] as? String, method.count <= 64 else { throw ParseError.malformed }
        guard BridgeRequest.allowedMethods.contains(method) else { throw ParseError.unknownMethod(method) }
        self.method = method
        self.params = (dict["params"] as? [String: Any]) ?? [:]
    }

    // MARK: Typed accessors (all validate type and bounds)

    func string(_ key: String, max: Int = 4096) throws -> String {
        guard let v = params[key] as? String else { throw ParseError.missing(key) }
        guard v.count <= max else { throw ParseError.invalid(key) }
        return v
    }

    func int(_ key: String, min: Int64 = 0, max: Int64 = Int64.max) throws -> Int64 {
        guard let n = params[key] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { throw ParseError.missing(key) }
        let d = n.doubleValue
        guard d.rounded() == d, d >= Double(min), d <= Double(max) else { throw ParseError.invalid(key) }
        return n.int64Value
    }

    func bool(_ key: String) throws -> Bool {
        guard let n = params[key] as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { throw ParseError.missing(key) }
        return n.boolValue
    }

    /// File ids are opaque tokens issued by FileStore: "o:<uuid>", "w:<uuid>" or "r:<name>".
    func fileId(_ key: String = "id") throws -> String {
        let id = try string(key, max: 260)
        guard id.count > 2, ["o:", "w:", "r:"].contains(String(id.prefix(2))), !id.contains("/"), !id.contains("\0") else {
            throw ParseError.invalid(key)
        }
        return id
    }
}
