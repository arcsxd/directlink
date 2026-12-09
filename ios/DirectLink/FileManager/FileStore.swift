import Foundation
import UniformTypeIdentifiers

/// Native file storage used by the bridge. JavaScript never sees or passes
/// filesystem paths — only opaque ids:
///   o:<uuid>   picked/outgoing file (copied into tmp/Outbox)
///   w:<uuid>   file being received (tmp/Incoming, not visible yet)
///   r:<name>   finished received file in Documents/Received (visible in the Files app)
final class FileStore {
    enum StoreError: LocalizedError {
        case notFound, badOffset, insufficientSpace(Int64), invalidName, tooLarge
        var errorDescription: String? {
            switch self {
            case .notFound: return "Arquivo não encontrado."
            case .badOffset: return "Posição de escrita inválida."
            case .insufficientSpace(let need):
                return "Espaço insuficiente no iPhone (necessário: \(ByteCountFormatter.string(fromByteCount: need, countStyle: .file)))."
            case .invalidName: return "Nome de arquivo inválido."
            case .tooLarge: return "Bloco de leitura muito grande."
            }
        }
    }

    struct Descriptor {
        let id: String
        let name: String
        let size: Int64
        let mime: String
        var thumbnail: String?

        var dictionary: [String: Any] {
            var d: [String: Any] = ["id": id, "name": name, "size": NSNumber(value: size), "mime": mime]
            if let thumbnail { d["thumbnail"] = thumbnail }
            return d
        }
    }

    private struct Writer {
        let handle: FileHandle
        let tempURL: URL
        let name: String
        let mime: String
        var written: Int64
    }

    static let maxReadChunk = 8 * 1024 * 1024

    let outboxDir: URL
    let incomingDir: URL
    let receivedDir: URL
    let appGroupInbox: URL?
    private var outbox: [String: URL] = [:]
    private var writers: [String: Writer] = [:]
    private let lock = NSLock()

