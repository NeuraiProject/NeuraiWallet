import { useEffect, useState } from 'react';
import { useIsFocused } from '@react-navigation/native';
import type { TWallet } from '../class/wallets/types';
import { parseVault } from '../blue_modules/neurai/multivault/policy';
import { type BallotInbox, scanBallots } from '../blue_modules/neurai/multivault/ballots';
import { connectVault } from '../blue_modules/neurai/multivault/chain';
import { paymentBalances } from '../blue_modules/neurai/multivault/records';
import useAppState from './useAppState';

interface ActivityOptions {
  enabled: boolean;
  addresses?: string[];
  openCode?: string;
}

// Share one chain-tip subscription and testnet check per wallet. Looking up
// payment balances doesn't require disclosing any roles to Wallet Services.
export function useVaultActivity(wallet: TWallet, { enabled, addresses, openCode }: ActivityOptions) {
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
  const [failed, fail] = useState(false);
  const [retry, refresh] = useState(0);
  useEffect(() => {
    if (!active || !(codes || payments) || !wallet.canUseMultiVault()) return;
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
      try {
        const backend = wallet.getBackend();
        if (!unsubscribe) unsubscribe = backend?.onChainTip?.(sync);
        const chain = await connectVault(backend);
        if (!live) return;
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
          if (payments && !checkedPayments) setBalances(null);
        }
      } finally {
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
  }, [active, codes, payments, wallet, retry]);
  return { balances, results, failed, refresh: () => refresh(n => n + 1) };
}
