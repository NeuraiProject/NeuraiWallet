import {
  decodeAddress,
  createAssetTransferOutput,
  createIssueAssetOutput,
  createOwnerAssetIssueOutput,
  createXnaOutput,
  createUnsignedTransaction,
  createPsbt,
  finalizePsbt,
  extractPsbtTransaction,
  getBurnAddressForOperation,
  computeTxid,
  type SerializedTxOutput,
} from '@neuraiproject/neurai-create-transaction';
import { sumSats } from '../amounts';
import { LOCAL_FEE_RATE_XNA_PER_KB } from '../feePolicy';
import { VBYTES } from '@neuraiproject/neurai-sign-transaction';
import type { PsbtWallet } from '../connect/psbt';
import { signVaultInputs } from './signatures';
import { COIN, marker, distinct, ref, type Coin, type VaultChain, type Indexed } from './chain';
import { address, announcement, burn, check, issueKind, owner, type Vault } from './policy';

export const transfer = (dest: string, name: string, amount = COIN) => createAssetTransferOutput(dest, name, amount, marker);
export function issue(name: string, dest: string) {
  owner(name + '!');
  address(dest, true);
  return [
    createXnaOutput(getBurnAddressForOperation('xna-legacy-test', issueKind(name)), burn(name)),
    createOwnerAssetIssueOutput(dest, name + '!', marker),
    createIssueAssetOutput({ address: dest, assetName: name, quantityRaw: COIN, units: 0, reissuable: false, ...marker }),
  ];
}

const rate = BigInt(Math.round(LOCAL_FEE_RATE_XNA_PER_KB * 1e8));
const byValue = (a: Indexed, b: Indexed) =>
  a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : a.txid < b.txid ? -1 : a.txid > b.txid ? 1 : a.vout - b.vout;
async function verified(chain: VaultChain, row: Indexed) {
  const coin = await chain.coin(row);
  check(coin.address === row.address && coin.amount === row.amount && coin.asset === row.asset, 'Inconsistent coin index');
  return coin;
}
export const take = async (chain: VaultChain, rows: Indexed[], amount: bigint) => {
  const inputs: Coin[] = [];
  let total = 0n;
  for (const row of rows.slice().sort(byValue)) {
    if (total >= amount) break;
    check(inputs.length < 40, 'Too many small inputs');
    const coin = await verified(chain, row);
    inputs.push(coin);
    total += coin.amount;
  }
  check(total >= amount, 'Insufficient confirmed balance');
  return inputs;
};

const unsigned = (inputs: Coin[], outputs: SerializedTxOutput[]) =>
  createUnsignedTransaction({ version: 2, inputs: inputs.map(ref), outputs });
// The unsigned transaction already includes the 41-byte base of each input.
// Keep the original HD/ECDSA allowance so older proposals reconstruct identically.
const signatureVbytes = (coin: Coin) => (decodeAddress(coin.address).type === 'pq' ? VBYTES.pqInputVbytes - 41 : 112);
export function build(inputs: Coin[], outputs: SerializedTxOutput[], change: string, script?: string, sharedCount = 0, voteLocks = false) {
  distinct(inputs);
  const funds = inputs.reduce((sum, c) => sum + (c.asset === 'XNA' ? c.amount : 0n), 0n);
  const spent = outputs.reduce((sum, o) => sum + o.valueSats, 0n);
  const dummy = createXnaOutput(change, 1n);
  const bytes =
    unsigned(inputs, [dummy, ...outputs]).length / 2 +
    inputs.slice(sharedCount).reduce((size, coin) => size + (voteLocks ? 112 : signatureVbytes(coin)), 0) +
    sharedCount * Math.ceil(((script?.length ?? 0) / 2 + 16) / 4) +
    12;
  const fee = (BigInt(bytes) * rate + 999n) / 1000n;
  const rest = funds - spent - fee;
  if (rest < 0n) return;
  const withChange = rest >= 100000n;
  const unsignedTx = unsigned(inputs, withChange ? [createXnaOutput(change, rest), ...outputs] : outputs);
  const psbt = createPsbt({
    unsignedTx,
    inputs: inputs.map(({ previousTx }, i) => (i < sharedCount ? { previousTx, witnessScript: script } : { previousTx, sighashType: 1 })),
  });
  return { psbt, unsignedTx, txid: computeTxid(unsignedTx), fee: withChange ? fee : funds - spent, change: withChange ? rest : 0n, inputs };
}

