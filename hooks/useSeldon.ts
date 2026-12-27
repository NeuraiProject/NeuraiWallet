import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { isSeldonAddress, type Balance, type Receipt, type Tip } from '@neuraiproject/neurai-privacy';
import { bip39Seed } from '../blue_modules/neurai/depinMsg';
import { SeldonChain } from '../blue_modules/neurai/privacy/chain';
import { PendingPayment } from '../blue_modules/neurai/privacy/pending';
import { privacyTxKind, tagPrivacyTxs } from '../blue_modules/neurai/privacy/txTags';
import {
  confirmedFunding,
  prepareDeposit,
  preparePayment,
  SELDON_POOL_ID,
  supportsSeldon,
  type Payment,
  type PrivacyWallet,
} from '../blue_modules/neurai/privacy/wallet';
import { usePrivacyHost } from '../components/privacy/PrivacyHost';
import loc from '../loc';
import { useStorage } from './context/useStorage';

type Session = { chain: SeldonChain; store: PendingPayment; id: string; backend: ReturnType<PrivacyWallet['getBackend']> };
type Snapshot = { tip: Tip; balance: Balance; receipts: Receipt[] };
type Progress = 'checking' | 'waiting' | 'missing' | 'offline' | 'building' | 'unavailable' | 'failed' | 'otherAccount';

function tagTransparent(id: string, payment: Payment) {
  if (payment.action !== 'send') tagPrivacyTxs(id, [[payment.txid, privacyTxKind(payment.action)]]);
}

/** A session belongs to one wallet, backend and selected account. Closing the
 * screen tears down the worker, cancels remaining RPC steps and clears keys. */
