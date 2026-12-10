/** Dedicated account-100 chat identity: Legacy m/44, strict ECDSA m/84 or,
 * on testnet, strict PQ m_pq/100'/coin'/100'/0'/0'. Keys and addresses follow
 * the selected wallet family. The same words also give the receive/v1
 * reception key of the PQ mode (see depinReceiveSeed).
 */

import { getAddressByPath, getCoinType, getHDKey, getPQAddress } from '@neuraiproject/neurai-key';

import { bip39Seed } from './depinMsg';
import { requireLegacyKeyNetwork, ecdsaKeyNetworkFor } from './keyNetwork';
import type { NeuraiChainType } from './networkConfig';

/**
 * Neurai networks that support the dedicated DePIN chat identity. Mainnet PQ
 * wallets wait for the network upgrade: until then mainnet accepts neither
 * strict PQ addresses nor the reception key registrations of the PQ mode.
 */
export type DepinChatNetwork = Extract<NeuraiChainType, 'xna' | 'xna-test' | 'xna-ecdsa' | 'xna-ecdsa-test' | 'xna-pq-test'>;

/** Address family of the chat identity: Legacy P2PKH, strict ECDSA (v3) or strict PQ (v2). */
export type DepinChatFamily = 'legacy' | 'ecdsa' | 'pq';

export interface DepinChatIdentity {
  /** DePIN chat address: Legacy Base58, strict ECDSA `nq1r…` / `tnq1r…` or strict PQ `tpq1z…`. */
  address: string;
  family: DepinChatFamily;
  /**
   * Private key in WIF format (used to sign/decrypt DePIN messages locally).
   * **Empty for device-backed identities** (hardware wallets never expose it):
   * RPC 6 signing/decryption requires the deferred hardware update. Gate local-crypto paths
   * on a truthy `wif` (or on `!deviceBacked`).
   */
  wif: string;
  /** 32-byte ML-DSA-44 seed (hex) of a strict PQ identity; absent otherwise. */
  pqSeed?: string;
  /** Compressed secp256k1 key (66 hex chars) or, for strict PQ, the ML-DSA-44 key (1312 bytes). */
  publicKey: string;
  /** Full derivation path, e.g. `m/44'/1900'/100'/0/0`. */
  path: string;
  coinType: number;
  account: number;
  index: number;
  /**
   * True when this identity comes from a hardware device (no local `wif`);
   * signing/decryption must be routed to the device. Absent/false = mnemonic.
   */
  deviceBacked?: boolean;
}

/**
 * Type guard for the chat networks: Legacy and strict ECDSA, and PQ on testnet.
 * Returns false for mainnet PQ wallets (`xna-pq`).
 */
export function isDepinChatSupportedNetwork(network: string): network is DepinChatNetwork {
  return ['xna', 'xna-test', 'xna-ecdsa', 'xna-ecdsa-test', 'xna-pq-test'].includes(network);
}

/** Family of the chat identity of a wallet network: it follows the wallet's own family. */
export function depinChatFamilyOf(network: DepinChatNetwork): DepinChatFamily {
  if (network === 'xna-pq-test') return 'pq';
  return ecdsaKeyNetworkFor(network) ? 'ecdsa' : 'legacy';
}
const familyOf = depinChatFamilyOf;

/**
 * BIP39 seeds of the derived identities, computed on first use: the PQ mode
 * derives the reception key from it, the classic mode never needs it. Held
 * like the identity itself, for the app session, next to the words the wallet
 * object already keeps in memory.
 */
const receiveSeeds = new WeakMap<DepinChatIdentity, () => Uint8Array>();

/** The BIP39 seed behind a mnemonic identity; null for device-backed ones (the device keeps it). */
export function depinReceiveSeed(identity: DepinChatIdentity): Uint8Array | null {
  return receiveSeeds.get(identity)?.() ?? null;
}

function lazySeed(mnemonic: string, passphrase: string): () => Uint8Array {
  let seed: Uint8Array | null = null;
  return () => (seed ??= bip39Seed(mnemonic, passphrase));
}

/** Normalize any pubkey hex to compressed form (33 bytes / 66 hex chars). */
function compressPubKeyHex(pubKeyHex: string): string {
  const hex = (pubKeyHex ?? '').trim().toLowerCase().replace(/^0x/, '');
  if (hex.length === 66 && (hex.startsWith('02') || hex.startsWith('03'))) {
    return hex;
  }

  // Uncompressed: 65 bytes => 130 hex chars, starts with 04.
  if (hex.length === 130 && hex.startsWith('04')) {
    const xHex = hex.slice(2, 66);
    const yHex = hex.slice(66, 130);
    const yLastByte = parseInt(yHex.slice(-2), 16);
    const prefix = yLastByte % 2 === 0 ? '02' : '03';
    return `${prefix}${xHex}`;
  }

  // Other formats: return as-is and let the caller validate.
  return hex;
}

