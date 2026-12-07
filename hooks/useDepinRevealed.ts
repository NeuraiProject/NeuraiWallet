/**
 * Whether a wallet's DePIN address has published its key — gates the DePIN
 * badge on the wallet card. See blue_modules/neurai/depinRevealed for the
 * cache; this hook only supplies the address for the unsettled case, deriving
 * it once per wallet and off the render path, the way the chat itself does.
 *
 * Hardware wallets keep their key on the device, so their address cannot be
 * derived here: their badge appears once the chat has been opened with the
 * device and settled the answer.
 */
import { useEffect, useState } from 'react';

import { getDepinRpcConfig } from '../blue_modules/neurai';
import { deriveDepinChatIdentity, isDepinChatSupportedNetwork } from '../blue_modules/neurai/depinChatIdentity';
import { pinnedPoolMode, type DepinPoolMode } from '../blue_modules/neurai/depinPool';
import { ensureRevealed, isKnownRevealed, subscribeRevealed } from '../blue_modules/neurai/depinRevealed';
import { isNeuraiWallet } from '../class/wallets/is-neurai-wallet';
import { NeuraiHardwareWallet } from '../class/wallets/neurai-hardware-wallet';
import type { TWallet } from '../class/wallets/types';

/** Address per wallet id, derived at most once per app session. */
const addresses = new Map<string, string | null>();

/** Same cadence as the chat's own pubkey poll; only runs while unrevealed. */
const RECHECK_MS = 60_000;

/**
 * Wait before the first check. InteractionManager no longer waits for anything
 * (RN 0.85 made it a setImmediate), so "after interactions" meant "during the
 * launch", while the user's first taps compete with the key derivation.
 */
const FIRST_CHECK_DELAY_MS = 3_000;

function depinAddressFor(wallet: TWallet): string | null {
  const id = wallet.getID();
  if (addresses.has(id)) return addresses.get(id) ?? null;
  let address: string | null = null;
  if (isNeuraiWallet(wallet) && wallet.type !== NeuraiHardwareWallet.type && isDepinChatSupportedNetwork(wallet.network) && wallet.secret) {
    try {
      address = deriveDepinChatIdentity({ network: wallet.network, mnemonic: wallet.secret, passphrase: wallet.passphrase ?? '' }).address;
    } catch (error) {
      console.debug('[useDepinRevealed] could not derive DePIN address', error);
    }
  }
  addresses.set(id, address);
  return address;
}

/**
 * The mode the badge asks about: the pinned pool's, once the chat has met it.
 * Before that, PQ wallets can only use a PQ pool, and the rest keep the
 * classic answer they always had.
 */
function fallbackMode(wallet: TWallet | null): DepinPoolMode {
  return wallet && isNeuraiWallet(wallet) && wallet.network === 'xna-pq-test' ? 'pq' : 'classic';
}

export function useDepinRevealed(params: { enabled: boolean; wallet: TWallet | null }): boolean {
  const { enabled, wallet } = params;
  const walletID = wallet?.getID() ?? '';
  const [revealedState, setRevealedState] = useState(() => (walletID ? isKnownRevealed(walletID, fallbackMode(wallet)) : false));

  useEffect(() => {
    if (!enabled || !wallet || !isNeuraiWallet(wallet)) {
      setRevealedState(false);
      return;
    }
    const id = wallet.getID();
    const network = wallet.getNeuraiNetwork();
    let cancelled = false;
    let interval: ReturnType<typeof setInterval> | undefined;
    let mode = fallbackMode(wallet);

    const sync = () => {
      if (!cancelled) setRevealedState(isKnownRevealed(id, mode));
    };
    // The pin is one storage read: the badge follows the pool's mode at once.
    const resolveMode = () =>
      pinnedPoolMode(network, getDepinRpcConfig(network).url)
        .catch(() => null)
        .then(pinned => {
          mode = pinned ?? fallbackMode(wallet);
          sync();
        });
    const tick = () =>
      resolveMode().then(() => {
        // Settled already (by the chat, or a previous tick): nothing to derive.
        if (cancelled || isKnownRevealed(id, mode)) return sync();
        return ensureRevealed(id, depinAddressFor(wallet), network, mode).then(sync);
      });

    sync();
    resolveMode();
    // Key derivation is the expensive part: keep it out of the launch.
    const timer = setTimeout(() => {
      if (cancelled) return;
      tick();
      if (!isKnownRevealed(id, mode)) interval = setInterval(tick, RECHECK_MS);
    }, FIRST_CHECK_DELAY_MS);
    // The chat settles the answer too (and is the only path for hardware
    // wallets); reflect it without waiting for the next tick.
    const unsubscribe = subscribeRevealed(sync);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (interval) clearInterval(interval);
      unsubscribe();
    };
  }, [enabled, wallet]);

  return revealedState;
}

export default useDepinRevealed;