export async function fund(
  chain: VaultChain,
  addresses: string[],
  others: Coin[],
  outputs: SerializedTxOutput[],
  change: string,
  sharedScript?: string,
  roles: Coin[] = [],
  futureIssues: string[] = [],
  voteLocks = false,
) {
  const rows = await chain.indexed(addresses);
  const spend = sumSats(outputs.map(o => o.valueSats));
  const balance = sumSats(rows.map(row => row.amount));
  // A PQ subasset issuance normally signs both a fee input and its parent owner.
  const issueFee = decodeAddress(change).type === 'pq' ? 3n * rate : rate;
  const reserve = sumSats(futureIssues.map(name => burn(name) + issueFee));
  check(balance > spend + reserve, futureIssues.length ? 'Insufficient funds for all issues' : 'Insufficient confirmed balance');
  const cash: Coin[] = [];
  let total = 0n;
  for (const row of rows.sort(byValue)) {
    check(cash.length < 40, 'Too many small inputs');
    const coin = await verified(chain, row);
    cash.push(coin);
    total += coin.amount;
    if (total <= spend) continue;
    const own = [...cash, ...others];
    const result = build([...own, ...roles], outputs, change, sharedScript, sharedScript ? own.length : 0, voteLocks);
    if (result) {
      check(balance >= spend + result.fee + reserve, 'Insufficient funds for all issues');
      return result;
    }
  }
  throw new Error('Insufficient funds for fees');
}

export interface Formation {
  existing: boolean;
  destinations: string[];
  txids: string[];
  pending?: string;
}
export interface Account extends PsbtWallet {
  getAddressesAsync(): Promise<string[]>;
  getChangeAddressAsync(): Promise<string>;
}

export function remaining(v: Vault, f: Formation) {
  check(v.root && v.admin && f.destinations.length === v.pay.roles.length, 'Invalid formation');
  f.destinations.forEach(d => address(d, true));
  check(new Set(f.destinations).size === f.destinations.length, 'Use a distinct address for each participant');
  const names = v.pay.roles.map(r => r.slice(0, -1));
  if (!f.existing) names.unshift(v.root);
  return names.slice(f.txids.length);
}

export async function prepareIssue(chain: VaultChain, wallet: Account, v: Vault, f: Formation) {
  const names = remaining(v, f);
  check(v.root && v.admin && names.length > 0 && !f.pending, 'Invalid formation step');
  const last = f.txids[f.txids.length - 1];
  if (last) check(await chain.confirmed(last), 'Wait for the previous issuance to confirm');
  const addresses = await wallet.getAddressesAsync();
  const change = address(await wallet.getChangeAddressAsync(), true);
  check(wallet.weOwnAddress(change), 'Invalid change address');
  const name = names[0],
    root = name === v.root,
    closing = names.length === 1;
  const destination = root ? change : f.destinations[v.pay.roles.indexOf(name + '!')];
  const others: Coin[] = [];
  const [burnOutput, token, unit] = issue(name, destination);
  const outputs = [burnOutput];
  if (!root) {
    const parent = await chain.holder(v.root + '!');
    check(wallet.weOwnAddress(parent.address) && (!last || parent.txid === last), 'This wallet does not hold the expected root');
    others.push(parent);
    outputs.push(transfer(closing ? v.admin.address : change, v.root + '!'));
    if (closing) outputs.push(announcement(v));
  }
  // Check the whole namespace before the first irreversible burn.
  for (const candidate of last ? [name] : names) await chain.available(candidate);
  outputs.push(token, unit);
  const tx = await fund(chain, addresses, others, outputs, change, undefined, [], names.slice(1));
  return { ...tx, name, destination, closing, cost: burn(name), changeAddress: change };
}

export async function signIssue(chain: VaultChain, wallet: Account, v: Vault, f: Formation, expected: string) {
  const tx = await prepareIssue(chain, wallet, v, f);
  check(tx.txid === expected, 'Transaction changed. Review it again.');
  const signed = await signVaultInputs(
    tx.psbt,
    tx.inputs.map((c, index) => ({ index, address: c.address })),
    wallet,
  );
  return extractPsbtTransaction(finalizePsbt(signed));
}
