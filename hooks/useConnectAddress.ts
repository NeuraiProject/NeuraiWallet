/**
 * The wallet address a Neurai Connect approval answers with: the wallet's own
 * (`getConnectAddressAsync`, its first address) unless the user picked another.
 *
 * Both are kept with the wallet they belong to. Resolving one can take seconds
 * (the address engine starts lazily), and until then the screen must have no
 * address at all rather than the one of the wallet selected before: a session
 * approved in between would expose an account of the wrong wallet.
 */

import { useCallback, useEffect, useState } from 'react';

import type { NeuraiAddressEntry } from '../class/wallets/abstract-neurai-wallet';
import { NeuraiHardwareWallet } from '../class/wallets/neurai-hardware-wallet';
import { canChooseAddress, type ConnectWallet } from '../screen/connect/logic';
import { useSettings } from './context/useSettings';

export interface ConnectAddress {
  /** The address to answer with; undefined while it resolves, or when it could not. */
  address: string | undefined;
  resolving: boolean;
  /** Index of the address the user picked; undefined for the wallet's first address. */
  pickedIndex: number | undefined;
  canChoose: boolean;
  pick: (entry: NeuraiAddressEntry) => void;
}

export function useConnectAddress(wallet: ConnectWallet | undefined): ConnectAddress {
  const { isPQAddressReuseEnabled } = useSettings();
  const walletID = wallet?.getID();
  const [resolved, setResolved] = useState<{ walletID: string; address: string | undefined } | undefined>();
  const [picked, setPicked] = useState<{ walletID: string; entry: NeuraiAddressEntry } | undefined>();

  useEffect(() => {
    if (!wallet) return;
    let cancelled = false;
    wallet
      .getConnectAddressAsync()
      .catch(() => undefined)
      .then(address => {
        if (!cancelled) setResolved({ walletID: wallet.getID(), address: address || undefined });
      });
    return () => {
      cancelled = true;
    };
  }, [wallet]);

  const pick = useCallback(
    (entry: NeuraiAddressEntry) => {
      if (walletID !== undefined) setPicked({ walletID, entry });
    },
    [walletID],
  );

  const own = resolved !== undefined && resolved.walletID === walletID ? resolved : undefined;
  const choice = picked !== undefined && picked.walletID === walletID ? picked.entry : undefined;
  return {
    address: choice?.address ?? own?.address,
    resolving: wallet !== undefined && own === undefined,
    pickedIndex: choice && choice.index > 0 ? choice.index : undefined,
    canChoose:
      wallet !== undefined &&
      canChooseAddress({ walletKind: wallet.walletKind, isHardware: wallet.type === NeuraiHardwareWallet.type }, isPQAddressReuseEnabled),
    pick,
  };
}
