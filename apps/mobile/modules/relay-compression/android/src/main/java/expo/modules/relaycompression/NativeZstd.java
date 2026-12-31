package expo.modules.relaycompression;

final class NativeZstd {
  static {
    System.loadLibrary("relayzstd");
  }

  static native byte[] compress(byte[] data);
  static native byte[] decompress(byte[] data, int maxBytes);
}
