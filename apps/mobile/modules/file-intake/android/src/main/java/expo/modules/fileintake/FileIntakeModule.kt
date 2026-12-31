package expo.modules.fileintake

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import androidx.core.content.IntentCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors

private const val PICK_FILES = 42073
private const val MAX_BYTES = 100 * 1024 * 1024
private const val MAX_FILES = 4
private class IntakeError(val code: String) : Exception(code)

class FileIntakeModule : Module() {
  private val pending = ArrayDeque<Intent>()
  private val io = Executors.newSingleThreadExecutor()
  private var picker: Promise? = null

  override fun definition() = ModuleDefinition {
    Name("FileIntake")
    Events("onIncomingFiles")

    OnNewIntent { intent ->
      if (isIncoming(intent)) {
        pending.addLast(intent)
        sendEvent("onIncomingFiles")
      }
    }

    AsyncFunction("takeIncomingFiles") { promise: Promise ->
      val activity = appContext.currentActivity
      val initial = activity?.intent
      if (activity != null && initial != null && isIncoming(initial)) {
        // A JS reload, activity recreation or returning from Recents must not
        // import a launch intent a second time.
        activity.intent = Intent(Intent.ACTION_MAIN)
        if (initial.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0 &&
          !pending.contains(initial)) {
          pending.addFirst(initial)
        }
      }
      val intent = pending.removeFirstOrNull()
      if (intent == null) promise.resolve(emptyList<String>())
      else readFiles(intent, promise)
    }.runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)

    AsyncFunction("pickFiles") { promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null || picker != null) {
        promise.reject("read_failed", "Picker unavailable", null)
        return@AsyncFunction
      }
      val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = "*/*"
        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        putExtra(Intent.EXTRA_MIME_TYPES, arrayOf(
          "image/jpeg", "image/png", "image/gif", "image/webp", "image/heic", "image/heif",
          "application/pdf", "application/octet-stream", "text/*", "application/csv",
          "application/javascript", "application/x-javascript", "application/json",
          "application/xml", "application/xhtml+xml", "image/svg+xml",
          "application/typescript", "video/mp2t", "application/yaml", "application/x-yaml", "application/sql",
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        ))
      }
      try {
        picker = promise
        activity.startActivityForResult(intent, PICK_FILES)
      } catch (e: Exception) {
        picker = null
        promise.reject("read_failed", "Picker unavailable", e)
      }
    }.runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)

    OnActivityResult { _, result ->
      if (result.requestCode == PICK_FILES) {
        val promise = picker ?: return@OnActivityResult
        picker = null
        val data = result.data
        if (result.resultCode != Activity.RESULT_OK || data == null) {
          promise.resolve(emptyList<String>())
        } else {
          readFiles(data, promise)
        }
      }
    }
    OnDestroy { io.shutdown() }
  }

  private fun isIncoming(intent: Intent): Boolean = when (intent.action) {
    Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE -> true
    Intent.ACTION_VIEW -> intent.data?.scheme == "content"
    else -> false
  }

  private fun uris(intent: Intent): List<Uri> {
    val streams = when (intent.action) {
      Intent.ACTION_SEND_MULTIPLE ->
        IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
      Intent.ACTION_SEND ->
        listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
      else -> null
    }
    if (!streams.isNullOrEmpty()) return streams
    val clip = intent.clipData ?: return listOfNotNull(intent.data)
    if (clip.itemCount > MAX_FILES) throw IntakeError("limit")
    return List(clip.itemCount) { clip.getItemAt(it).uri ?: throw IntakeError("unsupported") }
  }

  private fun readFiles(intent: Intent, promise: Promise) {
    val context = appContext.reactContext?.applicationContext
    io.execute {
      val copies = mutableListOf<File>()
      try {
        if (context == null) throw IntakeError("read_failed")
        val sources = uris(intent)
        if (sources.isEmpty()) throw IntakeError("unsupported")
        if (sources.size > MAX_FILES) throw IntakeError("limit")
        val folder = File(context.filesDir, "AgentGoIntake")
        folder.mkdirs()
        promise.resolve(sources.map { uri ->
          val target = File(folder, UUID.randomUUID().toString())
          copies.add(target)
          copyFile(context, uri, target)
        })
      } catch (e: Exception) {
        copies.forEach { it.delete() }
        val code = (e as? IntakeError)?.code ?: "read_failed"
        promise.reject(code, code, null)
      }
    }
  }

  private fun copyFile(context: Context, uri: Uri, target: File): Map<String, Any> {
    val authority = uri.authority
    if (uri.scheme != "content" || authority.isNullOrBlank() ||
      context.packageManager.resolveContentProvider(authority, 0)?.packageName == context.packageName) {
      throw IntakeError("unsupported")
    }
    val resolver = context.contentResolver
    val columns = arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
    val displayName = resolver.query(uri, columns, null, null, null)?.use { cursor ->
      if (!cursor.moveToFirst()) return@use null
      val index = cursor.getColumnIndex(OpenableColumns.SIZE)
      if (index >= 0 && cursor.getLong(index) > MAX_BYTES) throw IntakeError("too_large")
      val name = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
      if (name >= 0) cursor.getString(name) else null
    }
    val name = displayName ?: uri.lastPathSegment ?: throw IntakeError("unsupported")
    val source = resolver.openInputStream(uri) ?: throw IntakeError("read_failed")
    var size = 0
    source.use { stream ->
      target.outputStream().use { output ->
        val buffer = ByteArray(64 * 1024)
        while (true) {
          val count = stream.read(buffer)
          if (count <= 0) break
          size += count
          if (size > MAX_BYTES) throw IntakeError("too_large")
          output.write(buffer, 0, count)
        }
      }
    }
    if (size == 0) throw IntakeError("read_failed")
    return mapOf("uri" to Uri.fromFile(target).toString(), "name" to name,
      "mimeType" to (resolver.getType(uri) ?: ""), "size" to size)
  }
}
