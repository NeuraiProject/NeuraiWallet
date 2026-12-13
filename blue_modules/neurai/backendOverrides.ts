/** A saved Electrum endpoint selects Electrum, keeping the previous Wallet Services URL for switching back. */
import DefaultPreference from 'react-native-default-preference';
import { GROUP_IO_BLUEWALLET } from '../currency';
import type { NeuraiNetwork } from './networkConfig';

const KEY_BY_NETWORK: Record<NeuraiNetwork, string> = {
  mainnet: 'NEURAI_WSS_MAINNET_URL',
  testnet: 'NEURAI_WSS_TESTNET_URL',
};

const cache = new Map<NeuraiNetwork, string>();
const electrumCache = new Map<NeuraiNetwork, string>();
let loaded = false;
let loading: Promise<void> | null = null;

async function load(): Promise<void> {
  await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
  for (const network of Object.keys(KEY_BY_NETWORK) as NeuraiNetwork[]) {
    const value = (await DefaultPreference.get(KEY_BY_NETWORK[network])) as string | null;
    const electrum = await DefaultPreference.get(KEY_BY_NETWORK[network] + '_ELECTRUM');
    if (typeof electrum === 'string' && electrum.length > 0) electrumCache.set(network, electrum);
    if (typeof value === 'string' && value.length > 0) cache.set(network, value);
  }
  loaded = true;
}

/**
 * Reads the saved overrides once. A failed read is not kept: the next call
 * tries again, instead of every caller inheriting the same rejection until the
 * app restarts (H19).
 */
export function loadOverrides(): Promise<void> {
  if (!loading) {
    loading = load().catch(error => {
      loading = null;
      throw error;
    });
  }
  return loading;
}

export function getWssUrlOverride(network: NeuraiNetwork): string | undefined {
  return cache.get(network);
}

export function isOverridesLoaded(): boolean {
  return loaded;
}

export function getElectrumUrlOverride(network: NeuraiNetwork): string | undefined {
  return electrumCache.get(network);
}

async function save(network: NeuraiNetwork, url: string | null, store: Map<NeuraiNetwork, string>, suffix: string): Promise<void> {
  await loadOverrides();
  await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
  const key = KEY_BY_NETWORK[network] + suffix;
  const trimmed = url?.trim();
  if (trimmed) {
    await DefaultPreference.set(key, trimmed);
    store.set(network, trimmed);
  } else {
    await DefaultPreference.clear(key);
    store.delete(network);
  }
}

export function setWssUrlOverride(network: NeuraiNetwork, url: string | null) {
  return save(network, url, cache, '');
}

export function setElectrumUrlOverride(network: NeuraiNetwork, url: string | null) {
  return save(network, url, electrumCache, '_ELECTRUM');
}

// Kick off the first read at module import. Until it resolves no wallet
// keeps a backend (AbstractNeuraiWallet.getBackend refuses), and the unlock
// waits for it, so a saved override is never bypassed by the default node.
loadOverrides().catch(() => {
  // A caller will retry before any wallet connects.
});
