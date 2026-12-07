/**
 * "Has this wallet's DePIN address published the key others encrypt to?" —
 * the on-chain fact behind the DePIN badge on the wallet card. What counts
 * depends on the mode of the pool: a revealed public key (classic) or a
 * registered ML-KEM-768 reception key (PQ). `getpubkey` answers both.
 *
 * A reveal is a burn and a registration is first-wins: once on the chain
 * neither comes back, so a `true` is stored for good, per mode, and never
 * asked again. Anything else is re-checked, but throttled and shared per
 * wallet, so ten cards or a burst of re-renders cost one `getpubkey` at most
 * per minute.
 *
 * Keyed by wallet id rather than address so the settled case needs no key
 * derivation at all: the card only derives the DePIN address for wallets
 * whose answer is still unknown. The badge takes any registered reception
 * key; the chat itself checks it is the one this wallet derives.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { hasKemRegistration, parseRevealed } from '../../components/depinChat/utils';
import { getDepinRpcBackend, loadDepinRpcOverrides } from './index';
import type { DepinPoolMode } from './depinPoolView';
import type { NeuraiNetwork } from './networkConfig';

/** Classic keeps the key of earlier versions, so a stored reveal survives the update. */
const STORAGE_PREFIX: Record<DepinPoolMode, string> = { classic: 'depin_revealed_', pq: 'depin_kem_registered_' };
/** Between checks of a wallet that is not (yet) revealed. */
const RECHECK_MS = 60_000;

const revealed = new Set<string>();
const storageLoads = new Map<string, Promise<void>>();
const lastChecked = new Map<string, number>();
const inFlight = new Map<string, Promise<boolean>>();
const listeners = new Set<() => void>();

const notify = (): void => listeners.forEach(cb => cb());
const slot = (walletID: string, mode: DepinPoolMode) => `${mode}|${walletID}`;

export function isKnownRevealed(walletID: string, mode: DepinPoolMode = 'classic'): boolean {
  return revealed.has(slot(walletID, mode));
}

/** Settles the question for good; safe to call repeatedly. */
export function markRevealed(walletID: string, mode: DepinPoolMode = 'classic'): void {
  const key = slot(walletID, mode);
  if (revealed.has(key)) return;
  revealed.add(key);
  AsyncStorage.setItem(STORAGE_PREFIX[mode] + walletID, '1').catch(() => {});
  notify();
}

export function subscribeRevealed(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function loadFromStorage(walletID: string, mode: DepinPoolMode): Promise<void> {
  const key = slot(walletID, mode);
  const pending = storageLoads.get(key);
  if (pending) return pending;
  const load = AsyncStorage.getItem(STORAGE_PREFIX[mode] + walletID)
    .then(value => {
      if (value === '1' && !revealed.has(key)) {
        revealed.add(key);
        notify();
      }
    })
    .catch(() => {});
  storageLoads.set(key, load);
  return load;
}

/**
 * Resolves whether the wallet has published its key for this mode, asking the
 * node only when the answer is not already settled and the last ask is older
 * than RECHECK_MS. `address` is only needed for that ask, so callers may pass
 * null once they have nothing to derive it from (hardware wallets without
 * their device).
 */
export async function ensureRevealed(
  walletID: string,
  address: string | null,
  network: NeuraiNetwork,
  mode: DepinPoolMode = 'classic',
): Promise<boolean> {
  const key = slot(walletID, mode);
  await loadFromStorage(walletID, mode);
  if (revealed.has(key)) return true;
  if (!address) return false;

  const pending = inFlight.get(key);
  if (pending) return pending;
  if (Date.now() - (lastChecked.get(key) ?? 0) < RECHECK_MS) return false;

  const check = (async () => {
    try {
      await loadDepinRpcOverrides();
      const response = await getDepinRpcBackend(network).rpc('getpubkey', [address]);
      if ((mode === 'pq' ? hasKemRegistration(response) : parseRevealed(response)) === true) {
        markRevealed(walletID, mode);
        return true;
      }
    } catch {
      // Node unreachable: unknown stays unknown, the next tick asks again.
    } finally {
      lastChecked.set(key, Date.now());
      inFlight.delete(key);
    }
    return false;
  })();
  inFlight.set(key, check);
  return check;
}
