/**
 * Optional on-disk history of DePIN chats (Settings › Security). Off by default.
 *
 * Without it, a decrypted conversation lives only in memory, so after the app
 * restarts it fetches and decrypts again everything the pool still holds. On a
 * NeuraiHW that is a device round trip per message. With it, each channel keeps
 * its messages, unread counts and admission cursor on this phone, encrypted, and
 * reopening the chat reads only what arrived since.
 *
 * Key: HKDF-SHA256 over two random 32-byte secrets.
 *   - The device secret, in the Android Keystore (react-native-keychain;
 *     hardware-backed where the phone has a TEE or StrongBox). It never leaves
 *     the phone, so a copy of the app's files, a backup or a disk image cannot
 *     open the history anywhere else.
 *   - The store secret, a field of the wallet store bucket. With a storage
 *     password it is encrypted under that password (argon2id), so the history
 *     opens only after the app is unlocked. Each plausible-deniability bucket
 *     has its own, so one bucket can neither read nor recognise another's history.
 *
 * Files: `<documents>/depin-chat-history/<name>`, one per channel.
 *   - name = HMAC-SHA256(name key, channel), so the address, token and server
 *     are not visible on disk.
 *   - body = `dch1.` nonce `.` XChaCha20-Poly1305(seal key, nonce, JSON,
 *     aad = `dch1:<name>`), the same native libsodium as the `nw2:` store.
 *   - A file that does not open (another bucket, a lost key, a torn write) is
 *     only a cache miss: the channel reads the pool again and the file is removed.
 *
 * Retention: nothing is kept longer than the pool keeps it. A message goes once
 * it is older than the server's `messageexpiryhours` (168 h unless the node
 * sets another value, at most 720 h). The pool expires messages by the same
 * rule (`CDepinMessage::IsExpired`). Pruned on every load and save. A sweep
 * removes channels that were not opened again, files of deleted wallets, and
 * files this bucket cannot open.
 *
 * Turning it off removes every file and the Keystore secret, so pieces left in
 * free flash blocks cannot be decrypted either.
 *
 * Android only, like the native cipher. iOS reports it unavailable.
 */
import RNFS from 'react-native-fs';
import * as Keychain from 'react-native-keychain';
import { hkdf } from '@noble/hashes/hkdf';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, utf8ToBytes } from '@noble/hashes/utils';

import { BlueApp } from '../../class/blue-app';
import { randomBytesSync } from '../../class/rng';
import NativeWalletCrypto from '../../codegen/NativeWalletCrypto';
import { base64ToUint8Array, uint8ArrayToBase64 } from '../uint8array-extras';
import type { DePINMessage, PrivateConversation } from '../../hooks/useDePINChat';
import type { DepinSequenceCursor } from './depinMsg';

/** Bucket field holding the store secret; its presence means the history is on for that bucket. */
export const BUCKET_FIELD = 'depinChatHistory';
export const KEYCHAIN_SERVICE = 'depin_chat_history_key';
const DIR = `${RNFS.DocumentDirectoryPath}/depin-chat-history`;
const FORMAT = 'dch1';
/** The node's `DEFAULT_DEPIN_MESSAGE_EXPIRY_HOURS`. */
export const DEFAULT_RETENTION_HOURS = 168;
/** The longest expiry a node accepts (`-depinmsgexpire`). */
export const MAX_RETENTION_HOURS = 720;

/** What a channel keeps between app starts. */
export interface StoredChannel {
  groupMessages: DePINMessage[];
  groupUnread: number;
  privateConversations: Array<[string, PrivateConversation]>;
  lastTimestamp: number;
  cursor: DepinSequenceCursor | null;
}

interface StoredFile {
  v: 1;
  /** The full channel name, checked on load against the one asked for. */
  channel: string;
  /** Wallet whose chat this is; the sweep removes files of deleted wallets. */
  walletID: string;
  /** The server's expiry when the file was written, used when it is not known yet at load. */
  retentionHours: number;
  savedAt: number;
  data: StoredChannel;
}

interface Keys {
  storeSecret: string;
  seal: string;
  name: Uint8Array;
}

const b64 = (bytes: Uint8Array) => uint8ArrayToBase64(bytes, { urlSafe: true });

