import ExpoModulesCore
import UIKit
import UniformTypeIdentifiers

private enum FileOpens {
  static let notify = Notification.Name("AgentGoFileOpen")
  static let queue = DispatchQueue(label: "agentgo.file-intake", qos: .userInitiated)
  static var errors = [IntakeError]() // Access only on queue.

  static func stage(_ urls: [URL], picked: Promise? = nil) {
    queue.async {
      do {
        guard urls.count <= IncomingBatch.maxCount else { throw IntakeError.limit }
        let batch = try IncomingBatch()
        do {
          let files = try urls.map { try batch.copy($0) }
          if let picked {
            picked.resolve(try batch.selected(files))
            return
          }
          try batch.publish(files)
        } catch {
          batch.cancel()
          throw error
        }
      } catch {
        let failure = error as? IntakeError ?? .read_failed
        if let picked {
          picked.reject(failure.rawValue, failure.rawValue)
          return
        }
        errors.append(failure)
      }
      NotificationCenter.default.post(name: notify, object: nil)
    }
  }
}

// ExpoAppSceneDelegate forwards both cold and warm file opens to subscribers.
public final class FileOpenSubscriber: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, open url: URL,
                          options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
    guard url.isFileURL else { return false }
    FileOpens.stage([url])
    return true
  }
}

private final class Picker: NSObject, UIDocumentPickerDelegate {
  var pending: Promise?

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    guard let pending else { return }
    self.pending = nil
    FileOpens.stage(urls, picked: pending)
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    pending?.resolve([String]())
    pending = nil
  }
}

public final class FileIntakeModule: Module {
  private let picker = Picker()
  private var observer: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("FileIntake")
    Events("onIncomingFiles")

    OnStartObserving { [weak self] in
      self?.observer = NotificationCenter.default.addObserver(forName: FileOpens.notify, object: nil,
                                                       queue: .main) { [weak self] _ in
        self?.sendEvent("onIncomingFiles")
      }
    }
    OnStopObserving {
      if let observer { NotificationCenter.default.removeObserver(observer) }
      observer = nil
    }
    AsyncFunction("takeIncomingFiles") { (promise: Promise) in
      FileOpens.queue.async {
        if !FileOpens.errors.isEmpty {
          let code = FileOpens.errors.removeFirst().rawValue
          promise.reject(code, code)
          return
        }
        do {
          promise.resolve(try IncomingBatch.take())
        } catch {
          promise.reject("read_failed", "Cannot import shared files")
        }
      }
    }
    AsyncFunction("pickFiles") { (promise: Promise) in
      guard picker.pending == nil, let controller = appContext?.utilities?.currentViewController() else {
        promise.reject("read_failed", "Picker unavailable")
        return
      }
      let types = IncomingBatch.extensions.compactMap { UTType(filenameExtension: $0) }
      let browser = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: false)
      browser.allowsMultipleSelection = true
      browser.delegate = picker
      picker.pending = promise
      let present = { [self] in
        guard let current = self.appContext?.utilities?.currentViewController(),
              current.viewIfLoaded?.window != nil, current.presentedViewController == nil else {
          self.picker.pending = nil
          promise.reject("read_failed", "Picker unavailable")
          return
        }
        current.present(browser, animated: true)
      }
      // An attachment sheet may be dismissing when the request arrives.
      let transition = controller.presentedViewController?.transitionCoordinator ?? controller.transitionCoordinator
      if transition?.animate(alongsideTransition: nil, completion: { _ in present() }) != true {
        present()
      }
    }.runOnQueue(.main)
  }
}
