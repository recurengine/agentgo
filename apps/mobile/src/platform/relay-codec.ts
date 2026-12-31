import type { RelayPayloadCodec } from '@agentgo/client/relay';
import { relayCompression } from '../../modules/relay-compression/src/index.js';

/** Native libzstd adapter; null when the development build predates the module. */
const native = relayCompression;

export const mobileRelayCodec: RelayPayloadCodec | null =
  native === null
    ? null
    : {
        compress: (data) => native.compress(data),
        decompress: (data, maxBytes) => native.decompress(data, maxBytes),
      };
