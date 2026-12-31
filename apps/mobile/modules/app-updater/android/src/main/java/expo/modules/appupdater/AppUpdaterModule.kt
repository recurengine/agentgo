package expo.modules.appupdater

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

class AppUpdaterModule : Module() {
  private fun context(): Context =
    appContext.reactContext ?: throw IllegalStateException("React context is unavailable")

  private fun updatesDirectory(context: Context): File {
    val directory = File(context.cacheDir, "updates")
    if (!directory.exists() && !directory.mkdirs()) {
      throw IllegalStateException("Could not create update directory")
    }
    return directory
  }

  override fun definition() = ModuleDefinition {
    Name("AppUpdater")
    Events("onDownloadProgress")

    AsyncFunction("downloadApk") { url: String, expectedSha256: String, expectedSize: Double, promise: Promise ->
      downloadApk(url, expectedSha256, expectedSize, promise)
    }

    AsyncFunction("installApk") { path: String, promise: Promise ->
      try {
        val context = context()
        val directory = updatesDirectory(context)
        val file = File(path).canonicalFile
        val updatesRoot = directory.canonicalPath + File.separator
        if (!file.path.startsWith(updatesRoot) || !file.isFile) {
          throw IllegalArgumentException("Update package is not in the update cache")
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
          !context.packageManager.canRequestPackageInstalls()
        ) {
          val settings = Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:${context.packageName}"),
          ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          context.startActivity(settings)
          promise.resolve(false)
          return@AsyncFunction
        }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.agentgo.updater", file)
        val intent = Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(uri, "application/vnd.android.package-archive")
          clipData = ClipData.newRawUri("apk", uri)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
        promise.resolve(true)
      } catch (error: Exception) {
        promise.reject("E_UPDATE_INSTALL", error.message ?: "Could not start the package installer", error)
      }
    }
  }

  private fun downloadApk(url: String, expectedSha256: String, expectedSize: Double, promise: Promise) {
    var connection: HttpURLConnection? = null
    var partial: File? = null
    try {
      if (!url.startsWith("https://")) throw IllegalArgumentException("Update URL must use HTTPS")
      if (!Regex("^[0-9a-f]{64}$").matches(expectedSha256)) {
        throw IllegalArgumentException("Update checksum is invalid")
      }
      val totalBytes = expectedSize.toLong()
      if (totalBytes <= 0 || totalBytes > Int.MAX_VALUE.toLong() * 4) {
        throw IllegalArgumentException("Update size is invalid")
      }
      val context = context()
      val directory = updatesDirectory(context)
      val destination = File(directory, "agentgo-update.apk")
      partial = File(directory, "agentgo-update.apk.part")
      partial.delete()
      destination.delete()

      connection = (URL(url).openConnection() as HttpURLConnection).apply {
        connectTimeout = 15_000
        readTimeout = 30_000
        instanceFollowRedirects = true
        requestMethod = "GET"
        connect()
      }
      if (!connection.url.protocol.equals("https", ignoreCase = true)) {
        throw IllegalStateException("Update download was redirected away from HTTPS")
      }
      val status = connection.responseCode
      if (status < 200 || status >= 300) {
        throw IllegalStateException("Update download failed with HTTP $status")
      }
      val digest = MessageDigest.getInstance("SHA-256")
      var downloaded = 0L
      var lastProgress = -1
      FileOutputStream(partial).use { output ->
        connection.inputStream.use { input ->
          val buffer = ByteArray(64 * 1024)
          while (true) {
            val read = input.read(buffer)
            if (read < 0) break
            output.write(buffer, 0, read)
            digest.update(buffer, 0, read)
            downloaded += read
            if (downloaded > totalBytes) {
              throw IllegalStateException("Update package is larger than expected")
            }
            val percent = ((downloaded * 100) / totalBytes).toInt()
            if (percent != lastProgress) {
              lastProgress = percent
              sendEvent("onDownloadProgress", mapOf("progress" to downloaded.toDouble() / totalBytes.toDouble()))
            }
          }
        }
      }
      if (downloaded != totalBytes) {
        throw IllegalStateException("Update package size does not match")
      }
      val actual = digest.digest().joinToString("") { "%02x".format(it) }
      if (actual != expectedSha256) {
        throw IllegalStateException("Update package checksum does not match")
      }
      if (!partial.renameTo(destination)) {
        throw IllegalStateException("Could not store the update package")
      }
      partial = null
      promise.resolve(destination.absolutePath)
    } catch (error: Exception) {
      partial?.delete()
      promise.reject("E_UPDATE_DOWNLOAD", error.message ?: "Update download failed", error)
    } finally {
      connection?.disconnect()
    }
  }
}
