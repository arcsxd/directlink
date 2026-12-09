import XCTest
@testable import DirectLink

final class BridgeRequestTests: XCTestCase {
    func testAcceptsWhitelistedMethod() throws {
        let r = try BridgeRequest(body: ["v": 1, "method": "file.read", "params": ["id": "o:ABC", "offset": 0, "length": 1024]])
        XCTAssertEqual(r.method, "file.read")
        XCTAssertEqual(try r.fileId(), "o:ABC")
        XCTAssertEqual(try r.int("length"), 1024)
    }

    func testRejectsUnknownMethodAndVersion() {
        XCTAssertThrowsError(try BridgeRequest(body: ["v": 1, "method": "eval", "params": [:]]))
        XCTAssertThrowsError(try BridgeRequest(body: ["v": 2, "method": "app.info"]))
        XCTAssertThrowsError(try BridgeRequest(body: "app.info"))
    }

    func testRejectsPathsAndBadNumbers() throws {
        let r = try BridgeRequest(body: ["v": 1, "method": "file.read", "params": ["id": "r:../../etc/passwd", "offset": -1, "length": true]])
        XCTAssertThrowsError(try r.fileId())
        XCTAssertThrowsError(try r.int("offset"))
        XCTAssertThrowsError(try r.int("length")) // booleans are not numbers
    }
}

final class FileStoreTests: XCTestCase {
    var tmp: URL!
    var store: FileStore!

    override func setUpWithError() throws {
        tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
        store = FileStore(baseTemp: tmp.appendingPathComponent("t"), documents: tmp.appendingPathComponent("d"), appGroup: nil)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: tmp)
    }

    func testStreamingWriteThenReadBack() throws {
        let id = try store.beginWrite(name: "foto.heic", size: 6, mime: "image/heic")
        try store.write(id: id, offset: 0, data: Data([1, 2, 3]))
        XCTAssertThrowsError(try store.write(id: id, offset: 10, data: Data([9]))) // out-of-order offsets refused
        try store.write(id: id, offset: 3, data: Data([4, 5, 6]))
        let d = try store.finishWrite(id: id)
        XCTAssertEqual(d.id, "r:foto.heic")
        XCTAssertEqual(d.size, 6)
        XCTAssertEqual(try store.read(id: d.id, offset: 2, length: 3), Data([3, 4, 5]))
        // Same name again → unique name
        let id2 = try store.beginWrite(name: "foto.heic", size: 1, mime: "image/heic")
        try store.write(id: id2, offset: 0, data: Data([7]))
        XCTAssertEqual(try store.finishWrite(id: id2).id, "r:foto (2).heic")
    }

    func testSanitizesNamesAndRejectsTraversal() {
        XCTAssertEqual(FileStore.sanitize("../../a/b.txt"), "_.._a_b.txt")
        XCTAssertEqual(FileStore.sanitize(""), "arquivo")
        XCTAssertThrowsError(try store.url(for: "r:.."))
        XCTAssertThrowsError(try store.url(for: "x:whatever"))
    }

    func testOutgoingRegistrationAndRelease() throws {
        let d = try store.registerOutgoing(data: Data(repeating: 42, count: 1000), name: "dados.bin")
        XCTAssertEqual(d.size, 1000)
        XCTAssertEqual(try store.read(id: d.id, offset: 990, length: 100).count, 10)
        store.release(id: d.id)
        XCTAssertThrowsError(try store.url(for: d.id))
    }
}
