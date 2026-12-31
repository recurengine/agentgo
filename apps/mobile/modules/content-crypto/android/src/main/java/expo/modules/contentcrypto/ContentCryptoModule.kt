package expo.modules.contentcrypto

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

class ContentCryptoModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ContentCrypto")

    Function("decryptFrame") {
      key: ByteArray, nonce: ByteArray, aad: ByteArray, sealed: ByteArray ->
      require(key.size == 32) { "invalid content key" }
      require(nonce.size == 12) { "invalid content nonce" }
      require(sealed.size >= 16) { "invalid content ciphertext" }
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(
        Cipher.DECRYPT_MODE,
        SecretKeySpec(key, "AES"),
        GCMParameterSpec(128, nonce),
      )
      cipher.updateAAD(aad)
      cipher.doFinal(sealed)
    }
  }
}
