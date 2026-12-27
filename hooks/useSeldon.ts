import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useRef, useState } from 'react';
import { isSeldonAddress, type Balance, type Receipt, type Tip } from '@neuraiproject/neurai-privacy';
import { bip39Seed } from '../blue_modules/neurai/depinMsg';
import { SeldonChain } from '../blue_modules/neurai/privacy/chain';
import { PendingPayment } from '../blue_modules/neurai/privacy/pending';
import { privacyTxKind, tagPrivacyTxs } from '../blue_modules/neurai/privacy/txTags';
import { preparePayment, SELDON_POOL_ID, supportsSeldon, type Payment, type PrivacyWallet } from '../blue_modules/neurai/privacy/wallet';
import { usePrivacyHost } from '../components/privacy/PrivacyHost';
import loc from '../loc';
import { useStorage } from './context/useStorage';

type Session = { chain: SeldonChain; store: PendingPayment; id: string };
type Snapshot = { tip: Tip; balance: Balance; receipts: Receipt[] };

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
  const [funded, setFunded] = useState<Payment['deposit']>();
  const [sent, setSent] = useState(false);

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
        if (waiting && (await s.chain.confirmed(waiting, tip))) {
          await s.store.clear(waiting.txid);
          if (session.current !== s) return;
          tagTransparent(s.id, waiting);
          setFunded(waiting.account === account ? waiting.deposit : undefined);
          setPending(null);
          setSent(false);
        }
        if (session.current !== s) return;
        setSnapshot({ tip, balance, receipts });
        // The home tile is always for the default account.
        if (account === 0 && wallet.notePrivacyPoolBalance(SELDON_POOL_ID, balance.confirmed, tip.height)) saveToDisk().catch(() => {});
      } catch (e) {
        if (session.current === s && account === 0) {
          wallet.invalidatePrivacyBalance();
          saveToDisk().catch(() => {});
        }
        throw e;
      }
    },
    [account, host, wallet, saveToDisk],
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
      session.current = { chain, store: new PendingPayment(seed), id };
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
  const prepare = (request: Omit<Parameters<typeof preparePayment>[3], 'account'>) =>
    run(loc.privacy.proving, loc.privacy.prepare_failed, async s => {
      if (!snapshot || preview || pending || (await s.store.load())) throw new Error('Unavailable');
      await s.chain.checkNetwork();
      await s.chain.checkBranch(snapshot.tip);
      const payment = await preparePayment(wallet, host, s.chain.rpc, { ...request, account });
      if (session.current === s) setPreview(payment);
    });

  const publish = () =>
    run(loc.privacy.publishing, loc.privacy.publish_failed, async s => {
      const payment = pending ?? preview;
      if (!payment || !snapshot || session.current !== s) return;
      await s.chain.checkBranch(snapshot.tip);
      // Even testmempoolaccept sends the complete, signed transaction to a node.
      await s.store.save(payment);
      if (session.current !== s) return;
      setPending(payment);
      setPreview(null);
      await s.chain.admit(payment);
      await s.chain.broadcast(payment);
      setSent(true);
      tagTransparent(s.id, payment);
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
    funded,
    sent,
    refresh,
    run,
    prepare,
    publish,
    forget,
  };
}

export type SeldonWallet = ReturnType<typeof useSeldon>;
