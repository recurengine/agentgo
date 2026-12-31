import UIKit

// Runs in the host's share sheet. Never launches AgentGo or transmits data.
final class ShareIntoViewController: UIViewController {
  private var started = false
  private var chinese: Bool {
    Locale.preferredLanguages.first?.hasPrefix("zh") == true ||
      Bundle.main.preferredLocalizations.first?.hasPrefix("zh") == true
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    guard !started else { return }
    started = true
    let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
    let providers = items.flatMap { $0.attachments ?? [] }
    Task {
      var index: Int?
      do {
        guard !providers.isEmpty else { throw IntakeError.unsupported }
        guard providers.count <= IncomingBatch.maxCount else { throw IntakeError.limit }
        let batch = try IncomingBatch()
        do {
          var files = [IncomingBatch.Entry]()
          for (i, provider) in providers.enumerated() {
            index = i
            files.append(try await copy(provider, into: batch))
          }
          index = nil
          try batch.publish(files)
        } catch {
          batch.cancel()
          throw error
        }
        finish(chinese ? "已保存到手机。打开 AgentGo 后可选择电脑并提交任务。" :
          "Saved on this device. Open AgentGo to choose a computer and send the task.")
      } catch {
        let message = failureMessage(error)
        if let index, providers.count > 1 {
          let prefix = chinese ? "第 \(index + 1) 个文件未能导入。此次分享未保存。\n" :
            "File \(index + 1) could not be imported. No files were saved.\n"
          finish(prefix + message)
        } else {
          finish(message)
        }
      }
    }
  }

  private func failureMessage(_ error: Error) -> String {
    if (error as? CocoaError)?.code == .fileWriteOutOfSpace {
      return chinese ? "手机存储空间不足，请清理空间后重试。" :
        "Your device is out of space. Free up storage and try again."
    }
    switch error as? IntakeError {
    case .limit:
      return chinese ? "每次最多分享 \(IncomingBatch.maxCount) 个文件，请分批分享。" :
        "Share up to \(IncomingBatch.maxCount) files at a time."
    case .too_large:
      return chinese ? "文件过大。单个文件不能超过 \(IncomingBatch.maxMiB) MiB。" :
        "File too large. Each file can be up to \(IncomingBatch.maxMiB) MiB."
    case .unsupported:
      return chinese ? "无法识别文件格式。请分享带有扩展名的文档、图片或代码文件。" :
        "Unsupported file type. Share a document, image or code file with a filename extension."
    case .link:
      return chinese ? "请先将网页保存为 HTML 或 PDF 文件，再分享文件。" :
        "Save the web page as an HTML or PDF file first, then share that file."
    case .no_group:
      return chinese ? "AgentGo 无法访问共享目录。请先存到“文件”，再从 AgentGo 选择文件。" :
        "AgentGo can’t access shared storage. Save to Files and select the file in AgentGo."
    case .empty:
      return chinese ? "文件内容为空，请确认文件已下载。" :
        "The file is empty. Make sure it has finished downloading."
    case .read_failed, nil:
      return chinese ? "无法读取或保存文件。请先存到“文件”，再从 AgentGo 选择文件。" :
        "Could not read or save this file. Save it to Files and select it in AgentGo."
    }
  }

  private func copy(_ provider: NSItemProvider, into batch: IncomingBatch) async throws -> IncomingBatch.Entry {
    let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
    let name = provider.suggestedName
    // A web link may also advertise text and HTML previews. Never fetch the URL or
    // mistake a preview for the original file.
    let hasFileURL = provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
    if !hasFileURL && provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
      throw IntakeError.link
    }
    let known = types.first {
      !$0.conforms(to: .audiovisualContent) &&
        IncomingBatch.extensions.contains($0.preferredFilenameExtension ?? "")
    }
    // Some chat apps only supply public.data plus a filename. Still validate
    // the actual filename and size in the same bounded local copy path.
    let generic = types.first { $0 == .data || $0 == .content || $0.isDynamic ||
      ($0.preferredFilenameExtension == "ts" && name?.lowercased().hasSuffix(".ts") == true)
    }
    // Provider URLs can expire when their completion block returns. Copy inside it.
    return try await withCheckedThrowingContinuation { continuation in
      if let type = known ?? (hasFileURL ? nil : generic) {
        provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, error in
          guard let url else {
            continuation.resume(throwing: error ?? IntakeError.read_failed)
            return
          }
          continuation.resume(with: Result { try batch.copy(url, suggestedName: name, type: type) })
        }
      } else if hasFileURL {
        _ = provider.loadObject(ofClass: URL.self) { url, error in
          guard let url else {
            continuation.resume(throwing: error ?? IntakeError.read_failed)
            return
          }
          continuation.resume(with: Result { try batch.copy(url, suggestedName: name) })
        }
      } else {
        continuation.resume(throwing: IntakeError.unsupported)
      }
    }
  }

  private func finish(_ message: String) {
    let alert = UIAlertController(title: "AgentGo", message: message, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: chinese ? "好" : "OK", style: .default) { [weak self] _ in
      self?.extensionContext?.completeRequest(returningItems: nil)
    })
    present(alert, animated: true)
  }
}
