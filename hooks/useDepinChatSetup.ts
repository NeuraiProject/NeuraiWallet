import { useCallback, useEffect, useMemo, useState } from 'react';
import { InteractionManager } from 'react-native';

import {
  getDepinRpcBackend,
  getDepinRpcConfig,
  loadDepinRpcOverrides,
  type NeuraiBackend,
  type NeuraiNetwork,
} from '../blue_modules/neurai';
import {
  DepinPoolPinMismatchError,
  getVerifiedPool,
  poolModeOf,
  poolRootOf,
  trustNewPool,
  type DepinPoolMode,
} from '../blue_modules/neurai/depinPool';
import type { DepinChatIdentity } from '../blue_modules/neurai/depinChatIdentity';
import type { NeuraiESP32 } from '@neuraiproject/neurai-sign-esp32/react-native';

import { chatReceiveKeyOf } from '../blue_modules/neurai/depinChatSigner';
import type { DepinServerInfo } from '../components/depinChat/types';
import { ONE_COIN, PUBKEY_POLL_MS } from '../components/depinChat/constants';
import { normalizeAmount, parseKemRegistration, parseRevealed } from '../components/depinChat/utils';

export type DepinRpc = <T = unknown>(method: string, params: unknown[]) => Promise<T>;

interface UseDepinChatSetupParams {
  /**
   * Cached on-chain fact per pool mode: the key is already published (revealed
   * pubkey in the classic mode, registered reception key in the PQ mode), so
   * the poll can be skipped once the mode is known.
   */
  isKnownRegistered?: (mode: DepinPoolMode) => boolean;
  identity: DepinChatIdentity | null;
  network: NeuraiNetwork;
  supported: boolean;
  /** Connected device of a hardware wallet: it holds the reception key the PQ mode registers. */
  device?: NeuraiESP32 | null;
  /** Not on screen (another section of the home, or another screen): the tokens are not read. */
  paused?: boolean;
}

/** While the section is on screen, the tokens are read again at most this often if no block news arrive. */
const ASSETS_POLL_MS = 60_000;
/** While the address still waits for the funds of its reveal, its balance is read again this often. */
const BALANCE_POLL_MS = 15_000;

/**
 * Why this identity cannot use the pool at all, whatever it publishes: a PQ
 * address in a classic pool. (A hardware wallet takes part in both modes.)
 */
export type DepinModeConflict = 'classic_rejects_pq' | null;

export function modeConflict(identity: DepinChatIdentity | null, mode: DepinPoolMode | null): DepinModeConflict {
  if (!identity || !mode) return null;
  if (mode === 'classic' && identity.family === 'pq') return 'classic_rejects_pq';
  return null;
}