/** The admission cursor carries `bigint`s (`after_seq` past 2^53), which JSON has no form for. */
const encodeBigInts = (_key: string, value: unknown) => (typeof value === 'bigint' ? { $bigint: value.toString() } : value);
const decodeBigInts = (_key: string, value: unknown) => {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const keys = Object.keys(value);
    const digits = (value as { $bigint?: unknown }).$bigint;
    if (keys.length === 1 && typeof digits === 'string' && /^-?\d+$/.test(digits)) return BigInt(digits);
  }
  return value;
};

/** Every disk and key operation runs in order, so a save never lands after a wipe. */
let tail: Promise<unknown> = Promise.resolve();
const serialize = <T>(job: () => Promise<T>): Promise<T> => {
  const run = tail.then(job, job);
  tail = run.catch(() => {});
  return run;
};

let deviceSecretCache: Uint8Array | null = null;
let keysCache: Keys | null = null;
let sweptThisSession = false;

/** The phone can encrypt the history (Android native cipher present). */
export function chatHistoryAvailable(): boolean {
  return NativeWalletCrypto != null;
}

function readStoreSecret(): string | null {
  const field = BlueApp.getInstance().getBucketExtra(BUCKET_FIELD) as { v?: unknown; secret?: unknown } | undefined;
  if (!field || field.v !== 1 || typeof field.secret !== 'string') return null;
  try {
    return base64ToUint8Array(field.secret).length === 32 ? field.secret : null;
  } catch {
    return null;
  }
}

/** On for the wallet store bucket that is open. */
export function isChatHistoryEnabled(): boolean {
  return chatHistoryAvailable() && readStoreSecret() !== null;
}

async function readDeviceSecret(): Promise<Uint8Array | null> {
  if (deviceSecretCache) return deviceSecretCache;
  const credentials = await Keychain.getGenericPassword({ service: KEYCHAIN_SERVICE });
  if (!credentials) return null;
  try {
    const secret = base64ToUint8Array(credentials.password);
    if (secret.length !== 32) return null;
    deviceSecretCache = secret;
    return secret;
  } catch {
    return null;
  }
}

async function createDeviceSecret(): Promise<Uint8Array> {
  const secret = randomBytesSync(32);
  const options = {
    service: KEYCHAIN_SERVICE,
    accessible: Keychain.ACCESSIBLE?.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    storage: Keychain.STORAGE_TYPE?.AES_GCM_NO_AUTH,
  };
  try {
    await Keychain.setGenericPassword('depin-chat', b64(secret), { ...options, securityLevel: Keychain.SECURITY_LEVEL?.SECURE_HARDWARE });
  } catch {
    // No TEE or StrongBox: the Keystore key is in software, still apart from the app's files.
    await Keychain.setGenericPassword('depin-chat', b64(secret), { ...options, securityLevel: Keychain.SECURITY_LEVEL?.SECURE_SOFTWARE });
  }
  deviceSecretCache = secret;
  return secret;
}

/**
 * The keys for the open bucket, or null when the history is off. A missing
 * device secret (removed by turning the history off in another bucket) is
 * made again; files sealed under the old one are then swept as unreadable.
 */
async function currentKeys(): Promise<Keys | null> {
  if (!chatHistoryAvailable()) return null;
  const storeSecret = readStoreSecret();
  if (!storeSecret) return null;
  if (keysCache?.storeSecret === storeSecret) return keysCache;
  const device = (await readDeviceSecret()) ?? (await createDeviceSecret());
  const master = hkdf(
    sha256,
    concatBytes(device, base64ToUint8Array(storeSecret)),
    utf8ToBytes('neurai/depin-chat-history/v1'),
    undefined,
    32,
  );
  keysCache = {
    storeSecret,
    seal: b64(hkdf(sha256, master, undefined, utf8ToBytes('seal'), 32)),
    name: hkdf(sha256, master, undefined, utf8ToBytes('name'), 32),
  };
  return keysCache;
}

const fileName = (keys: Keys, channel: string) => bytesToHex(hmac(sha256, keys.name, utf8ToBytes(`channel:${channel}`))).slice(0, 32);

function seal(keys: Keys, name: string, plaintext: string): string {
  const nonce = b64(randomBytesSync(24));
  return `${FORMAT}.${nonce}.${NativeWalletCrypto!.seal(keys.seal, nonce, plaintext, `${FORMAT}:${name}`)}`;
}

