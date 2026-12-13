import type { TWallet } from './types';
import { NeuraiHDWallet } from './neurai-hd-wallet';
import { NeuraiPQWallet } from './neurai-pq-wallet';
import { NeuraiECDSAWallet } from './neurai-ecdsa-wallet';
import { NeuraiHardwareWallet } from './neurai-hardware-wallet';

export function isNeuraiWallet(wallet: { type?: string } | undefined | null): wallet is TWallet {
  if (!wallet) return false;
  return (
    wallet.type === NeuraiHDWallet.type ||
    wallet.type === NeuraiECDSAWallet.type ||
    wallet.type === NeuraiPQWallet.type ||
    wallet.type === NeuraiHardwareWallet.type
  );
}
