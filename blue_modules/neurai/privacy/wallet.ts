import { Buffer } from 'buffer';
import { address as bitcoinAddress } from 'bitcoinjs-lib';
import {
  assertSeldonDeposit,
  computeTxid,
  decodeAddress,
  encodeDestinationScript,
  isSeldonPoolScript,
  parseTransaction,
} from '@neuraiproject/neurai-create-transaction';
import { PROFILE, TESTNET, isSeldonAddress } from '@neuraiproject/neurai-privacy';
import { sign } from '@neuraiproject/neurai-sign-transaction';
import type { AbstractNeuraiWallet } from '../../../class/wallets/abstract-neurai-wallet';
import { signerNetworkFor } from '../keyNetwork';
import { CHAIN_PARAMS, isTestnetChain } from '../networkConfig';
import { amountFromInput, parseMoneySats, satsToXna, xnaToSats } from '../amounts';
import type { PrivacyHostBridge } from './bridge';

export const SELDON_POOL_ID = `seldon-v1:${TESTNET}:${PROFILE}`;
export const SELDON_FEES = ['10000000', '20000000', '40000000', '80000000', '160000000'];
export type Action = 'deposit' | 'send' | 'withdraw';
export type Payment = {
  action: Action | 'funding';
  account: number;
  amount: string;
  fee: string;
  destination: string;
  raw: string;
  txid: string;
  deposit?: { amount: string; fee: string };
  funding?: { txid: string; vout: number };
};

export type PrivacyWallet = Pick<
  AbstractNeuraiWallet,
  | 'getID'
  | 'secret'
  | 'passphrase'
  | 'network'
  | 'getEngineNetwork'
  | 'getBackend'
  | 'getSigningKey'
  | 'walletKind'
  | 'getStaticReceiveAddress'
  | 'getChangeAddressAsync'
  | 'listOwnAddresses'
  | 'listOwnUtxos'
  | 'getBaseCurrencyName'
  | 'buildSendTransaction'
  | 'notePrivacyPoolBalance'
  | 'invalidatePrivacyBalance'
>;

export function supportsSeldon(wallet: Pick<PrivacyWallet, 'network' | 'secret'>): boolean {
  return !!wallet.secret && isTestnetChain(wallet.network) && CHAIN_PARAMS[wallet.network].expectedGenesisHash === TESTNET;
}

export function terms(input: string, fee: string) {
  if (!SELDON_FEES.includes(fee)) throw new Error('Invalid Seldon fee');
  const amount = xnaToSats(amountFromInput(input.replace(',', '.')));
  return { amount: String(amount), total: String(parseMoneySats(amount + BigInt(fee))) };
}

/** Decode the address locally. The public RPC must never choose the payout script. */
export function payoutScript(address: string): string {
  let script: string;
  if (address.startsWith('2')) {
    const { version, hash } = bitcoinAddress.fromBase58Check(address);
    if (version !== CHAIN_PARAMS['xna-test'].scriptAddress) throw new Error('Invalid testnet P2SH address');
    script = 'a914' + Buffer.from(hash).toString('hex') + '87';
  } else {
    if (!decodeAddress(address).network.endsWith('-test')) throw new Error('Expected testnet');
    script = Buffer.from(encodeDestinationScript(address)).toString('hex');
  }
  if (!isSeldonPoolScript(script)) throw new Error('Unsupported Seldon destination');
  return script;
}

/** Paying ourselves requires distinct recipient and change addresses, even in PQ reuse mode. */
export async function fundingAddresses(wallet: PrivacyWallet, reusePQAddress: boolean) {
  if (!supportsSeldon(wallet) || wallet.walletKind === 'legacy') throw new Error('Expected testnet ECDSA or PQ');
  const change =
    reusePQAddress && wallet.walletKind === 'pq' ? await wallet.getStaticReceiveAddress() : await wallet.getChangeAddressAsync();
  const to = (await wallet.listOwnAddresses()).find(address => address !== change);
  return { to, change };
}

export type PoolRpc = <T>(method: string, params: unknown[]) => Promise<T>;

async function spendable(rpc: PoolRpc, txid: string, vout: number, script: string) {
  const status = await rpc<{ confirmations: number; scriptPubKey: { hex: string } } | null>('gettxout', [txid, vout, true]);
  return !!status && Number.isSafeInteger(status.confirmations) && status.confirmations >= 1 && status.scriptPubKey.hex === script;
}