function open(keys: Keys, name: string, body: string): StoredFile | null {
  const [format, nonce, ciphertext, extra] = body.split('.');
  if (format !== FORMAT || !nonce || !ciphertext || extra !== undefined) return null;
  try {
    const plaintext = NativeWalletCrypto!.open(keys.seal, nonce, ciphertext, `${FORMAT}:${name}`);
    if (plaintext === null) return null;
    const parsed = JSON.parse(plaintext, decodeBigInts) as StoredFile;
    if (parsed?.v !== 1 || typeof parsed.channel !== 'string' || !parsed.data || !Array.isArray(parsed.data.groupMessages)) return null;
    if (!Array.isArray(parsed.data.privateConversations)) return null;
    return parsed;
  } catch {
    return null;
  }
}

const clampRetention = (hours: number | undefined, fallback: number) => {
  const value = typeof hours === 'number' && Number.isFinite(hours) && hours > 0 ? hours : fallback;
  return Math.min(value, MAX_RETENTION_HOURS);
};

/**
 * Drops what the pool has already expired: a message older than
 * `retentionHours`, a private conversation left empty. Unread counts never
 * exceed what is left.
 */
export function pruneChannel(data: StoredChannel, retentionHours: number, now = Math.floor(Date.now() / 1000)): StoredChannel {
  const horizon = now - Math.min(retentionHours, MAX_RETENTION_HOURS) * 3600;
  const live = (message: DePINMessage) => typeof message?.timestamp === 'number' && message.timestamp >= horizon;
  const groupMessages = data.groupMessages.filter(live);
  const privateConversations: Array<[string, PrivateConversation]> = [];
  for (const [address, conversation] of data.privateConversations) {
    const messages = (conversation?.messages ?? []).filter(live);
    if (messages.length === 0) continue;
    privateConversations.push([
      address,
      {
        ...conversation,
        messages,
        unreadCount: Math.min(conversation.unreadCount || 0, messages.length),
        lastMessageTime: Math.max(...messages.map(m => m.timestamp)),
      },
    ]);
  }
  return {
    groupMessages,
    groupUnread: Math.min(data.groupUnread || 0, groupMessages.length),
    privateConversations,
    lastTimestamp: data.lastTimestamp || 0,
    cursor: data.cursor ?? null,
  };
}

const hasMessages = (data: StoredChannel) => data.groupMessages.length > 0 || data.privateConversations.length > 0;

async function removeIfPresent(path: string): Promise<void> {
  if (await RNFS.exists(path)) await RNFS.unlink(path);
}

/** A torn write fails to authenticate later and is read as a miss, so no rename dance is needed. */
async function writeFile(path: string, body: string): Promise<void> {
  if (!(await RNFS.exists(DIR))) await RNFS.mkdir(DIR);
  const temp = `${path}.tmp`;
  await RNFS.writeFile(temp, body, 'utf8');
  await removeIfPresent(path);
  await RNFS.moveFile(temp, path);
}

async function readFile(path: string): Promise<string | null> {
  if (!(await RNFS.exists(path))) return null;
  return RNFS.readFile(path, 'utf8');
}

async function sweepLocked(keys: Keys): Promise<void> {
  if (!(await RNFS.exists(DIR))) return;
  const app = BlueApp.getInstance();
  // Without a loaded session every wallet would look deleted.
  const wallets = app.isSessionLoaded() ? new Set(app.getWallets().map(wallet => wallet.getID())) : null;
  const now = Math.floor(Date.now() / 1000);
  for (const entry of await RNFS.readDir(DIR)) {
    if (!entry.isFile()) continue;
    // A `.tmp` is a write that never finished.
    const file = entry.name.endsWith('.tmp') ? null : open(keys, entry.name, await RNFS.readFile(entry.path, 'utf8'));
    const gone =
      !file ||
      (wallets !== null && !wallets.has(file.walletID)) ||
      !hasMessages(pruneChannel(file.data, clampRetention(file.retentionHours, DEFAULT_RETENTION_HOURS), now));
    if (gone) await RNFS.unlink(entry.path);
  }
}