    init(baseTemp: URL = FileManager.default.temporaryDirectory,
         documents: URL = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0],
         appGroup: String? = AppConfig.current.appGroup) {
        outboxDir = baseTemp.appendingPathComponent("Outbox", isDirectory: true)
        incomingDir = baseTemp.appendingPathComponent("Incoming", isDirectory: true)
        receivedDir = documents.appendingPathComponent("Received", isDirectory: true)
        if let appGroup, let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup) {
            appGroupInbox = container.appendingPathComponent("Inbox", isDirectory: true)
        } else {
            appGroupInbox = nil
        }
        for dir in [outboxDir, incomingDir, receivedDir] {
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        }
        // Leftovers from a previous run (crash/kill) are useless: clean them.
        try? FileManager.default.contentsOfDirectory(at: incomingDir, includingPropertiesForKeys: nil).forEach { try? FileManager.default.removeItem(at: $0) }
    }

    // MARK: Names

    static func sanitize(_ name: String) -> String {
        let bad = CharacterSet(charactersIn: "/\\:*?\"<>|").union(.controlCharacters).union(.newlines)
        var cleaned = name.components(separatedBy: bad).joined(separator: "_").trimmingCharacters(in: .whitespaces)
        while cleaned.hasPrefix(".") { cleaned.removeFirst() }
        if cleaned.isEmpty { cleaned = "arquivo" }
        return String(cleaned.prefix(180))
    }

    static func mimeType(for url: URL) -> String {
        UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
    }

    /// Returns a URL in `dir` that does not exist yet: "foto.jpg", "foto (2).jpg"…
    static func uniqueURL(in dir: URL, name: String) -> URL {
        let base = (name as NSString).deletingPathExtension
        let ext = (name as NSString).pathExtension
        var candidate = dir.appendingPathComponent(name)
        var n = 2
        while FileManager.default.fileExists(atPath: candidate.path) {
            let numbered = ext.isEmpty ? "\(base) (\(n))" : "\(base) (\(n)).\(ext)"
            candidate = dir.appendingPathComponent(numbered)
            n += 1
        }
        return candidate
    }

    // MARK: Outgoing

    /// Takes ownership of a file (moves or copies it into the outbox) and registers it.
    func registerOutgoing(from source: URL, preferredName: String? = nil, move: Bool = false) throws -> Descriptor {
        let id = "o:" + UUID().uuidString
        let folder = outboxDir.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let name = FileStore.sanitize(preferredName ?? source.lastPathComponent)
        let dest = folder.appendingPathComponent(name)
        if move { try FileManager.default.moveItem(at: source, to: dest) } else { try FileManager.default.copyItem(at: source, to: dest) }
        lock.lock(); outbox[id] = dest; lock.unlock()
        let size = (try? dest.resourceValues(forKeys: [.fileSizeKey]).fileSize).map(Int64.init) ?? 0
        return Descriptor(id: id, name: name, size: size, mime: FileStore.mimeType(for: dest))
    }

    func registerOutgoing(data: Data, name: String) throws -> Descriptor {
        let tmp = outboxDir.appendingPathComponent(UUID().uuidString)
        try data.write(to: tmp)
        return try registerOutgoing(from: tmp, preferredName: name, move: true)
    }

    /// Resolves any id to a file URL (never outside our directories).
    func url(for id: String) throws -> URL {
        if id.hasPrefix("o:") {
            lock.lock(); defer { lock.unlock() }
            guard let u = outbox[id] else { throw StoreError.notFound }
            return u
        }
        if id.hasPrefix("r:") {
            let name = String(id.dropFirst(2))
            guard !name.isEmpty, name == FileStore.sanitize(name), !name.contains("/"), name != "..", name != "." else { throw StoreError.invalidName }
            let u = receivedDir.appendingPathComponent(name)
            guard FileManager.default.fileExists(atPath: u.path) else { throw StoreError.notFound }
            return u
        }
        throw StoreError.notFound
    }

    func read(id: String, offset: Int64, length: Int) throws -> Data {
        guard length >= 0, length <= FileStore.maxReadChunk, offset >= 0 else { throw StoreError.tooLarge }
        let u = try url(for: id)
        let h = try FileHandle(forReadingFrom: u)
        defer { try? h.close() }
        try h.seek(toOffset: UInt64(offset))
        return try h.read(upToCount: length) ?? Data()
    }

    func release(id: String) {
        guard id.hasPrefix("o:") else { return }
        lock.lock(); let u = outbox.removeValue(forKey: id); lock.unlock()
        if let u { try? FileManager.default.removeItem(at: u.deletingLastPathComponent()) }
    }

    // MARK: Incoming (streaming writes)

    func availableCapacity() -> Int64 {
        let values = try? receivedDir.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
        return values?.volumeAvailableCapacityForImportantUsage ?? Int64.max
    }

    func beginWrite(name: String, size: Int64, mime: String) throws -> String {
        // Keep a 200 MB safety margin for the system.
        let need = size + 200 * 1024 * 1024
        if availableCapacity() < need { throw StoreError.insufficientSpace(size) }
        let id = "w:" + UUID().uuidString
        let temp = incomingDir.appendingPathComponent(UUID().uuidString)
        FileManager.default.createFile(atPath: temp.path, contents: nil)
        let handle = try FileHandle(forWritingTo: temp)
        lock.lock(); writers[id] = Writer(handle: handle, tempURL: temp, name: FileStore.sanitize(name), mime: mime, written: 0); lock.unlock()
        return id
    }

    func write(id: String, offset: Int64, data: Data) throws {
        lock.lock(); defer { lock.unlock() }
        guard var w = writers[id] else { throw StoreError.notFound }
        guard offset == w.written else { throw StoreError.badOffset }
        try w.handle.write(contentsOf: data)
        w.written += Int64(data.count)
        writers[id] = w
    }

    func finishWrite(id: String) throws -> Descriptor {
        lock.lock()
        guard let w = writers.removeValue(forKey: id) else { lock.unlock(); throw StoreError.notFound }
        lock.unlock()
        try w.handle.synchronize()
        try w.handle.close()
        let dest = FileStore.uniqueURL(in: receivedDir, name: w.name)
        try FileManager.default.moveItem(at: w.tempURL, to: dest)
        return Descriptor(id: "r:" + dest.lastPathComponent, name: dest.lastPathComponent, size: w.written, mime: w.mime)
    }

    func abortWrite(id: String) {
        lock.lock(); let w = writers.removeValue(forKey: id); lock.unlock()
        if let w {
            try? w.handle.close()
            try? FileManager.default.removeItem(at: w.tempURL)
        }
    }

    func exists(id: String) -> Bool { (try? url(for: id)) != nil }

    func delete(id: String) throws {
        guard id.hasPrefix("r:") else { throw StoreError.notFound }
        try FileManager.default.removeItem(at: try url(for: id))
    }

    // MARK: Share Extension inbox (App Group)

    func inboxCount() -> Int {
        guard let inbox = appGroupInbox else { return 0 }
        return (try? FileManager.default.contentsOfDirectory(atPath: inbox.path).filter { !$0.hasPrefix(".") }.count) ?? 0
    }

    /// Moves everything the Share Extension saved into the outbox, ready to send.
    func takeInbox() -> [Descriptor] {
        guard let inbox = appGroupInbox,
              let items = try? FileManager.default.contentsOfDirectory(at: inbox, includingPropertiesForKeys: nil) else { return [] }
        return items.filter { !$0.lastPathComponent.hasPrefix(".") }.compactMap { item in
            // Extension stores each item as Inbox/<uuid>/<original name>
            var isDir: ObjCBool = false
            FileManager.default.fileExists(atPath: item.path, isDirectory: &isDir)
            let file = isDir.boolValue ? (try? FileManager.default.contentsOfDirectory(at: item, includingPropertiesForKeys: nil))?.first : item
            guard let file else { return nil }
            defer { try? FileManager.default.removeItem(at: item) }
            return try? registerOutgoing(from: file, move: false)
        }
    }
}
