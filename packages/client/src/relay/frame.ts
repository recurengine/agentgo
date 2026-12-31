import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import {
  FrameKind,
  FrameSchema,
  PayloadEncoding,
  ServerPushKind,
  ServerPushSchema,
  RouteSchema,
  TargetRole,
} from '@agentgo/proto/relay';
import type { SealedBytes } from '@agentgo/crypto';
import type { MobileFrameRoute, MobileTargetRole } from '@agentgo/core/mobile';
import type { RelayPayloadEncoding } from './payload.js';

/** Server-generated presence notice; carried in the frame ciphertext payload slot. */
export type MobileNoticeKind = 'computer_offline' | 'computer_online';

const NOTICE_KINDS: Record<MobileNoticeKind, ServerPushKind> = {
  computer_offline: ServerPushKind.COMPUTER_OFFLINE,
  computer_online: ServerPushKind.COMPUTER_ONLINE,
};

const FRAME_KINDS: Record<MobileFrameRoute['kind'], FrameKind> = {
  request: FrameKind.REQUEST,
  response: FrameKind.RESPONSE,
  push: FrameKind.PUSH,
};

const PAYLOAD_ENCODINGS: Record<RelayPayloadEncoding, PayloadEncoding> = {
  raw: PayloadEncoding.RAW,
  zstd: PayloadEncoding.ZSTD,
};

const TARGET_ROLES: Record<MobileTargetRole, TargetRole> = {
  computer: TargetRole.COMPUTER,
  mobile: TargetRole.MOBILE,
};

/** Encode the cleartext route + AES-GCM sealed bytes into a `/relay` Frame. */
export function encodeFrame(
  route: MobileFrameRoute,
  sealed: SealedBytes,
  encoding: RelayPayloadEncoding,
): Uint8Array {
  return toBinary(
    FrameSchema,
    create(FrameSchema, {
      route: create(RouteSchema, {
        kind: FRAME_KINDS[route.kind],
        sourceConnId: route.sourceConnId ?? '',
        targetRole: route.targetRole === undefined ? TargetRole.UNSPECIFIED : TARGET_ROLES[route.targetRole],
        targetConnId: route.targetConnId ?? '',
      }),
      encoding: PAYLOAD_ENCODINGS[encoding],
      nonce: sealed.nonce,
      ciphertext: sealed.ciphertext,
    }),
  );
}

/** Decode a `/relay` data Frame; throws on missing route, encoding, or sealed bytes. */
export function decodeFrame(bytes: Uint8Array): {
  route: MobileFrameRoute;
  sealed: SealedBytes;
  encoding: RelayPayloadEncoding;
} {
  const message = fromBinary(FrameSchema, bytes);
  const route = message.route;
  if (route === undefined || route.kind === FrameKind.UNSPECIFIED) {
    throw new Error('invalid relay frame');
  }
  const kind = frameKindFromWire(route.kind);
  if (kind === null) throw new Error('invalid relay frame');
  if (message.nonce.length === 0 || message.ciphertext.length === 0) {
    throw new Error('invalid sealed frame');
  }
  const encoding = payloadEncodingFromWire(message.encoding);
  if (encoding === null) throw new Error('invalid payload encoding');
  const targetRole = targetRoleFromWire(route.targetRole);
  return {
    route: {
      kind,
      ...(route.sourceConnId.length === 0 ? {} : { sourceConnId: route.sourceConnId }),
      ...(targetRole === undefined ? {} : { targetRole }),
      ...(route.targetConnId.length === 0 ? {} : { targetConnId: route.targetConnId }),
    },
    sealed: {
      nonce: new Uint8Array(message.nonce),
      ciphertext: new Uint8Array(message.ciphertext),
    },
    encoding,
  };
}

/** Encode a server-generated presence notice into the frame ciphertext slot. */
export function encodeNoticeFrame(kind: MobileNoticeKind): Uint8Array {
  return toBinary(
    FrameSchema,
    create(FrameSchema, {
      route: create(RouteSchema, { kind: FrameKind.NOTICE }),
      ciphertext: toBinary(ServerPushSchema, create(ServerPushSchema, { kind: NOTICE_KINDS[kind] })),
    }),
  );
}

/**
 * Decode a presence notice frame, or return null for any sealed frame.
 * Callers must check this before `decodeFrame`: NOTICE frames carry the
 * ServerPush payload in `ciphertext` and are not addressed to the daemon.
 */
export function decodeNoticeFrame(bytes: Uint8Array): MobileNoticeKind | null {
  let message;
  try {
    message = fromBinary(FrameSchema, bytes);
  } catch {
    return null;
  }
  if (message.route?.kind !== FrameKind.NOTICE) return null;
  let notice;
  try {
    notice = fromBinary(ServerPushSchema, message.ciphertext);
  } catch {
    return null;
  }
  switch (notice.kind) {
    case ServerPushKind.COMPUTER_OFFLINE:
      return 'computer_offline';
    case ServerPushKind.COMPUTER_ONLINE:
      return 'computer_online';
    default:
      return null;
  }
}

function payloadEncodingFromWire(value: PayloadEncoding): RelayPayloadEncoding | null {
  switch (value) {
    case PayloadEncoding.RAW:
      return 'raw';
    case PayloadEncoding.ZSTD:
      return 'zstd';
    default:
      return null;
  }
}

function frameKindFromWire(value: FrameKind): MobileFrameRoute['kind'] | null {
  switch (value) {
    case FrameKind.REQUEST:
      return 'request';
    case FrameKind.RESPONSE:
      return 'response';
    case FrameKind.PUSH:
      return 'push';
    default:
      return null;
  }
}

function targetRoleFromWire(value: TargetRole): MobileTargetRole | undefined {
  switch (value) {
    case TargetRole.COMPUTER:
      return 'computer';
    case TargetRole.MOBILE:
      return 'mobile';
    default:
      return undefined;
  }
}
