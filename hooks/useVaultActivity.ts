import { useEffect, useState } from 'react';
import { useIsFocused } from '@react-navigation/native';
import type { NeuraiBackend } from '../blue_modules/neurai/NeuraiBackend';
import type { TWallet } from '../class/wallets/types';
import { parseVault } from '../blue_modules/neurai/multivault/policy';
import { type BallotInbox, scanBallots } from '../blue_modules/neurai/multivault/ballots';
import { connectVault } from '../blue_modules/neurai/multivault/chain';
import { parseVerboseTransaction, type TxDetails } from '../blue_modules/neurai/transactionDetails';
import { paymentBalances } from '../blue_modules/neurai/multivault/records';
import useAppState from './useAppState';

interface ActivityOptions {
  enabled: boolean;
  addresses?: string[];
  openCode?: string;
  txid?: string;
}

async function fetchTransaction(backend: NeuraiBackend, txid: string) {
  const raw = await backend.rpc<{ txid: string }>('getrawtransaction', [txid, true]);
  return raw?.txid === txid ? parseVerboseTransaction(raw) : null;
}

// Share one chain-tip subscription and testnet check per wallet. Looking up
// payment balances doesn't require disclosing any roles to Wallet Services.
export function useVaultActivity(wallet: TWallet, { enabled, addresses, openCode, txid }: ActivityOptions) {
  const focused = useIsFocused();
  const { currentAppState } = useAppState();
  const active = enabled && focused && currentAppState !== 'background' && currentAppState !== 'inactive';
  const payments = addresses?.join('\n');
  // Only watch roles with explicit permission outside the open vault.
  const codes =
    openCode ??
    wallet.multiVaults
      ?.filter(r => r?.watchVotes && !r.formation)
      .map(r => r.code)
      .join('\n');
  const [balances, setBalances] = useState<Map<string, bigint> | null>();
  const [results, setResults] = useState<Map<string, BallotInbox>>(() => new Map());
  const [transaction, setTransaction] = useState<{ id: string; details: TxDetails | null }>();
  const [failed, fail] = useState(false);
  const [retry, refresh] = useState(0);
  useEffect(() => {
    if (!active || !(codes || payments || txid) || !wallet.canUseMultiVault()) return;
    setBalances(undefined);
    setResults(new Map());
    fail(false);
    let live = true;
    let busy = false;
    let queued = false;
    let unsubscribe: (() => void) | undefined;
    const sync = async () => {
      if (!live) return;
      if (busy) {
        queued = true;
        return;
      }
      busy = true;
      let checkedPayments = false;
      let loadingDetails: Promise<void> | undefined;
      try {
        const backend = wallet.getBackend();
        if (!unsubscribe) unsubscribe = backend?.onChainTip?.(sync);
        const chain = await connectVault(backend);
        if (!live) return;
        // Only a single open vault supplies a txid. Share the verified testnet
        // connection and tip refresh without delaying the proposal scan.
        if (txid) {
          loadingDetails = fetchTransaction(backend, txid)
            .catch(() => null)
            .then(details => {
              if (live) setTransaction({ id: txid, details });
            });
        }
        if (payments) {
          const amounts = await paymentBalances(chain, payments.split('\n')).catch(() => null);
          checkedPayments = true;
          if (live) setBalances(amounts);
        }
        if (!codes || !live) return;
        await wallet.getAddressesAsync();
        const next = new Map<string, BallotInbox>();
        let incomplete = false;
        for (const code of codes.split('\n')) {
          if (!live) return;
          try {
            next.set(code, await scanBallots(chain, parseVault(code)));
          } catch {
            incomplete = true;
          }
        }
        if (live) {
          setResults(next);
          fail(incomplete);
        }
      } catch {
        if (live) {
          fail(true);
          setResults(new Map());
          if (txid && !loadingDetails) setTransaction({ id: txid, details: null });
          if (payments && !checkedPayments) setBalances(null);
        }
      } finally {
        await loadingDetails;
        busy = false;
        if (live && queued) {
          queued = false;
          sync();
        }
      }
    };
    sync();
    return () => {
      live = false;
      unsubscribe?.();
    };
  }, [active, codes, payments, wallet, retry, txid]);
  const details = transaction && transaction.id === txid ? transaction.details : undefined;
  return { balances, results, details, failed, refresh: () => refresh(n => n + 1) };
}
