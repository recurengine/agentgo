#include <jni.h>
#include <cstdint>
#include <vector>
#include "zstd.h"

namespace {

void throwJava(JNIEnv *env, const char *className, const char *message) {
  jclass cls = env->FindClass(className);
  if (cls != nullptr) {
    env->ThrowNew(cls, message);
    env->DeleteLocalRef(cls);
  }
}

std::vector<uint8_t> readBytes(JNIEnv *env, jbyteArray array) {
  const jsize length = env->GetArrayLength(array);
  std::vector<uint8_t> bytes(static_cast<size_t>(length));
  if (length > 0) {
    env->GetByteArrayRegion(array, 0, length, reinterpret_cast<jbyte *>(bytes.data()));
  }
  return bytes;
}

jbyteArray writeBytes(JNIEnv *env, const std::vector<uint8_t> &bytes) {
  jbyteArray result = env->NewByteArray(static_cast<jsize>(bytes.size()));
  if (result == nullptr) return nullptr;
  if (!bytes.empty()) {
    env->SetByteArrayRegion(
        result,
        0,
        static_cast<jsize>(bytes.size()),
        reinterpret_cast<const jbyte *>(bytes.data()));
  }
  return result;
}

}  // namespace

extern "C" JNIEXPORT jbyteArray JNICALL
Java_expo_modules_relaycompression_NativeZstd_compress(
    JNIEnv *env, jclass, jbyteArray input) {
  const std::vector<uint8_t> source = readBytes(env, input);
  std::vector<uint8_t> output(ZSTD_compressBound(source.size()));
  const size_t written = ZSTD_compress(
      output.data(), output.size(), source.data(), source.size(), 3);
  if (ZSTD_isError(written)) {
    throwJava(env, "java/lang/IllegalStateException", ZSTD_getErrorName(written));
    return nullptr;
  }
  output.resize(written);
  return writeBytes(env, output);
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_expo_modules_relaycompression_NativeZstd_decompress(
    JNIEnv *env, jclass, jbyteArray input, jint maxBytes) {
  if (maxBytes < 0) {
    throwJava(env, "java/lang/IllegalArgumentException", "invalid decompression limit");
    return nullptr;
  }
  const std::vector<uint8_t> source = readBytes(env, input);
  if (source.empty()) {
    throwJava(env, "java/lang/IllegalArgumentException", "empty zstd frame");
    return nullptr;
  }

  const unsigned long long declared =
      ZSTD_getFrameContentSize(source.data(), source.size());
  if (declared == ZSTD_CONTENTSIZE_ERROR) {
    throwJava(env, "java/lang/IllegalArgumentException", "invalid zstd frame header");
    return nullptr;
  }
  if (declared != ZSTD_CONTENTSIZE_UNKNOWN &&
      declared > static_cast<unsigned long long>(maxBytes)) {
    throwJava(env, "java/lang/IllegalArgumentException", "zstd payload exceeds size limit");
    return nullptr;
  }

  ZSTD_DCtx *decoder = ZSTD_createDCtx();
  if (decoder == nullptr) {
    throwJava(env, "java/lang/IllegalStateException", "zstd decoder unavailable");
    return nullptr;
  }
  const size_t init = ZSTD_DCtx_reset(decoder, ZSTD_reset_session_only);
  if (ZSTD_isError(init)) {
    ZSTD_freeDCtx(decoder);
    throwJava(env, "java/lang/IllegalStateException", "zstd decoder init failed");
    return nullptr;
  }

  std::vector<uint8_t> output;
  std::vector<uint8_t> chunk(64 * 1024);
  ZSTD_inBuffer inputBuffer = {source.data(), source.size(), 0};
  size_t remaining = 1;
  while (true) {
    ZSTD_outBuffer outputBuffer = {chunk.data(), chunk.size(), 0};
    remaining = ZSTD_decompressStream(decoder, &outputBuffer, &inputBuffer);
    if (ZSTD_isError(remaining)) {
      ZSTD_freeDCtx(decoder);
      throwJava(env, "java/lang/IllegalArgumentException", ZSTD_getErrorName(remaining));
      return nullptr;
    }
    if (outputBuffer.pos > 0) {
      if (output.size() + outputBuffer.pos > static_cast<size_t>(maxBytes)) {
        ZSTD_freeDCtx(decoder);
        throwJava(
            env,
            "java/lang/IllegalArgumentException",
            "zstd payload exceeds size limit");
        return nullptr;
      }
      output.insert(
          output.end(),
          chunk.begin(),
          chunk.begin() + static_cast<ptrdiff_t>(outputBuffer.pos));
    }
    if (remaining == 0) {
      if (inputBuffer.pos == inputBuffer.size) break;
      continue;
    }
    if (inputBuffer.pos == inputBuffer.size && outputBuffer.pos == 0) {
      ZSTD_freeDCtx(decoder);
      throwJava(env, "java/lang/IllegalArgumentException", "truncated zstd frame");
      return nullptr;
    }
  }
  ZSTD_freeDCtx(decoder);
  return writeBytes(env, output);
}
