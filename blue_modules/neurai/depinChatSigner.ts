/**
 * The SDK identity a chat identity becomes in each pool mode.
 *
 * Classic pools (RPC 6) take Legacy and strict ECDSA keys that sign requests
 * and open replies with ECIES. PQ pools (RPC 7) take the three families, and
 * every member reads format 4 with its receive/v1 ML-KEM-768 key, derived from
 * the BIP39 seed of the wallet words (`dk` never leaves memory).
 *
 * A device-backed identity keeps both keys on the NeuraiHW device. In a PQ pool
 * its signer is the device session of the channel (depinDevice
 * `withDevicePqIdentity`), which signs and opens on the device; its reception
 * key comes from the device too (`chatReceiveKeyOf`).
 */
import type { NeuraiESP32 } from '@neuraiproject/neurai-sign-esp32/react-native';

import { depinReceiveSeed, type DepinChatIdentity } from './depinChatIdentity';
import { deviceReceiveKey } from './depinDevice';
import {
  createPqModeIdentity,
  createSoftwareIdentity,
  deriveDepinReceiveKeys,
  type DepinIdentity,
  type DepinPqReader,
  type DepinReceiveKeys,
} from './depinMsg';
import type { DepinPoolMode } from './depinPoolView';

export type DepinChatSigner = DepinIdentity | DepinPqReader;

export const CLASSIC_REJECTS_PQ =
  'This DePIN server runs the classic mode, which does not accept post-quantum addresses. Choose a server in the post-quantum mode.';
/** A device-backed identity signs in the PQ mode through its device session, never with a local key. */
export const DEVICE_PQ_UNSUPPORTED = 'The keys of a hardware wallet stay on the device: connect it to use this DePIN server.';

/** Per identity object, network and mode: building one derives keys, and the chat asks every poll. */
const signers = new WeakMap<DepinChatIdentity, Map<string, Promise<DepinChatSigner>>>();
const receiveKeys = new WeakMap<DepinChatIdentity, Map<string, Promise<DepinReceiveKeys>>>();

function memo<T>(
  store: WeakMap<DepinChatIdentity, Map<string, Promise<T>>>,
  identity: DepinChatIdentity,
  key: string,
  make: () => Promise<T>,
) {
  let byKey = store.get(identity);
  if (!byKey) store.set(identity, (byKey = new Map()));
  const cached = byKey.get(key);
  if (cached) return cached;
  const made = make();
  byKey.set(key, made);
  // A failure is not remembered: the next call tries again.
  made.catch(() => byKey!.delete(key));
  return made;
}

function seedOf(identity: DepinChatIdentity): Uint8Array {
  if (identity.deviceBacked) throw new Error(DEVICE_PQ_UNSUPPORTED);
  const seed = depinReceiveSeed(identity);
  if (!seed) throw new Error('The reception key needs the wallet words');
  return seed;
}

/** The signer for a pool of this mode. Throws when the identity cannot take part in it. */
export function chatSignerFor(identity: DepinChatIdentity, network: string, mode: DepinPoolMode): Promise<DepinChatSigner> {
  return memo(signers, identity, `${network}|${mode}`, async () => {
    if (mode === 'classic') {
      if (identity.family === 'pq') throw new Error(CLASSIC_REJECTS_PQ);
      if (!identity.wif) throw new Error('No local DePIN signing identity');
      return createSoftwareIdentity({ privateKey: identity.wif, network, address: identity.address });
    }
    return createPqModeIdentity({
      network,
      address: identity.address,
      bip39Seed: seedOf(identity),
      privateKey: identity.wif || undefined,
      addressType: identity.family === 'ecdsa' ? 'ecdsa' : 'legacy',
      pqSeed: identity.family === 'pq' ? identity.pqSeed : undefined,
    });
  });
}

/** The receive/v1 reception key of the identity: what its NKEM registration publishes. */
export function chatReceiveKeys(identity: DepinChatIdentity, network: string): Promise<DepinReceiveKeys> {
  return memo(receiveKeys, identity, network, async () =>
    deriveDepinReceiveKeys({ address: identity.address, network, bip39Seed: seedOf(identity) }),
  );
}

/** Narrowing for the classic flows: they sign digests and open replies with ECIES. */
export function requireClassicSigner(signer: DepinChatSigner): DepinIdentity {
  if (typeof (signer as DepinIdentity).signDigest !== 'function' || typeof (signer as DepinIdentity).openReply !== 'function') {
    throw new Error(CLASSIC_REJECTS_PQ);
  }
  return signer as DepinIdentity;
}

/** The reception key others encrypt to: from the device for a hardware wallet, from the words otherwise. */
export async function chatReceiveKeyOf(
  identity: DepinChatIdentity,
  network: string,
  device?: NeuraiESP32 | null,
): Promise<{ publicKey: string; keyId: string }> {
  if (!identity.deviceBacked) return chatReceiveKeys(identity, network);
  if (!device) throw new Error(DEVICE_PQ_UNSUPPORTED);
  const key = await deviceReceiveKey(device, identity.family);
  if (key.address !== identity.address) throw new Error('The device answered for another DePIN address');
  return key;
}

/** Narrowing for the PQ flows: reading format 4 needs the reception key, or a device that opens it. */
export function requirePqSigner(signer: DepinChatSigner): DepinPqReader {
  const reader = signer as { decapsulate?: unknown; openPayload?: unknown; kemPublicKey?: unknown };
  if ((typeof reader.decapsulate !== 'function' && typeof reader.openPayload !== 'function') || typeof reader.kemPublicKey !== 'string') {
    throw new Error('This DePIN identity has no reception key for the post-quantum mode');
  }
  return signer as DepinPqReader;
}