export function useSeldon(wallet: PrivacyWallet, account: number) {
  const host = usePrivacyHost();
  const { saveToDisk } = useStorage();
  const session = useRef<Session | null>(null);
  const running = useRef(false);
  const [phase, setPhase] = useState('');
  const [error, setError] = useState('');
  const [address, setAddress] = useState('');
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [preview, setPreview] = useState<Payment | null>(null);
  const [pending, setPending] = useState<Payment | null>(null);
  const [progress, setProgress] = useState<Progress>('checking');
  const [completed, setCompleted] = useState<Payment | null>(null);

  const run = useCallback(async (label: string, failure: string, job: (s: Session) => Promise<void>) => {
    const current = session.current;
    if (!current || running.current) return;
    running.current = true;
    setError('');
    setPhase(label);
    try {
      await job(current);
    } catch {
      if (session.current === current) setError(failure);
    } finally {
      if (session.current === current) {
        running.current = false;
        setPhase('');
      }
    }
  }, []);

  const reconcile = useCallback(
    async (s: Session, waiting: Payment, { tip, receipts }: Snapshot) => {
      const status = await s.chain.paymentStatus(waiting.txid, tip).catch(() => 'offline' as const);
      if (session.current !== s) return;
      if (status !== 'mined') {
        setProgress(status);
        return;
      }
      if (
        waiting.action === 'deposit' &&
        waiting.account === account &&
        !receipts.some(r => r.txid === waiting.txid && r.amount === waiting.amount)
      ) {
        // Never announce a credited deposit before the local scanner sees it.
        setProgress('checking');
        return;
      }
      tagTransparent(s.id, waiting);
      if (waiting.action === 'funding' && waiting.deposit) {
        if (
          waiting.account !== account ||
          wallet.walletKind === 'legacy' ||
          !(await wallet.listOwnAddresses()).includes(waiting.destination)
        ) {
          setProgress('otherAccount');
          return;
        }
        const funding = await confirmedFunding(wallet, s.chain.rpc, waiting).catch(() => undefined);
        if (session.current !== s) return;
        if (!funding) {
          setProgress(funding === null ? 'unavailable' : 'offline');
          return;
        }
        setProgress('building');
        setPhase(loc.privacy.proving);
        try {
          const { amount, fee } = waiting.deposit;
          const draft = await prepareDeposit(wallet, host, funding, account, amount, fee);
          if (session.current !== s) return;
          setPreview({ ...draft, funding: { txid: waiting.txid, vout: funding.vout } });
          setPending(null);
        } catch {
          if (session.current === s) setProgress('failed');
        }
        return;
      }
      await s.store.clear(waiting.txid);
      if (session.current !== s) return;
      setPending(null);
      if (waiting.action === 'deposit' && waiting.account === account) setCompleted(waiting);
    },
    [account, host, wallet],
  );

  const scan = useCallback(
    async (s: Session) => {
      setSnapshot(null);
      setPhase(loc.privacy.scanning);
      try {
        const waiting = await s.store.load();
        if (session.current !== s) return;
        setPending(waiting);
        // A new block can arrive during the initial download. Replay once
        // from the rechecked public cache, without relaxing the tip check.
        const tip = await host.call('sync').catch(async reason => {
          if (session.current !== s) throw reason;
          if (!s.chain.moved) {
            await s.chain.discardPages();
            throw reason;
          }
          return host.call('sync');
        });
        const balance = await host.call('balance', account);
        const receipts: Receipt[] = [];
        for (let skip = 0; ; skip += 100) {
          const page = await host.call('transactions', skip);
          receipts.push(...page.filter(r => r.account === account));
          if (page.length < 100) break;
        }
        if (session.current !== s) return;
        const synced = { tip, balance, receipts };
        setSnapshot(synced);
        // The home tile is always for the default account.
        if (account === 0 && wallet.notePrivacyPoolBalance(SELDON_POOL_ID, balance.confirmed, tip.height)) saveToDisk().catch(() => {});
        if (waiting) await reconcile(s, waiting, synced);
      } catch (e) {
        if (session.current === s) setProgress('offline');
        if (session.current === s && account === 0) {
          wallet.invalidatePrivacyBalance();
          saveToDisk().catch(() => {});
        }
        throw e;
      }
    },
    [account, host, wallet, saveToDisk, reconcile],
  );

  const open = useRef<() => void>(() => {});
  open.current = () => {
    if (!supportsSeldon(wallet) || wallet.getBackend().kind === 'electrum') {
      setError(loc.privacy.service_required);
      return;
    }
    const backend = wallet.getBackend();
    const id = wallet.getID();
    const chain = new SeldonChain(
      (method, params) => {
        if (wallet.getBackend() !== backend || wallet.getID() !== id) throw new Error('Wallet changed');
        return backend.rpc(method, params);
      },
      (height, target) => setPhase(`${loc.privacy.scanning} · ${height} / ${target}`),
      backend,
      AsyncStorage,
    );
    const seed = bip39Seed(wallet.secret, wallet.passphrase);
    try {
      session.current = { chain, store: new PendingPayment(seed), id, backend };
      run(loc.privacy.opening, loc.privacy.scan_failed, async s => {
        await host.open(seed, account + 1, chain.read);
        const own = await host.call('address', account);
        if (!isSeldonAddress(own) || session.current !== s) throw new Error('Invalid Seldon account');
        setAddress(own);
        await scan(s);
      });
    } finally {
      seed.fill(0);
    }
  };

  useEffect(() => {
    try {
      open.current();
    } catch {
      setError(loc.privacy.scan_failed);
    }
    return () => {
      session.current?.chain.close();
      session.current?.store.close();
      session.current = null;
    };
  }, []);

  const refresh = () => run(loc.privacy.scanning, loc.privacy.scan_failed, scan);

  // Listen for a new block, with a timer for RPC, interrupted sockets and
  // delayed indexes. Never replay the whole chain for a mempool check.
  const checkPending = useEffectEvent(async (s: Session, txid: string, cancelled: () => boolean) => {
    if (running.current || session.current !== s || pending?.txid !== txid) return;
    const status = await s.chain.paymentStatus(txid).catch(() => 'offline' as const);
    if (cancelled() || running.current || session.current !== s) return;
    if (status === 'mined' && progress === 'unavailable' && pending.action === 'funding') {
      // The address index may lag or the output may have been spent elsewhere.
      // Avoid replaying every block while the coin remains unavailable.
      const coin = await confirmedFunding(wallet, s.chain.rpc, pending).catch(() => null);
      if (!coin || cancelled() || running.current || session.current !== s) return;
    }
    if (status === 'mined' || (!snapshot && status !== 'offline')) await refresh();
    else setProgress(status);
  });
  const watchId = progress === 'failed' || progress === 'otherAccount' ? undefined : pending?.txid;
  useEffect(() => {
    const s = session.current;
    if (!watchId || !s || phase) return;
    let stopped = false;
    let checking = false;
    const check = async () => {
      if (stopped || checking) return;
      checking = true;
      try {
        await checkPending(s, watchId, () => stopped);
      } finally {
        checking = false;
      }
    };
    const unsubscribe = s.backend.onChainTip?.(check);
    const timer = setInterval(check, 15000);
    return () => {
      stopped = true;
      clearInterval(timer);
      unsubscribe?.();
    };
  }, [watchId, phase]);

  const prepare = (request: Omit<Parameters<typeof preparePayment>[3], 'account'>) =>
    run(loc.privacy.proving, loc.privacy.prepare_failed, async s => {
      if (!snapshot || preview || pending || (await s.store.load())) throw new Error('Unavailable');
      await s.chain.checkNetwork();
      await s.chain.checkBranch(snapshot.tip);
      const payment = await preparePayment(wallet, host, s.chain.rpc, { ...request, account });
      if (session.current === s) setPreview(payment);
    });

  const publish = (authorize: () => Promise<boolean>) =>
    run(loc.privacy.publishing, loc.privacy.publish_failed, async s => {
      const payment = pending ?? preview;
      if (!payment || !snapshot || session.current !== s) return;
      if (pending && progress !== 'missing') return;
      if (!(await authorize())) return;
      if (session.current !== s) return;
      if (!pending && payment.funding) {
        const original = await s.store.load();
        if (original?.txid !== payment.funding.txid) throw new Error('Funding changed');
        try {
          await s.chain.checkBranch(snapshot.tip);
          const coin = await confirmedFunding(wallet, s.chain.rpc, original);
          if (coin?.vout !== payment.funding.vout) {
            setPreview(null);
            setPending(original);
            setProgress('unavailable');
            return;
          }
        } catch {
          if (session.current !== s) return;
          setPreview(null);
          setPending(original);
          setProgress('offline');
          return;
        }
      } else await s.chain.checkBranch(snapshot.tip);
      // Even testmempoolaccept sends the complete, signed transaction to a node.
      await s.store.save(payment);
      if (session.current !== s) return;
      setPending(payment);
      setPreview(null);
      setProgress('checking');
      try {
        await s.chain.admit(payment);
        await s.chain.broadcast(payment);
      } catch (e) {
        const status = await s.chain.paymentStatus(payment.txid).catch(() => 'offline' as const);
        if (session.current === s) setProgress(status === 'mined' ? 'waiting' : status);
        if (status === 'waiting' || status === 'mined') return;
        throw e;
      }
      setProgress('waiting');
      tagTransparent(s.id, payment);
    });

  const stopDeposit = () =>
    run(loc.privacy.cancel, loc.privacy.cannot_forget, async s => {
      const txid = preview?.funding?.txid ?? (pending?.action === 'funding' ? pending.txid : undefined);
      if (!txid || !snapshot || (await s.chain.paymentStatus(txid)) !== 'mined') throw new Error('Funding not confirmed');
      await s.store.clear(txid);
      if (session.current !== s) return;
      setPreview(null);
      setPending(null);
    });

  const forget = (onDone: () => void) =>
    run(loc.privacy.refresh, loc.privacy.cannot_forget, async s => {
      if (!pending) return;
      await s.chain.requireAbsent(pending.txid);
      await s.store.clear(pending.txid);
      if (session.current === s) onDone();
    });

  return {
    host,
    account,
    address,
    snapshot,
    phase,
    busy: !!phase,
    error,
    preview,
    pending,
    progress,
    completed,
    finish: () => setCompleted(null),
    stopDeposit,
    refresh,
    run,
    prepare,
    publish,
    forget,
  };
}

export type SeldonWallet = ReturnType<typeof useSeldon>;