/**
 * The channel as it was last saved, pruned to what the pool still keeps, or
 * null when the history is off or holds nothing for it.
 *
 * @param retentionHours the server's `messageexpiryhours`, when already known.
 */
export function loadChannelHistory(channel: string, retentionHours?: number): Promise<StoredChannel | null> {
  return serialize(async () => {
    const keys = await currentKeys();
    if (!keys) return null;
    const name = fileName(keys, channel);
    const path = `${DIR}/${name}`;
    const body = await readFile(path);
    let result: StoredChannel | null = null;
    if (body !== null) {
      const file = open(keys, name, body);
      if (file && file.channel === channel) {
        const pruned = pruneChannel(
          file.data,
          clampRetention(retentionHours, clampRetention(file.retentionHours, DEFAULT_RETENTION_HOURS)),
        );
        if (hasMessages(pruned)) result = pruned;
      }
      if (!result) await removeIfPresent(path);
    }
    if (!sweptThisSession) {
      sweptThisSession = true;
      // Queued behind this read, so the channel opens first.
      serialize(() => sweepLocked(keys)).catch(error => console.debug('depinChatHistory: sweep failed', error?.message ?? error));
    }
    return result;
  });
}

/** Writes the channel, pruned. A no-op while the history is off; a channel left empty is removed. */
export function saveChannelHistory(channel: string, walletID: string, data: StoredChannel, retentionHours?: number): Promise<void> {
  return serialize(async () => {
    const keys = await currentKeys();
    if (!keys) return;
    const name = fileName(keys, channel);
    const path = `${DIR}/${name}`;
    const retention = clampRetention(retentionHours, DEFAULT_RETENTION_HOURS);
    const pruned = pruneChannel(data, retention);
    if (!hasMessages(pruned)) {
      await removeIfPresent(path);
      return;
    }
    const file: StoredFile = { v: 1, channel, walletID, retentionHours: retention, savedAt: Math.floor(Date.now() / 1000), data: pruned };
    await writeFile(path, seal(keys, name, JSON.stringify(file, encodeBigInts)));
  });
}

/** Removes expired channels, files of deleted wallets and files this bucket cannot open. */
export function sweepChatHistory(): Promise<void> {
  return serialize(async () => {
    const keys = await currentKeys();
    if (keys) await sweepLocked(keys);
  });
}

async function wipeLocked(): Promise<void> {
  if (await RNFS.exists(DIR)) await RNFS.unlink(DIR);
  await Keychain.resetGenericPassword({ service: KEYCHAIN_SERVICE });
  deviceSecretCache = null;
  keysCache = null;
}

/** Every history file of every bucket, and the Keystore secret. */
export function wipeChatHistory(): Promise<void> {
  return serialize(wipeLocked);
}

/** Turns the history on for the open bucket: Keystore secret first, then the store secret, saved. */
export function enableChatHistory(): Promise<void> {
  return serialize(async () => {
    if (!chatHistoryAvailable()) throw new Error('Encrypted chat history is not available on this device');
    if (readStoreSecret()) return;
    if (!(await readDeviceSecret())) await createDeviceSecret();
    const app = BlueApp.getInstance();
    const change = app.setBucketExtra(BUCKET_FIELD, { v: 1, secret: b64(randomBytesSync(32)) });
    try {
      await app.saveToDisk();
    } catch (error) {
      change.undo();
      throw error;
    }
    sweptThisSession = false;
  });
}

/** Turns it off: the store secret goes with a save, then every file and the Keystore secret. */
export function disableChatHistory(): Promise<void> {
  return serialize(async () => {
    const app = BlueApp.getInstance();
    if (app.getBucketExtra(BUCKET_FIELD) !== undefined) {
      const change = app.setBucketExtra(BUCKET_FIELD, undefined);
      try {
        await app.saveToDisk();
      } catch (error) {
        change.undo();
        throw error;
      }
    }
    await wipeLocked();
  });
}

/** Test hook: resolves once every queued disk operation (a sweep included) is done. */
export function __idleForTests(): Promise<void> {
  return serialize(async () => {});
}

/** Test hook: forget what this module cached in memory, as a restart would. */
export function __resetForTests(): void {
  deviceSecretCache = null;
  keysCache = null;
  sweptThisSession = false;
  tail = Promise.resolve();
}
