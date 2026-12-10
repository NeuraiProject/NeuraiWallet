import { xnaToSats } from '../blue_modules/neurai/amounts';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { NeuraiESP32 } from '@neuraiproject/neurai-sign-esp32/react-native';

import type { NeuraiBackend, NeuraiNetwork } from '../blue_modules/neurai';
import type { DepinChatIdentity } from '../blue_modules/neurai/depinChatIdentity';
import { chatReceiveKeyOf } from '../blue_modules/neurai/depinChatSigner';
import { deviceAddressType } from '../blue_modules/neurai/depinDevice';
import { buildNkemScript } from '../blue_modules/neurai/depinMsg';
import type { DepinPoolMode } from '../blue_modules/neurai/depinPool';
import type { AbstractNeuraiWallet } from '../class/wallets/abstract-neurai-wallet';
import presentAlert from '../components/Alert';
import { BURN_ADDRESS, FUND_AMOUNT_XNA, REVEAL_AMOUNT_XNA, REVEAL_RETRY_MS } from '../components/depinChat/constants';
import loc from '../loc';
import type { DepinRpc } from './useDepinChatSetup';

interface UseDepinChatRevealParams {
  getBackend: () => NeuraiBackend;
  identity: DepinChatIdentity | null;
  network: NeuraiNetwork;
  rpc: DepinRpc | null;
  /** Mode of the verified pool: what has to be published depends on it. */
  mode: DepinPoolMode | null;
  wallet: Pick<AbstractNeuraiWallet, 'buildDepinPubkeyRevealTransaction' | 'buildDepinKemRegistrationTransaction'> | null;
  /** Connected device — required to sign the reveal burn or the registration of a device-backed identity. */
  device?: NeuraiESP32 | null;
}

/** Raw hex of a transaction from the DePIN wallet service. */
async function rawTransaction(backend: NeuraiBackend, txid: string): Promise<string> {
  const raw = await backend.rpc<unknown>('getrawtransaction', [txid, false]);
  const hex = typeof raw === 'string' ? raw : (raw as { hex?: unknown } | null)?.hex;
  if (typeof hex !== 'string' || !hex) throw new Error(`Could not fetch the transaction ${txid}`);
  return hex;
}

/**
 * Publishes the key others encrypt to, and guards against duplicate submissions:
 * the classic mode reveals the address's public key with a small burn; the PQ
 * mode registers its ML-KEM-768 reception key (NKEM), which costs only the fee.
 */
const useDepinChatReveal = ({ getBackend, identity, network, rpc, mode, wallet, device = null }: UseDepinChatRevealParams) => {
  const [revealing, setRevealing] = useState(false);
  const [revealPending, setRevealPending] = useState(false);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    },
    [],
  );

  // Another mode is another key: a pending reveal says nothing about a registration.
  useEffect(() => {
    setRevealPending(false);
  }, [mode]);

  const reveal = useCallback(async () => {
    if (!wallet || !identity || revealing || !rpc || !mode) return;
    const pq = mode === 'pq';
    if (identity.deviceBacked && !device) {
      presentAlert({ message: loc.depin.device_connect_hint });
      return;
    }
    setRevealing(true);
    try {
      const backend = getBackend();
      const utxos = await backend.getUtxos([identity.address]);
      let signedHex: string;
      if (pq) {
        const keys = await chatReceiveKeyOf(identity, network, device);
        ({ signedHex } = await wallet.buildDepinKemRegistrationTransaction({
          depinAddress: identity.address,
          signer:
            identity.deviceBacked && device
              ? { device, addressType: deviceAddressType(identity.family), fetchRawTx: txid => rawTransaction(backend, txid) }
              : identity.family === 'pq'
                ? { seedKey: String(identity.pqSeed), publicKey: identity.publicKey }
                : { wif: identity.wif },
          utxos,
          nkemScript: buildNkemScript(keys.publicKey),
        }));
      } else {
        ({ signedHex } = await wallet.buildDepinPubkeyRevealTransaction({
          depinAddress: identity.address,
          depinWif: identity.wif,
          utxos,
          burnAddress: BURN_ADDRESS[network],
          amountSats: xnaToSats(String(REVEAL_AMOUNT_XNA)),
          device,
        }));
      }
      await backend.broadcast(signedHex);
      setRevealPending(true);
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      retryTimerRef.current = setTimeout(() => setRevealPending(false), REVEAL_RETRY_MS);
      presentAlert({ message: pq ? loc.depin.kem_waiting : loc.depin.reveal_waiting });
    } catch (error: any) {
      const message = String(error?.message ?? error);
      console.warn('useDepinChatReveal: publishing the key failed:', message);
      const isFundsError = /insufficient|funds|cover/i.test(message);
      presentAlert({
        // Keep the node's or device's reason: "try again" alone hides a failure that retrying cannot fix.
        message: isFundsError
          ? loc.formatString(pq ? loc.depin.kem_need_funds : loc.depin.reveal_need_funds, {
              amount: pq ? FUND_AMOUNT_XNA : REVEAL_AMOUNT_XNA,
              ticker: 'XNA',
            })
          : `${pq ? loc.depin.kem_failed : loc.depin.reveal_failed}\n\n${message}`,
      });
    } finally {
      setRevealing(false);
    }
  }, [getBackend, identity, network, revealing, rpc, wallet, device, mode]);

  return { reveal, revealPending, revealing };
};

export default useDepinChatReveal;
