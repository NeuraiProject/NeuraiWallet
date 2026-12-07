import { ONE_COIN } from './constants';

export const parseRevealed = (response: unknown): boolean | null => {
  if (response && typeof response === 'object') {
    const result = response as { revealed?: number; pubkey?: string };
    if (typeof result.revealed === 'number') return result.revealed === 1;
    if (typeof result.pubkey === 'string' && /^0[23][0-9a-f]{64}$/i.test(result.pubkey.trim())) return true;
  }
  if (typeof response === 'string' && /^0[23][0-9a-f]{64}$/i.test(response.trim())) return true;
  return null;
};

/** Where the reception key of a chat address stands on the chain (PQ mode). */
export type DepinKemState = 'confirmed' | 'mismatch' | 'none';

/**
 * Reads `kem_keys` of a `getpubkey` answer against the key this wallet derives.
 * `mismatch`: the address registered another key first, and keeps it for life.
 * Null when the answer has no `kem_keys` (a server without the PQ mode).
 */
export const parseKemRegistration = (response: unknown, mine: { keyId: string; publicKey: string }): DepinKemState | null => {
  if (!response || typeof response !== 'object') return null;
  const keys = (response as { kem_keys?: unknown }).kem_keys;
  if (!Array.isArray(keys)) return null;
  const entry = keys.find(k => k && typeof k === 'object' && (k as { suite?: unknown }).suite === 'ML-KEM-768') as
    | { pubkey?: unknown; key_id?: unknown }
    | undefined;
  if (!entry) return 'none';
  const pubkey = typeof entry.pubkey === 'string' ? entry.pubkey.toLowerCase() : '';
  const keyId = typeof entry.key_id === 'string' ? entry.key_id.toLowerCase() : '';
  return pubkey === mine.publicKey.toLowerCase() || keyId === mine.keyId.toLowerCase() ? 'confirmed' : 'mismatch';
};

/** Any registered reception key: what the wallet card's badge reads (the chat checks it is this wallet's). */
export const hasKemRegistration = (response: unknown): boolean | null => {
  if (!response || typeof response !== 'object') return null;
  const keys = (response as { kem_keys?: unknown }).kem_keys;
  if (!Array.isArray(keys)) return null;
  return keys.some(k => k && typeof k === 'object' && (k as { suite?: unknown }).suite === 'ML-KEM-768');
};

export const normalizeAmount = (raw: unknown): number => {
  if (typeof raw === 'number') return raw > 1e6 ? raw / ONE_COIN : raw;
  const amount = Number(raw);
  return Number.isFinite(amount) ? (amount > 1e6 ? amount / ONE_COIN : amount) : 0;
};
