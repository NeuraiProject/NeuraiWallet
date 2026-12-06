/**
 * Private wallet session of the C7 XNA pool.
 *
 * Port of the web wallet's C6 components: one `C7WorkerClient` per opened
 * private wallet, its proving worker running in the privacy WebView, its
 * encrypted journal and the pool state in a file store, and RPC through the
 * wallet's own service. Every foreground job goes through `run`, which never
 * overlaps with another job or with the background refresh, and an `epoch`
 * token invalidates late replies after a lock or a wallet switch.
 *
 * A scan gives the search for this wallet's notes in older pool history a few
 * seconds at a time: the balance of what is newer shows first, the notes found
 * so far can be paid once the spends are verified, and the background refresh
 * goes on with the search until it is over.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { C7WorkerClient, c7PoolDownloadEstimate, type ReceivingInfo } from '@neuraiproject/neurai-privacy/client';

import { usePrivacyHost } from '../components/privacy/PrivacyHost';
import presentAlert from '../components/Alert';
import { C6ArtifactStore } from '../blue_modules/neurai/privacy/artifacts';
import type { C6Runtime } from '../blue_modules/neurai/privacy/deployment';
import { shortStage, type StageLabels } from '../blue_modules/neurai/privacy/stages';
import { FileCasStore } from '../blue_modules/neurai/privacy/store';
import { privacyTxKind, tagPrivacyTxs } from '../blue_modules/neurai/privacy/txTags';
import { c6BlockedReason, c6Family, createPrivacyRpc, type PoolRpc, type PrivacyWallet } from '../blue_modules/neurai/privacy/wallet';
import type { PrivacyBirth } from '../class/wallets/abstract-neurai-wallet';
import { useC6BackgroundSync } from './useC6BackgroundSync';
import { useStorage } from './context/useStorage';
import loc from '../loc';

export type C6Note = { cm: string; amountAtomic: string; spendable: boolean; reserved: boolean };
/**
 * The three states of a scan: the notes are found from block `detectedFrom`
 * on (it goes down to the birth of the pool, or of the words, as the search
 * goes on); the spends of the pool are verified at the tip, so the balance is
 * no longer provisional; and the wallet is ready to pay.
 */
export type C6ScanStatus = { detectedFrom: number; detectionComplete: boolean; spendsVerified: boolean; readyToPay: boolean };
export type C6Summary = {
  /** The operation history is open on this device. */
  historyReady?: boolean;
  status?: C6ScanStatus;
  tip?: { height: number; hash: string };
  balanceAtomic: string;
  spendableAtomic: string;
  reserveAtomic?: string;
  notes: C6Note[];
};
export type C6Operation = {
  id: string;
  action: string;
  phase: string;
  outcome: string | null;
  txid: string | null;
  /** Transaction that carried the operation on chain, once confirmed. */
  confirmedBy?: string | null;
};

/** The C7 journal store, as on the web: keys carry the pool identity. */
let journalStore: FileCasStore | null = null;
const privateJournal = () => (journalStore ??= new FileCasStore('c7-private-journal-v1'));

// The library keeps the C6 wording of this error.
const MISSING_JOURNAL = 'C6 private journal missing';

/** Time each scan gives the search for this wallet's notes in older pool history. */
export const DETECTION_SLICE_MS = 4_000;
/** A first reading of the pool that downloads more than this is announced first. */
const LARGE_DOWNLOAD_BYTES = 20_000_000;

const stageLabels = (): StageLabels => ({
  syncing: loc.privacy.stage_syncing,
  recovering: loc.privacy.stage_recovering,
  verifyingChain: loc.privacy.stage_verifying_chain,
  synced: loc.privacy.stage_synced,
  saving: loc.privacy.stage_saving,
  loading: loc.privacy.stage_loading,
  witness: loc.privacy.stage_witness,
  proving: loc.privacy.stage_proving,
  verifyingProof: loc.privacy.stage_verifying_proof,
  history: loc.privacy.stage_history,
  detecting: loc.privacy.stage_detecting,
  spends: loc.privacy.stage_spends,
  reorganized: loc.privacy.stage_reorganized,
});

