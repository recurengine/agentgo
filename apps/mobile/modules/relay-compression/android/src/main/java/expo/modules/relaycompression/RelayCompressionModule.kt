package expo.modules.relaycompression

import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.Executors

class RelayCompressionModule : Module() {
  private val executor = Executors.newFixedThreadPool(2) { runnable ->
    Thread(runnable, "agentgo-relay-zstd").apply { isDaemon = true }
  }

  override fun definition() = ModuleDefinition {
    Name("RelayCompression")

    AsyncFunction("compress") { data: ByteArray, promise: Promise ->
      executor.execute {
        try {
          promise.resolve(NativeZstd.compress(data))
        } catch (error: Exception) {
          promise.reject("E_RELAY_ZSTD", error.message ?: "zstd compression failed", error)
        }
      }
    }

    AsyncFunction("decompress") { data: ByteArray, maxBytes: Int, promise: Promise ->
      executor.execute {
        try {
          promise.resolve(NativeZstd.decompress(data, maxBytes))
        } catch (error: Exception) {
          promise.reject("E_RELAY_ZSTD", error.message ?: "zstd decompression failed", error)
        }
      }
    }

    OnDestroy {
      executor.shutdownNow()
    }
  }
}
