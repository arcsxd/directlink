import UIKit
import UniformTypeIdentifiers

/// "Compartilhar › DirectLink" from any app (Photos, Files, Safari…).
/// Items are copied into the App Group "Inbox" folder; the next time DirectLink
/// is opened they appear in the send composer. (A share extension cannot open
/// its host app with public APIs, so the user opens DirectLink themselves.)
final class ShareViewController: UIViewController {
    private let status = UILabel()
    private let spinner = UIActivityIndicatorView(style: .large)
    private let button = UIButton(type: .system)

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        status.text = "Preparando arquivos…"
        status.font = .preferredFont(forTextStyle: .headline)
        status.numberOfLines = 0
        status.textAlignment = .center
        button.setTitle("OK", for: .normal)
        button.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        button.isHidden = true
        button.addTarget(self, action: #selector(done), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [spinner, status, button])
        stack.axis = .vertical
        stack.spacing = 20
        stack.alignment = .center
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            stack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 32),
            stack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -32),
        ])
        spinner.startAnimating()
        Task { await collect() }
    }

    private var inbox: URL? {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "DLAppGroup") as? String,
              let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else { return nil }
        let dir = container.appendingPathComponent("Inbox", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func collect() async {
        guard let inbox else {
            return finish("App Group não configurado. Veja docs/IOS.md.")
        }
        let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
        var saved = 0
        for provider in providers {
            if await save(provider, into: inbox) { saved += 1 }
        }
        finish(saved > 0 ? "\(saved) \(saved == 1 ? "item pronto" : "itens prontos"). Abra o DirectLink para enviar." : "Nenhum item compatível.")
    }

    private func save(_ provider: NSItemProvider, into inbox: URL) async -> Bool {
        let folder = inbox.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        // Plain text / web URL → .txt file
        if !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier),
           provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) || provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
            let typeId = provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) ? UTType.url.identifier : UTType.plainText.identifier
            if let item = try? await provider.loadItem(forTypeIdentifier: typeId) {
                let text = (item as? URL)?.absoluteString ?? (item as? String) ?? ""
                if !text.isEmpty, (try? Data(text.utf8).write(to: folder.appendingPathComponent("texto.txt"))) != nil { return true }
            }
        }
        let typeId = provider.registeredTypeIdentifiers.first { UTType($0)?.conforms(to: .movie) == true }
            ?? provider.registeredTypeIdentifiers.first { UTType($0)?.conforms(to: .image) == true }
            ?? provider.registeredTypeIdentifiers.first { UTType($0)?.conforms(to: .data) == true }
            ?? UTType.item.identifier
        return await withCheckedContinuation { cont in
            provider.loadFileRepresentation(forTypeIdentifier: typeId) { url, _ in
                guard let url else { return cont.resume(returning: false) }
                let name = provider.suggestedName.map { n in url.pathExtension.isEmpty || n.hasSuffix("." + url.pathExtension) ? n : "\(n).\(url.pathExtension)" } ?? url.lastPathComponent
                let dest = folder.appendingPathComponent(name.replacingOccurrences(of: "/", with: "_"))
                cont.resume(returning: (try? FileManager.default.copyItem(at: url, to: dest)) != nil)
            }
        }
    }

    @MainActor private func finish(_ message: String) {
        spinner.stopAnimating()
        spinner.isHidden = true
        status.text = message
        button.isHidden = false
    }

    @objc private func done() {
        extensionContext?.completeRequest(returningItems: nil)
    }
}