function deriveDepinChatIdentityUncached(params: {
  network: DepinChatNetwork;
  mnemonic: string;
  passphrase?: string;
  account?: number;
  index?: number;
}): DepinChatIdentity {
  const account = params.account ?? 100;
  const index = params.index ?? 0;

  const mnemonic = (params.mnemonic ?? '').trim();
  if (!mnemonic) {
    throw new Error('Missing mnemonic');
  }

  const passphrase = params.passphrase ?? '';

  if (params.network === 'xna-pq-test') {
    // The native PQ tree, account 100: m_pq/100'/coin'/100'/0'/index'.
    const pq = getPQAddress('xna-pq-test', mnemonic, account, index, passphrase);
    const address = String(pq?.address ?? '').trim();
    const publicKey = String(pq?.publicKey ?? '').toLowerCase();
    const pqSeed = String(pq?.seedKey ?? '').toLowerCase();
    if (!address) throw new Error('Failed to derive DePIN chat address');
    if (!/^[0-9a-f]{64}$/.test(pqSeed)) throw new Error('Failed to derive DePIN chat PQ seed');
    if (publicKey.length !== 2624) throw new Error('Failed to derive the ML-DSA-44 key of the DePIN chat identity');
    const coinType = Number(pq.path.split('/')[2]?.replace(/'$/, ''));
    return { address, family: 'pq', wif: '', pqSeed, publicKey, path: pq.path, coinType, account, index };
  }

  // neurai-key 5 names the 4.x Legacy derivation `xna-legacy[-test]`.
  const keyNetwork = ecdsaKeyNetworkFor(params.network) ?? requireLegacyKeyNetwork(params.network);
  const hdKey = getHDKey(keyNetwork, mnemonic, passphrase);
  const coinType = getCoinType(keyNetwork);

  const purpose = ecdsaKeyNetworkFor(params.network) ? 84 : 44;
  const path = `m/${purpose}'/${coinType}'/${account}'/0/${index}`;
  const addrObj = getAddressByPath(keyNetwork, hdKey, path);

  const wif = String(addrObj?.WIF ?? '').trim();
  const address = String(addrObj?.address ?? '').trim();
  const publicKey = compressPubKeyHex(String(addrObj?.publicKey ?? ''));

  if (!address) throw new Error('Failed to derive DePIN chat address');
  if (!wif) throw new Error('Failed to derive DePIN chat private key (WIF)');
  if (publicKey.length !== 66) throw new Error('Failed to derive compressed public key for DePIN chat identity');

  return { address, family: familyOf(params.network), wif, publicKey, path, coinType, account, index };
}

/**
 * Derived identities for this app session. Seed-to-key derivation (PBKDF2 plus
 * the HD path, pure JS) blocks the JS thread for hundreds of milliseconds, and
 * the wallet card and the chat tab both ask for the same identity, every time
 * they mount. The mnemonic is already held in memory by the wallet object, so
 * keeping its derived key here exposes nothing new; it lives until restart.
 */
const identityCache = new Map<string, DepinChatIdentity>();

/**
 * Derive the DePIN chat identity for a supported Neurai network. Throws if the
 * derivation fails or the network is unsupported.
 */
export function deriveDepinChatIdentity(params: {
  network: DepinChatNetwork;
  mnemonic: string;
  passphrase?: string;
  account?: number;
  index?: number;
}): DepinChatIdentity {
  const key = [params.network, params.account ?? 100, params.index ?? 0, params.passphrase ?? '', (params.mnemonic ?? '').trim()].join(
    '\u0000',
  );
  const cached = identityCache.get(key);
  if (cached) return cached;
  const identity = deriveDepinChatIdentityUncached(params);
  receiveSeeds.set(identity, lazySeed((params.mnemonic ?? '').trim(), params.passphrase ?? ''));
  identityCache.set(key, identity);
  return identity;
}

/**
 * Build a device-backed DePIN chat identity from a hardware device's
 * `get_depin_identity` response. There is no local `wif` — signing/decryption is
 * routed to the device. Mirrors the fields of {@link deriveDepinChatIdentity} so
 * the chat UI treats both the same, gating local crypto on the empty `wif`.
 */
export function deviceDepinChatIdentity(params: {
  network: DepinChatNetwork;
  address: string;
  publicKey: string;
  path: string;
}): DepinChatIdentity {
  const address = (params.address ?? '').trim();
  const path = (params.path ?? '').trim();
  if (!address) throw new Error('Device returned no DePIN chat address');

  if (familyOf(params.network) === 'pq') {
    // Strict PQ on the device: ML-DSA-44 key, path m_pq/100'/coin'/account'/0'/index'.
    const publicKey = (params.publicKey ?? '').trim().toLowerCase();
    if (!/^[0-9a-f]{2624}$/.test(publicKey)) throw new Error('Device returned an invalid DePIN chat ML-DSA-44 key');
    const parts = path.split('/');
    const coinType = Number(String(parts[2] ?? '').replace(/'$/, ''));
    const account = Number(String(parts[3] ?? '').replace(/'$/, '')) || 100;
    const index = Number(String(parts[5] ?? '').replace(/'$/, '')) || 0;
    return { address, family: 'pq', wif: '', publicKey, path, coinType, account, index, deviceBacked: true };
  }

  const publicKey = compressPubKeyHex(params.publicKey ?? '');
  const coinType = getCoinType(ecdsaKeyNetworkFor(params.network) ?? requireLegacyKeyNetwork(params.network));
  if (publicKey.length !== 66) throw new Error('Device returned an invalid DePIN chat public key');

  // Parse account/index out of the device path (m/44' or m/84'/coin'/account'/0/index)
  // so the fields match the mnemonic path; fall back to the chat defaults.
  const parts = path.split('/');
  const account = Number(String(parts[3] ?? '').replace(/'$/, '')) || 100;
  const index = Number(parts[5] ?? '') || 0;

  return { address, family: familyOf(params.network), wif: '', publicKey, path, coinType, account, index, deviceBacked: true };
}
