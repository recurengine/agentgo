#import "RelayZstdCodec.h"
#import "../native/zstd.h"

static NSString *const RelayZstdErrorDomain = @"agentgo.relay.zstd";

static NSError *RelayZstdError(NSInteger code, NSString *message) {
  return [NSError errorWithDomain:RelayZstdErrorDomain
                             code:code
                         userInfo:@{NSLocalizedDescriptionKey: message}];
}

@implementation RelayZstdCodec

+ (nullable NSData *)compressData:(NSData *)data error:(NSError **)error {
  size_t capacity = ZSTD_compressBound(data.length);
  NSMutableData *output = [NSMutableData dataWithLength:capacity];
  size_t written = ZSTD_compress(output.mutableBytes, capacity, data.bytes, data.length, 3);
  if (ZSTD_isError(written)) {
    if (error != NULL) {
      *error = RelayZstdError(1, [NSString stringWithUTF8String:ZSTD_getErrorName(written)]);
    }
    return nil;
  }
  output.length = written;
  return output;
}

+ (nullable NSData *)decompressData:(NSData *)data
                           maxBytes:(NSUInteger)maxBytes
                              error:(NSError **)error {
  if (data.length == 0) {
    if (error != NULL) *error = RelayZstdError(2, @"empty zstd frame");
    return nil;
  }

  unsigned long long declared = ZSTD_getFrameContentSize(data.bytes, data.length);
  if (declared == ZSTD_CONTENTSIZE_ERROR) {
    if (error != NULL) *error = RelayZstdError(3, @"invalid zstd frame header");
    return nil;
  }
  if (declared != ZSTD_CONTENTSIZE_UNKNOWN && declared > maxBytes) {
    if (error != NULL) *error = RelayZstdError(4, @"zstd payload exceeds size limit");
    return nil;
  }

  ZSTD_DStream *stream = ZSTD_createDStream();
  if (stream == NULL) {
    if (error != NULL) *error = RelayZstdError(5, @"zstd decoder unavailable");
    return nil;
  }
  size_t init = ZSTD_initDStream(stream);
  if (ZSTD_isError(init)) {
    ZSTD_freeDStream(stream);
    if (error != NULL) *error = RelayZstdError(5, @"zstd decoder init failed");
    return nil;
  }

  NSMutableData *output = [NSMutableData data];
  ZSTD_inBuffer input = {data.bytes, data.length, 0};
  uint8_t chunk[64 * 1024];
  size_t remaining = 1;
  for (;;) {
    ZSTD_outBuffer out = {chunk, sizeof(chunk), 0};
    remaining = ZSTD_decompressStream(stream, &out, &input);
    if (ZSTD_isError(remaining)) {
      if (error != NULL) {
        *error = RelayZstdError(6, [NSString stringWithUTF8String:ZSTD_getErrorName(remaining)]);
      }
      ZSTD_freeDStream(stream);
      return nil;
    }
    if (out.pos > 0) {
      if (output.length + out.pos > maxBytes) {
        if (error != NULL) *error = RelayZstdError(4, @"zstd payload exceeds size limit");
        ZSTD_freeDStream(stream);
        return nil;
      }
      [output appendBytes:chunk length:out.pos];
    }
    if (remaining == 0) {
      if (input.pos == input.size) break;
      continue;
    }
    if (input.pos == input.size && out.pos == 0) {
      ZSTD_freeDStream(stream);
      if (error != NULL) *error = RelayZstdError(7, @"truncated zstd frame");
      return nil;
    }
  }
  ZSTD_freeDStream(stream);
  return output;
}

@end
