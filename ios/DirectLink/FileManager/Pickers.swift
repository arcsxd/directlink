import AVFoundation
import PhotosUI
import UIKit
import UniformTypeIdentifiers

/// Native pickers. Every picked file is copied into the app's outbox so it can be
/// read progressively (in slices) while being sent, without loading it into memory.
@MainActor
final class Pickers: NSObject, UIDocumentPickerDelegate, PHPickerViewControllerDelegate {
    private let store: FileStore
    private var documentContinuation: CheckedContinuation<[FileStore.Descriptor], Error>?
    private var mediaContinuation: CheckedContinuation<[FileStore.Descriptor], Error>?

    init(store: FileStore) {
        self.store = store
    }

    // MARK: Files (UIDocumentPickerViewController)

    func pickDocuments(from presenter: UIViewController, multiple: Bool) async throws -> [FileStore.Descriptor] {
        documentContinuation?.resume(returning: [])
        return try await withCheckedThrowingContinuation { cont in
            documentContinuation = cont
            // asCopy: iOS hands us a private copy we can read at our own pace.
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
            picker.allowsMultipleSelection = multiple
            picker.delegate = self
            presenter.present(picker, animated: true)
        }
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        let store = self.store
        let cont = documentContinuation
        documentContinuation = nil
        Task.detached {
            var out: [FileStore.Descriptor] = []
            for url in urls {
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                let registered = (try? store.registerOutgoing(from: url, move: true)) ?? (try? store.registerOutgoing(from: url))
                if var d = registered {
                    d.thumbnail = Thumbnails.make(for: try? store.url(for: d.id))
                    out.append(d)
                }
            }
            cont?.resume(returning: out)
        }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        documentContinuation?.resume(returning: [])
        documentContinuation = nil
    }

    // MARK: Photos & videos (PHPickerViewController — no library permission needed)

    func pickMedia(from presenter: UIViewController, limit: Int) async throws -> [FileStore.Descriptor] {
        mediaContinuation?.resume(returning: [])
        return try await withCheckedThrowingContinuation { cont in
            mediaContinuation = cont
            var config = PHPickerConfiguration(photoLibrary: .shared())
            config.selectionLimit = max(0, limit) // 0 = unlimited
            config.filter = .any(of: [.images, .videos, .livePhotos])
            // .current = send the original (HEIC/HEVC) instead of a transcoded JPEG/H.264.
            config.preferredAssetRepresentationMode = .current
            let picker = PHPickerViewController(configuration: config)
            picker.delegate = self
            presenter.present(picker, animated: true)
        }
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        let cont = mediaContinuation
        mediaContinuation = nil
        let store = self.store
        Task.detached {
            var out: [FileStore.Descriptor] = []
            for result in results {
                if let d = await Pickers.load(result.itemProvider, store: store) { out.append(d) }
            }
            cont?.resume(returning: out)
        }
    }

    /// Loads the best file representation (movie first, then image, then anything).
    nonisolated static func load(_ provider: NSItemProvider, store: FileStore) async -> FileStore.Descriptor? {
        let types = provider.registeredTypeIdentifiers
        let preferred = types.first { UTType($0)?.conforms(to: .movie) == true }
            ?? types.first { UTType($0)?.conforms(to: .image) == true }
            ?? types.first
        guard let typeId = preferred else { return nil }
        return await withCheckedContinuation { cont in
            provider.loadFileRepresentation(forTypeIdentifier: typeId) { url, _ in
                // The URL is deleted when this handler returns: copy it now.
                guard let url else { return cont.resume(returning: nil) }
                var name = url.lastPathComponent
                if let suggested = provider.suggestedName, !suggested.isEmpty {
                    let ext = url.pathExtension
                    name = ext.isEmpty || suggested.hasSuffix(".\(ext)") ? suggested : "\(suggested).\(ext)"
                }
                guard var d = try? store.registerOutgoing(from: url, preferredName: name) else { return cont.resume(returning: nil) }
                d.thumbnail = Thumbnails.make(for: try? store.url(for: d.id))
                cont.resume(returning: d)
            }
        }
    }
}

/// Small JPEG previews (data: URLs) for images and videos.
enum Thumbnails {
    static func make(for url: URL?, maxSide: CGFloat = 240) -> String? {
        guard let url else { return nil }
        let type = UTType(filenameExtension: url.pathExtension)
        var image: UIImage?
        if type?.conforms(to: .image) == true, let source = CGImageSourceCreateWithURL(url as CFURL, nil) {
            let opts: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceThumbnailMaxPixelSize: maxSide,
                kCGImageSourceCreateThumbnailWithTransform: true,
            ]
            if let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, opts as CFDictionary) { image = UIImage(cgImage: cg) }
        } else if type?.conforms(to: .movie) == true {
            let gen = AVAssetImageGenerator(asset: AVURLAsset(url: url))
            gen.appliesPreferredTrackTransform = true
            gen.maximumSize = CGSize(width: maxSide, height: maxSide)
            if let cg = try? gen.copyCGImage(at: .zero, actualTime: nil) { image = UIImage(cgImage: cg) }
        }
        guard let data = image?.jpegData(compressionQuality: 0.7) else { return nil }
        return "data:image/jpeg;base64," + data.base64EncodedString()
    }
}
