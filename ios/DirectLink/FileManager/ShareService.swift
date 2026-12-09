import Photos
import QuickLook
import UIKit
import UniformTypeIdentifiers

/// Share sheet, Quick Look preview, "Save to Files" export and "Save to Photos".
@MainActor
final class ShareService: NSObject, UIDocumentPickerDelegate {
    private var previewSource: PreviewSource?
    private var exportContinuation: CheckedContinuation<Bool, Never>?

    func share(items: [Any], from presenter: UIViewController) async -> Bool {
        await withCheckedContinuation { cont in
            let vc = UIActivityViewController(activityItems: items, applicationActivities: nil)
            vc.completionWithItemsHandler = { _, completed, _, _ in cont.resume(returning: completed) }
            if let pop = vc.popoverPresentationController {
                pop.sourceView = presenter.view
                pop.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.maxY - 80, width: 1, height: 1)
            }
            presenter.present(vc, animated: true)
        }
    }

    func preview(url: URL, from presenter: UIViewController) {
        let source = PreviewSource(url: url)
        previewSource = source // QLPreviewController holds its data source weakly
        let ql = QLPreviewController()
        ql.dataSource = source
        presenter.present(ql, animated: true)
    }

    /// "Salvar em Arquivos" — lets the user pick any folder / provider (iCloud Drive, etc.).
    func export(url: URL, from presenter: UIViewController) async -> Bool {
        await withCheckedContinuation { cont in
            exportContinuation = cont
            let picker = UIDocumentPickerViewController(forExporting: [url], asCopy: true)
            picker.delegate = self
            presenter.present(picker, animated: true)
        }
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        exportContinuation?.resume(returning: true)
        exportContinuation = nil
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        exportContinuation?.resume(returning: false)
        exportContinuation = nil
    }

    enum PhotosError: LocalizedError {
        case denied, unsupported
        var errorDescription: String? {
            switch self {
            case .denied: return "Sem permissão para adicionar à Fototeca. Ative em Ajustes › DirectLink › Fotos."
            case .unsupported: return "Este arquivo não é uma foto ou vídeo."
            }
        }
    }

    func saveToPhotos(url: URL) async throws {
        let type = UTType(filenameExtension: url.pathExtension)
        let isVideo = type?.conforms(to: .movie) == true
        guard isVideo || type?.conforms(to: .image) == true else { throw PhotosError.unsupported }
        let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard status == .authorized || status == .limited else { throw PhotosError.denied }
        try await PHPhotoLibrary.shared().performChanges {
            let req = PHAssetCreationRequest.forAsset()
            let opts = PHAssetResourceCreationOptions()
            opts.originalFilename = url.lastPathComponent
            req.addResource(with: isVideo ? .video : .photo, fileURL: url, options: opts)
        }
    }
}

/// Data source for a single-file Quick Look preview.
final class PreviewSource: NSObject, QLPreviewControllerDataSource {
    let url: URL
    init(url: URL) { self.url = url }
    func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { url as NSURL }
}