/** Provides the RPC-backed state needed before a token conversation is opened. */
const useDepinChatSetup = ({ identity, network, supported, isKnownRegistered, paused = false, device = null }: UseDepinChatSetupParams) => {
  // Every access asks for the backend in force now: `getDepinRpcBackend` keeps
  // one connection per network and URL, and refuses while DePIN is suspended.
  // Keeping a reference here let a balance read reach the previous server
  // after the user changed it (third review).
  const getBackend = useCallback((): NeuraiBackend => getDepinRpcBackend(network), [network]);
  const rpc = useMemo<DepinRpc | null>(() => {
    if (!supported) return null;
    return async <T = unknown>(method: string, params: unknown[]): Promise<T> => {
      await loadDepinRpcOverrides();
      return getBackend().rpc<T>(method, params);
    };
  }, [getBackend, supported]);
  const [chatAssets, setChatAssets] = useState<Record<string, number>>({});
  const [loadingAssets, setLoadingAssets] = useState(false);
  const [serverInfo, setServerInfo] = useState<DepinServerInfo | null>(null);
  /** The verified pool's mode; null until the pool has answered. */
  const [poolMode, setPoolMode] = useState<DepinPoolMode | null>(null);
  /**
   * How the pool identity came to be trusted, for the UI to surface.
   * `firstContact` means it was accepted on trust (TOFU) and the fingerprint
   * is worth showing; `error` means nothing was verified and no pool data
   * should be displayed.
   */
  const [poolTrust, setPoolTrust] = useState<{
    firstContact: boolean;
    fingerprint: string | null;
    error: Error | null;
  }>({ firstContact: false, fingerprint: null, error: null });
  /** The server no longer matches its pin: only the user may accept what it presents now. */
  const [pinChange, setPinChange] = useState<DepinPoolPinMismatchError | null>(null);
  /**
   * The key others encrypt to is on the chain: the revealed public key in a
   * classic pool, this wallet's registered reception key in a PQ pool. Null
   * while unknown.
   */
  const [registered, setRegistered] = useState<boolean | null>(null);
  /** PQ mode: the address registered another reception key first, and keeps it for life. */
  const [kemMismatch, setKemMismatch] = useState(false);
  const [depinBalance, setDepinBalance] = useState<number | null>(null);
  const [depinIncoming, setDepinIncoming] = useState(0);
  const conflict = modeConflict(identity, poolMode);

  const refreshServerInfo = useCallback(() => {
    if (!rpc) return Promise.resolve();
    // `depingetmsginfo` is signed by the pool, and `getVerifiedPool` pins the
    // pool's key (classic) or address (PQ), so a substituted identity, or a
    // switch of mode, is refused instead of silently adopted.
    //
    // On failure the state is deliberately CLEARED rather than left stale: an
    // unverified answer must not keep driving the UI.
    return getVerifiedPool({ call: rpc, network, url: getDepinRpcConfig(network).url })
      .then(pool => {
        const mode = poolModeOf(pool);
        setServerInfo({ ...(pool.info as unknown as DepinServerInfo), token: poolRootOf(pool), mode });
        setPoolMode(mode);
        setPinChange(null);
        setPoolTrust({ firstContact: pool.firstContact, fingerprint: pool.fingerprint, error: null });
      })
      .catch(error => {
        console.debug('DePINChat: verified depingetmsginfo failed', error);
        setServerInfo(null);
        setPinChange(error instanceof DepinPoolPinMismatchError ? error : null);
        setPoolTrust({ firstContact: false, fingerprint: null, error: error as Error });
      });
  }, [rpc, network]);

  /**
   * Adopts the identity the server presents now: the user saw both
   * fingerprints and accepted. Exactly the pin that was shown is stored.
   */
  const acceptPinChange = useCallback(async () => {
    const seen = pinChange?.seenPin;
    if (!seen) return;
    await trustNewPool(seen);
    setPinChange(null);
    await refreshServerInfo();
  }, [pinChange, refreshServerInfo]);

  // A new mode (first answer, or an accepted change) starts the key check over.
  useEffect(() => {
    setKemMismatch(false);
    setRegistered(poolMode && isKnownRegistered?.(poolMode) ? true : null);
    // `isKnownRegistered` only reads a settled cache; the mode drives this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [poolMode, identity]);

  const loadAssets = useCallback(async () => {
    if (!rpc || !identity) return;
    setLoadingAssets(true);
    refreshServerInfo();
    try {
      const balances = (await rpc('listassetbalancesbyaddress', [identity.address])) as Record<string, unknown> | null;
      const assets: Record<string, number> = {};
      if (balances && typeof balances === 'object') {
        for (const name of Object.keys(balances)) {
          if (!name.startsWith('&')) continue;
          const amount = normalizeAmount(balances[name]);
          if (amount > 0) assets[name] = amount;
        }
      }
      setChatAssets(assets);
    } catch (error) {
      console.debug('DePINChat: listassetbalancesbyaddress failed', error);
    } finally {
      setLoadingAssets(false);
    }
  }, [identity, refreshServerInfo, rpc]);

  // The tokens are read each time the section comes on screen (it stays mounted
  // behind the home's other sections, so focus alone would read them once), and
  // again on every new block while it is there: a token just received shows up
  // once it is confirmed, without leaving and coming back.
  useEffect(() => {
    if (paused || !rpc || !identity) return;
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    const task = InteractionManager.runAfterInteractions(() => {
      loadAssets().then(() => {
        if (cancelled) return;
        const backend = getBackend() as { onChainTip?: (listener: (height: number) => void) => () => void };
        unsubscribe = backend.onChainTip?.(() => loadAssets());
      });
    });
    const poll = setInterval(loadAssets, ASSETS_POLL_MS);
    return () => {
      cancelled = true;
      task.cancel();
      clearInterval(poll);
      unsubscribe?.();
    };
  }, [paused, rpc, identity, loadAssets, getBackend]);

  // Is the key others encrypt to on the chain? `getpubkey` answers both: the
  // revealed public key (classic) and the registered reception keys (PQ).
  useEffect(() => {
    if (!rpc || !identity || !poolMode || conflict || registered === true || kemMismatch) return;
    let cancelled = false;
    const checkOnce = async () => {
      try {
        const response = await rpc('getpubkey', [identity.address]);
        if (cancelled) return;
        if (poolMode === 'classic') {
          setRegistered(parseRevealed(response));
          return;
        }
        // A hardware wallet's key is on the device: reading it once may ask the owner to approve.
        const state = parseKemRegistration(response, await chatReceiveKeyOf(identity, network, device));
        if (cancelled) return;
        setKemMismatch(state === 'mismatch');
        setRegistered(state === 'confirmed' ? true : state === null ? null : false);
      } catch {
        if (!cancelled) setRegistered(null);
      }
    };
    checkOnce();
    const interval = setInterval(checkOnce, PUBKEY_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [identity, registered, kemMismatch, rpc, poolMode, conflict, network, device]);

  // The DePIN address's confirmed XNA, which the reveal or registration spends,
  // and the XNA on its way to it in the mempool, which it can spend once confirmed.
  const loadBalance = useCallback(async () => {
    if (!identity) return;
    try {
      const backend = getBackend();
      const [utxos, mempool] = await Promise.all([
        backend.getUtxos([identity.address]),
        backend.getMempool([identity.address]).catch(() => []),
      ]);
      const isXna = (assetName?: string) => !assetName || assetName === 'XNA';
      const confirmed = (utxos ?? []).filter(utxo => isXna(utxo.assetName)).reduce((sum, utxo) => sum + BigInt(utxo.satoshis), 0n);
      const pending = (mempool ?? []).filter(entry => isXna(entry.assetName)).reduce((sum, entry) => sum + BigInt(entry.satoshis), 0n);
      setDepinBalance(Number(confirmed) / ONE_COIN);
      setDepinIncoming(pending > 0n ? Number(pending) / ONE_COIN : 0);
    } catch (error) {
      console.debug('DePINChat: failed to load chat address balance', error);
      setDepinBalance(null);
      setDepinIncoming(0);
    }
  }, [getBackend, identity]);

  // Until the key is published, the balance is read when the section shows,
  // on every new block and every few seconds: the funds sent for it show up
  // (from the mempool) without leaving the section and coming back.
  useEffect(() => {
    if (paused || !identity || registered !== false || kemMismatch || !rpc) return;
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    loadBalance().then(() => {
      if (cancelled) return;
      const backend = getBackend() as { onChainTip?: (listener: (height: number) => void) => () => void };
      unsubscribe = backend.onChainTip?.(() => loadBalance());
    });
    const poll = setInterval(loadBalance, BALANCE_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(poll);
      unsubscribe?.();
    };
  }, [paused, identity, registered, kemMismatch, rpc, loadBalance, getBackend]);

  return {
    acceptPinChange,
    chatAssets,
    conflict,
    depinBalance,
    depinIncoming,
    getBackend,
    kemMismatch,
    loadingAssets,
    pinChange,
    poolMode,
    poolTrust,
    registered,
    refreshServerInfo,
    rpc,
    serverInfo,
  };
};

export default useDepinChatSetup;