export async function exactCoin(wallet: PrivacyWallet, rpc: PoolRpc, total: string) {
  if (!supportsSeldon(wallet) || wallet.walletKind === 'legacy') throw new Error('Expected testnet ECDSA or PQ');
  const [own, rows, base] = await Promise.all([wallet.listOwnAddresses(), wallet.listOwnUtxos(), wallet.getBaseCurrencyName()]);
  for (const coin of rows) {
    if (coin.assetName !== base || coin.satoshis !== total || !own.includes(coin.address)) continue;
    const { txid, outputIndex: vout, script } = coin;
    if (!/^[0-9a-f]{64}$/.test(txid) || !Number.isSafeInteger(vout) || vout < 0 || script !== payoutScript(coin.address)) continue;
    if (!(await spendable(rpc, txid, vout, script))) continue;
    const previousTx = await rpc<string>('getrawtransaction', [txid, false]);
    const output = parseTransaction(previousTx).outputs[vout];
    if (computeTxid(previousTx) !== txid || output?.scriptPubKeyHex !== script || String(output.valueSats) !== total)
      throw new Error('Seldon funding transaction mismatch');
    return { previousTx, vout, coin };
  }
  return null;
}

type Funding = NonNullable<Awaited<ReturnType<typeof exactCoin>>>;

/** Resume only the self-payment that the user approved. An address index can
 * lag behind a block, and another UTXO may have exactly the same amount. */
export async function confirmedFunding(wallet: PrivacyWallet, rpc: PoolRpc, payment: Payment): Promise<Funding | null> {
  const { action, deposit, destination: address, raw, txid, amount: satoshis } = payment;
  if (
    !supportsSeldon(wallet) ||
    wallet.walletKind === 'legacy' ||
    action !== 'funding' ||
    !deposit ||
    computeTxid(raw) !== txid ||
    terms(satsToXna(deposit.amount), deposit.fee).total !== satoshis ||
    !(await wallet.listOwnAddresses()).includes(address)
  )
    throw new Error('Wrong funding wallet or amount');
  const script = payoutScript(address);
  const vout = parseTransaction(raw).outputs.findIndex(o => o.scriptPubKeyHex === script && String(o.valueSats) === satoshis);
  if (vout < 0) throw new Error('Missing funding output');
  if (!(await spendable(rpc, txid, vout, script))) return null;
  const coin = { address, assetName: await wallet.getBaseCurrencyName(), txid, outputIndex: vout, script, satoshis };
  return { previousTx: raw, vout, coin };
}

export async function signDeposit(wallet: PrivacyWallet, template: string, funding: Funding, amount: string, fee: string) {
  const { previousTx, vout, coin } = funding;
  assertSeldonDeposit(template, { previousTx, vout, amount, fee });
  const key = await wallet.getSigningKey(coin.address);
  if (!key) throw new Error('Missing funding key');
  return sign(
    signerNetworkFor(wallet.getEngineNetwork()),
    template,
    [{ ...coin, value: coin.satoshis }],
    { [coin.address]: key as Parameters<typeof sign>[3][string] },
    { debug: false, inputHashTypes: { 0: 1 } },
  );
}

export async function prepareDeposit(
  wallet: PrivacyWallet,
  host: PrivacyHostBridge,
  funding: Funding,
  account: number,
  amount: string,
  fee: string,
): Promise<Payment> {
  const destination = await host.call('address', account);
  const template = await host.call('prepareDeposit', funding.previousTx, funding.vout, amount, fee, account);
  const raw = await signDeposit(wallet, template, funding, amount, fee);
  return { raw, txid: computeTxid(raw), account, action: 'deposit', amount, fee, destination };
}

export async function preparePayment(
  wallet: PrivacyWallet,
  host: PrivacyHostBridge,
  rpc: PoolRpc,
  request: { action: Action; account: number; input: string; fee: string; destination: string; reusePQ: boolean },
): Promise<Payment> {
  const { action, account, input, fee, destination, reusePQ } = request;
  if (!supportsSeldon(wallet)) throw new Error('Expected testnet software wallet');
  const { amount, total } = terms(input, fee);
  let raw: string;
  if (action === 'deposit') {
    if (destination !== (await host.call('address', account))) throw new Error('Unexpected Seldon deposit account');
    const funding = await exactCoin(wallet, rpc, total);
    if (!funding) {
      const { to, change } = await fundingAddresses(wallet, reusePQ);
      if (!to) throw new Error('Missing second funding address');
      const built = await wallet.buildSendTransaction([{ address: to, amount: satsToXna(total) }], { forcedChangeAddress: change });
      raw = built.signedHex;
      const script = payoutScript(to);
      if (!parseTransaction(raw).outputs.some(o => o.scriptPubKeyHex === script && String(o.valueSats) === total))
        throw new Error('Unexpected self payment');
      return {
        raw,
        txid: computeTxid(raw),
        account,
        action: 'funding',
        amount: total,
        fee: String(built.feeSats),
        destination: to,
        deposit: { amount, fee },
      };
    }
    return prepareDeposit(wallet, host, funding, account, amount, fee);
  } else if (action === 'send') {
    if (!isSeldonAddress(destination)) throw new Error('Invalid SLA1 address');
    raw = await host.call('send', amount, fee, destination, account);
  } else {
    raw = await host.call('withdraw', amount, fee, payoutScript(destination), account);
  }
  return { raw, txid: computeTxid(raw), account, action, amount, fee, destination };
}
