import ExpoModulesCore
import Foundation

public class RelayCompressionModule: Module {
  public func definition() -> ModuleDefinition {
    Name("RelayCompression")

    AsyncFunction("compress") { (data: Data, promise: Promise) in
      DispatchQueue.global(qos: .utility).async {
        do {
          promise.resolve(try RelayZstdCodec.compressData(data))
        } catch {
          promise.reject("E_RELAY_ZSTD", error.localizedDescription)
        }
      }
    }

    AsyncFunction("decompress") { (data: Data, maxBytes: Int, promise: Promise) in
      DispatchQueue.global(qos: .utility).async {
        do {
          promise.resolve(try RelayZstdCodec.decompressData(data, maxBytes: UInt(maxBytes)))
        } catch {
          promise.reject("E_RELAY_ZSTD", error.localizedDescription)
        }
      }
    }
  }
}
