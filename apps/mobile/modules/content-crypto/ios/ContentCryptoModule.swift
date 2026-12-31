import CryptoKit
import ExpoModulesCore

public class ContentCryptoModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ContentCrypto")

    Function("decryptFrame") { (key: Data, nonce: Data, aad: Data, sealed: Data) -> Data in
      guard key.count == 32, nonce.count == 12, sealed.count >= 16 else {
        throw Exception(name: "E_CONTENT_CRYPTO", description: "invalid content frame")
      }

      let box = try AES.GCM.SealedBox(
        nonce: try AES.GCM.Nonce(data: nonce),
        ciphertext: Data(sealed.dropLast(16)),
        tag: Data(sealed.suffix(16))
      )
      return try AES.GCM.open(
        box,
        using: SymmetricKey(data: key),
        authenticating: aad
      )
    }
  }
}