/** The birth block of words this app made, while the chain still has it: none of their notes is older. */
async function verifiedBirth(wallet: PrivacyWallet, rpc: PoolRpc): Promise<PrivacyBirth | null> {
  const birth = wallet.getPrivacyBirth();
  if (!birth) return null;
  try {
    return (await rpc('getblockhash', [birth.height])) === birth.hash ? birth : null;
  } catch {
    return null;
  }
}

export function useC6PrivateWallet(wallet: PrivacyWallet | undefined, runtime: C6Runtime, hidden = false) {
  const bridge = usePrivacyHost();
  const artifacts = useMemo(() => new C6ArtifactStore(runtime), [runtime]);
  const family = wallet ? c6Family(wallet) : null;
  const blockedReason = c6BlockedReason(wallet);
  const valid = blockedReason === null && !!family;
  const rpc = useMemo(() => (wallet && valid ? createPrivacyRpc(wallet) : null), [wallet, valid]);

  const [open, setOpen] = useState(false);
  const [historyReady, setHistoryReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [phase, setPhaseState] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState('');
  const [summary, setSummary] = useState<C6Summary | null>(null);
  const [receiving, setReceiving] = useState<ReceivingInfo | null>(null);
  const [operations, setOperations] = useState<C6Operation[]>([]);
  const [saved, setSaved] = useState(false);

  const client = useRef<C7WorkerClient | null>(null);
  const epoch = useRef(0);
  const running = useRef(false);

  const setPhase = useCallback((message: string) => setPhaseState(shortStage(message, stageLabels())), []);

  const live = useCallback((token: number) => {
    if (token !== epoch.current) throw new Error(loc.privacy.error_switched);
  }, []);

  const update = useCallback((messages: any) => {
    if (messages?.scan) {
      setSummary(messages.scan.result);
      setReceiving(messages.scan.addresses);
      if (typeof messages.scan.result?.historyReady === 'boolean') setHistoryReady(messages.scan.result.historyReady);
    }
    if (messages?.identity) setReceiving(messages.identity.addresses);
    if (messages?.addresses) setReceiving(messages.addresses.addresses);
    if (messages?.journal) setOperations(messages.journal.operations);
  }, []);

  // The home shows the last private balance read here, until the pool is read again: only a balance whose spends
  // are verified and whose search for notes is over.
  const { saveToDisk } = useStorage();
  useEffect(() => {
    if (!wallet || !summary) return;
    if (summary.status && !(summary.status.spendsVerified && summary.status.detectionComplete)) return;
    if (wallet.notePrivacyPoolBalance(runtime.id, summary.balanceAtomic, summary.tip?.height ?? 0)) {
      saveToDisk().catch(e => console.debug('[privacy] saving the pool balance failed', e));
    }
  }, [wallet, runtime, summary, saveToDisk]);

  // The transaction list marks the journal's pool transactions.
  const walletId = wallet?.getID() ?? '';
  useEffect(() => {
    tagPrivacyTxs(
      walletId,
      operations.flatMap(op => [
        [op.txid, privacyTxKind(op.action)],
        [op.confirmedBy, privacyTxKind(op.action)],
      ]),
    );
  }, [walletId, operations]);

  /**
   * A private wallet with no history on this device and no notes in the
   * whole pool (an unused one) gets a new history right away, since there is
   * nothing a backup could restore. Only once the search for its notes is over.
   */
  const settleHistory = useCallback(
    async (c: C7WorkerClient, scanned: any, token: number) => {
      const result = scanned?.scan?.result;
      if (!result || result.historyReady !== false || !result.status?.detectionComplete || result.notes?.length) return scanned;
      update(await c.openJournal({ create: true, birth: wallet?.getPrivacyBirth() ?? null }));
      live(token);
      const again = await c.scan({ detectionBudgetMs: DETECTION_SLICE_MS });
      live(token);
      update(again);
      return again;
    },
    [wallet, update, live],
  );

  const sync = useC6BackgroundSync({
    active: open && !!summary?.tip,
    // Not on screen: no scans, so a tap on return never queues behind one.
    paused: busy || hidden,
    tip: summary?.tip,
    searching: !!summary?.status && !summary.status.detectionComplete,
    rpc,
    canStart: () => !running.current && !!client.current,
    scan: async () => {
      const token = epoch.current;
      const c = client.current!;
      const result = await c.scan({ detectionBudgetMs: DETECTION_SLICE_MS });
      live(token);
      return settleHistory(c, result, token);
    },
    apply: update,
  });
  const syncRef = useRef(sync);
  syncRef.current = sync;

  const lock = useCallback(() => {
    epoch.current++;
    running.current = false;
    syncRef.current.reset();
    client.current?.terminate();
    client.current = null;
    setOpen(false);
    setHistoryReady(false);
    setSummary(null);
    setReceiving(null);
    setOperations([]);
    setSaved(false);
    setBusy(false);
    setPhaseState('');
  }, []);

  /** Invalidate late replies and stop the worker (unmount or wallet switch). */
  const release = useCallback(() => {
    epoch.current++;
    client.current?.terminate();
    client.current = null;
  }, []);

  // A different wallet or pool is a different private wallet.
  useEffect(() => {
    lock();
    setError('');
    return release;
  }, [wallet, runtime, lock, release]);

  useEffect(() => {
    if (!busy) return;
    const start = Date.now();
    setElapsed(0);
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy]);

  /** Run one foreground job; errors keep pending reservations and are shown. */
  const run = useCallback(
    async (label: string, job: (token: number) => Promise<void>) => {
      if (running.current) return;
      running.current = true;
      const token = epoch.current;
      setBusy(true);
      setPhaseState(label);
      setError('');
      try {
        if (syncRef.current.isRunning()) setPhaseState(loc.privacy.stage_syncing);
        await syncRef.current.wait();
        live(token);
        await job(token);
        live(token);
      } catch (e) {
        if (token === epoch.current) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (token === epoch.current) {
          running.current = false;
          setBusy(false);
          setPhaseState('');
        }
      }
    },
    [live],
  );

  /**
   * Before the first reading of the pool on this device: false when the user
   * would rather wait. The app cannot tell mobile data from Wi-Fi, so a large
   * download is announced whatever the connection.
   */
  const confirmDownload = useCallback(async (): Promise<boolean> => {
    if (!wallet || !rpc || wallet.getPrivacyPoolBalance(runtime.id) !== null) return true;
    let estimate: { bytes: number } | null = null;
    try {
      const birth = await verifiedBirth(wallet, rpc);
      estimate = await c7PoolDownloadEstimate(rpc, runtime.config.deployment, { birthHeight: birth?.height ?? null });
    } catch {
      return true;
    }
    if (!estimate || estimate.bytes < LARGE_DOWNLOAD_BYTES) return true;
    const size = String(Math.round(estimate.bytes / 1_000_000));
    return new Promise<boolean>(resolve =>
      presentAlert({
        title: loc.privacy.download_title,
        message: String(loc.formatString(loc.privacy.download_text, { size })),
        buttons: [
          { text: loc.privacy.cancel, style: 'cancel', onPress: () => resolve(false) },
          { text: loc.privacy.download_continue, onPress: () => resolve(true) },
        ],
      }),
    );
  }, [wallet, rpc, runtime]);

  /**
   * Derive the private wallet from the words, open its journal and scan.
   * Without a journal on this device the wallet opens read-only; once the
   * search finds no notes at all (an unused private wallet) a new history is
   * created right away, since there is nothing a backup could restore.
   */
  const unlock = useCallback(
    async (options: { create?: boolean; backup?: unknown; zkPassphrase: string }) => {
      if (!wallet || !valid || !family || !rpc) throw new Error(blockedReason ?? loc.privacy.error_unsupported);
      const token = epoch.current;
      client.current?.terminate();
      const worker = bridge.createWorker(runtime.config as unknown as Record<string, unknown>, (path, offset, length) =>
        artifacts.read(path, offset, length, percent => {
          if (token === epoch.current) setPhaseState(`${loc.privacy.stage_downloading} ${percent}%`);
        }),
      );
      const c = new C7WorkerClient({
        worker,
        store: privateJournal(),
        rpc: async (method: string, params?: unknown[]) => {
          live(token);
          const result = await rpc(method, params ?? []);
          live(token);
          return result;
        },
        onStage: (message: string) => {
          if (token === epoch.current && !syncRef.current.isRunning()) setPhase(message);
        },
        // Each balance as soon as it is known: the one read before the spends are verified, then the verified one.
        onScan: reply => {
          if (token === epoch.current) update({ scan: reply });
        },
        onCrash: (e: Error) => {
          if (token === epoch.current) {
            lock();
            setError(e.message);
          }
        },
      });
      client.current = c;
      let opened = false;
      try {
        // Words this app made are not searched for notes before their birth block.
        const birth = await verifiedBirth(wallet, rpc);
        live(token);
        update(
          await c.derive({
            family,
            mnemonic: wallet.secret,
            passphrase: wallet.passphrase ?? '',
            zkPassphrase: options.zkPassphrase,
            birthHeight: birth?.height ?? null,
          }),
        );
        live(token);
        try {
          update(
            await c.openJournal({
              create: !!options.create,
              backup: options.backup,
              ...(options.create ? { birth: wallet.getPrivacyBirth() } : {}),
            }),
          );
          live(token);
          setHistoryReady(true);
          setSaved(!!options.backup);
        } catch (e) {
          if (options.create || options.backup || !(e instanceof Error) || !e.message.startsWith(MISSING_JOURNAL)) throw e;
          live(token);
        }
        opened = true;
        setOpen(true);
        const scanned = await c.scan({ detectionBudgetMs: DETECTION_SLICE_MS });
        live(token);
        update(scanned);
        await settleHistory(c, scanned, token);
      } catch (e) {
        if (!opened) {
          c.terminate();
          if (client.current === c) client.current = null;
        }
        throw e;
      }
    },
    [wallet, valid, family, rpc, blockedReason, bridge, runtime, artifacts, live, update, lock, setPhase, settleHistory],
  );

  const requireClient = useCallback(() => {
    if (!client.current) throw new Error(loc.privacy.error_locked);
    return client.current;
  }, []);

  /**
   * "Search from the start", for words this app made that received payments
   * before it: forgets their birth block here and in the history, and goes on
   * with the search in older pool history.
   */
  const searchAll = useCallback(
    () =>
      run(loc.privacy.searching_all, async token => {
        const c = requireClient();
        await c.forgetBirth();
        live(token);
        if (wallet?.forgetPrivacyBirth()) await saveToDisk();
        update(await c.scan({ detectionBudgetMs: DETECTION_SLICE_MS }));
        live(token);
      }),
    [run, requireClient, live, wallet, saveToDisk, update],
  );

  return {
    // state
    artifacts,
    blockedReason,
    family,
    valid,
    rpc,
    open,
    historyReady,
    busy,
    phase,
    elapsed,
    error,
    summary,
    receiving,
    operations,
    saved,
    sync,
    // helpers
    epoch,
    running,
    live,
    update,
    setError,
    setSaved,
    setBusy,
    setPhase,
    requireClient,
    confirmDownload,
    // actions
    run,
    lock,
    unlock,
    searchAll,
  };
}

export type C6PrivateWallet = ReturnType<typeof useC6PrivateWallet>;
