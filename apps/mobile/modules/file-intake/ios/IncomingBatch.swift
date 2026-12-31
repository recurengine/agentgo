import Foundation
import UniformTypeIdentifiers

enum IntakeError: String, Error {
  case unsupported, limit, too_large, read_failed, empty, link, no_group
}

// Shared by the app and the extension. A batch is visible only after every
// temporary provider URL has been copied and the manifest has been committed.
struct IncomingBatch {
  struct Entry: Codable {
    let id: UUID
    let name: String
    let mimeType: String
    let size: Int
  }

  static let extensions = [
    "png", "jpg", "jpeg", "gif", "webp", "heic", "heif",
    "pdf", "docx", "xlsx", "pptx", "csv", "txt", "md",
    "html", "htm", "css", "js", "mjs", "json", "xml", "svg", "ts", "tsx", "jsx",
    "yaml", "yml", "log", "mdx", "markdown", "tsv", "sql", "py", "vue", "svelte"
  ]
  static let maxMiB = 100
  static let maxBytes = maxMiB * 1024 * 1024
  static let maxCount = 4

  private static func inbox() throws -> URL {
    let bundle = Bundle.main
    let group = bundle.object(forInfoDictionaryKey: "AppGroupId") ??
      bundle.object(forInfoDictionaryKey: "ExpoShareIntoAppGroupId")
    let fm = FileManager.default
    let base: URL
    if let id = group as? String, let root = fm.containerURL(forSecurityApplicationGroupIdentifier: id) {
      base = root.appendingPathComponent("Library/Application Support", isDirectory: true)
    } else {
      // A locally signed host can still open and pick documents. The extension
      // must never claim success if the app cannot see its local container.
      guard bundle.bundleURL.pathExtension != "appex" else { throw IntakeError.no_group }
      base = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask,
                        appropriateFor: nil, create: true)
    }
    var inbox = base.appendingPathComponent("AgentGoIntake", isDirectory: true)
    try fm.createDirectory(at: inbox, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try inbox.setResourceValues(values)
    return inbox
  }

  private let folder: URL
  init() throws {
    folder = try Self.inbox().appendingPathComponent(UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
  }

  func copy(_ url: URL, suggestedName: String? = nil, type: UTType? = nil) throws -> Entry {
    guard url.isFileURL, url.host == nil || url.host == "" || url.host == "localhost" else {
      throw IntakeError.link
    }
    let scoped = url.startAccessingSecurityScopedResource()
    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
    let attributes = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey, .isSymbolicLinkKey])
    guard attributes.isRegularFile == true, attributes.isSymbolicLink != true else {
      throw IntakeError.unsupported
    }
    guard (attributes.fileSize ?? 0) <= Self.maxBytes else { throw IntakeError.too_large }
    var name = suggestedName.flatMap { $0.isEmpty ? nil : ($0 as NSString).lastPathComponent }
      ?? url.lastPathComponent
    var ext = (name as NSString).pathExtension.lowercased()
    if ext.isEmpty {
      let suffix = url.pathExtension.lowercased()
      ext = Self.extensions.contains(suffix) ? suffix : (type?.preferredFilenameExtension ?? "")
      name += "." + ext
    }
    guard Self.extensions.contains(ext) else { throw IntakeError.unsupported }

    let id = UUID()
    let target = folder.appendingPathComponent(id.uuidString)
    try Data().write(to: target, options: [.completeFileProtection])
    let source = try FileHandle(forReadingFrom: url)
    defer { try? source.close() }
    let destination = try FileHandle(forWritingTo: target)
    defer { try? destination.close() }
    var size = 0
    // Drain Objective-C temporaries on each iteration. The extension has a small memory budget.
    while let chunk = try autoreleasepool(invoking: { try source.read(upToCount: 64 * 1024) }),
          !chunk.isEmpty {
      size += chunk.count
      guard size <= Self.maxBytes else { throw IntakeError.too_large }
      try destination.write(contentsOf: chunk)
    }
    guard size > 0 else { throw IntakeError.empty }
    return Entry(id: id, name: name,
      mimeType: UTType(filenameExtension: ext)?.preferredMIMEType ?? "", size: size)
  }

  func cancel() {
    try? FileManager.default.removeItem(at: folder)
  }

  func publish(_ files: [Entry]) throws {
    try JSONEncoder().encode(files).write(to: folder.appendingPathComponent("batch.json"),
                                         options: [.atomic, .completeFileProtection])
    try FileManager.default.moveItem(at: folder, to: folder.appendingPathExtension("ready"))
  }

  static func take() throws -> [[String: Any]] {
    let root = try inbox()
    let batches = try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: [.creationDateKey])
      .filter { $0.pathExtension == "ready" }
      .sorted { lhs, rhs in
        let a = try? lhs.resourceValues(forKeys: [.creationDateKey]).creationDate
        let b = try? rhs.resourceValues(forKeys: [.creationDateKey]).creationDate
        return (a ?? .distantPast) < (b ?? .distantPast)
      }
    guard let batch = batches.first else { return [] }
    let manifest = try Data(contentsOf: batch.appendingPathComponent("batch.json"))
    let files = try JSONDecoder().decode([Entry].self, from: manifest)
    return try deliver(files, from: batch)
  }

  func selected(_ files: [Entry]) throws -> [[String: Any]] {
    try Self.deliver(files, from: folder)
  }

  private static func deliver(_ files: [Entry], from source: URL) throws -> [[String: Any]] {
    let fm = FileManager.default
    var destination = try fm.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
      .appendingPathComponent("AgentGoIntake", isDirectory: true)
    try fm.createDirectory(at: destination, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try destination.setResourceValues(values)
    var copies = [URL]()
    do {
      let result: [[String: Any]] = try files.map { entry in
        let local = destination.appendingPathComponent(UUID().uuidString)
        try fm.copyItem(at: source.appendingPathComponent(entry.id.uuidString), to: local)
        copies.append(local)
        return ["uri": local.absoluteString, "name": entry.name,
                "mimeType": entry.mimeType, "size": entry.size]
      }
      try fm.removeItem(at: source)
      return result
    } catch {
      for copy in copies { try? fm.removeItem(at: copy) }
      throw error
    }
  }
}
