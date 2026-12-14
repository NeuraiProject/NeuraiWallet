import { Buffer } from 'buffer';
import {
  computeTxid,
  parseTransaction,
  serializeTransaction,
  createXnaOutput,
  createTransferWithMessageOutput,
  createAssetTransferOutput,
  createOwnerAssetIssueOutput,
} from '@neuraiproject/neurai-create-transaction';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, encodeNullDataScript } from '@neuraiproject/neurai-scripts';
import { TESTNET_GENESIS_HASH } from '@neuraiproject/neurai-rpc';
import type { NeuraiBackend } from '../NeuraiBackend';
import { isTestnetChain } from '../networkConfig';
import { decodeAssetSuffix, scriptToAddress } from '../connect/psbt';
import { parseRawSats, xnaToSats } from '../amounts';
import { address, check, owner, readAnnouncement, type Vault } from './policy';

export const COIN = 100000000n;
export const marker = { assetMarker: 'xna' } as const;
export type Ref = { txid: string; vout: number };
export interface Coin extends Ref {
  address: string;
  asset: string;
  amount: bigint;
  previousTx: string;
  voteHash?: string;
}
export interface Indexed extends Ref {
  address: string;
  asset: string;
  amount: bigint;
}
type Entry = { address: string; assetName: string; txid: string; outputIndex: number; satoshis: string | number; height: number };
export function ref({ txid, vout }: Ref): Ref {
  check(
    typeof txid === 'string' && /^[a-f0-9]{64}$/.test(txid) && Number.isSafeInteger(vout) && vout >= 0 && vout <= 0xffffffff,
    'Invalid outpoint',
  );
  return { txid, vout };
}
export function distinct(points: Ref[]) {
  check(new Set(points.map(p => JSON.stringify(ref(p)))).size === points.length, 'Duplicate input');
}

// Positronic relays a single data carrier of at most 1600 script bytes.
// Accept one canonical push with the MultiVault ballot prefix only.
const ballotPrefix = (hex?: string) => hex?.startsWith('4d564231') || hex?.startsWith('4d564232');
export function noteBytes(outputs: { scriptPubKeyHex: string; valueSats: bigint }[]): Buffer | undefined {
  const notes = outputs.filter(o => o.scriptPubKeyHex.startsWith('6a'));
  if (notes.length !== 1 || notes[0].valueSats !== 0n) return;
  const script = notes[0].scriptPubKeyHex;
  if (script.length > 3200) return;
  const op = script.slice(2, 4);
  const bytes = Buffer.from(script.slice(op === '4d' ? 8 : op === '4c' ? 6 : 4), 'hex');
  if (!ballotPrefix(bytesToHex(bytes.subarray(0, 4)))) return;
  if (bytesToHex(encodeNullDataScript(bytes, { allowNonStandard: true })) === script) return bytes;
}

export class VaultChain {
  private readonly backend: NeuraiBackend;
  constructor(backend: NeuraiBackend) {
    this.backend = backend;
  }

  async indexed(addresses: string[], asset = 'XNA'): Promise<Indexed[]> {
    const result: Indexed[] = [];
    for (let i = 0; i < addresses.length; i += 20) {
      const batch = addresses.slice(i, i + 20);
      const rows = await this.backend.rpc<Entry[]>('getaddressutxos', [{ addresses: batch, assetName: asset }]);
      for (const row of rows) {
        if (row.height <= 0) continue;
        check(batch.includes(row.address) && (asset === '*' || asset === row.assetName), 'Unexpected indexed output');
        result.push({
          ...ref({ txid: row.txid, vout: row.outputIndex }),
          address: row.address,
          asset: row.assetName,
          amount: parseRawSats(row.satoshis),
        });
      }
    }
    distinct(result);
    return result;
  }

  async raw(txid: string) {
    const hex = await this.backend.rpc<string>('getrawtransaction', [txid, false]);
    check(typeof hex === 'string' && computeTxid(hex) === txid, 'Invalid previous transaction');
    return hex;
  }

  async height() {
    const n = await this.backend.rpc<number>('getblockcount', []);
    check(Number.isSafeInteger(n) && n > 0, 'Unknown block height');
    return n;
  }

  async notices(role: string, from: number) {
    const result = await this.backend.rpc<{
      channel: string;
      messages: { txid: string; vout: number; op_return_matches?: boolean; op_return?: string }[];
    }>('getchannelmessages', [owner(role), { from_height: from, limit: 128 }]);
    check(result?.channel === role && Array.isArray(result.messages), 'Channel index unavailable');
    return result.messages.filter(m => m.op_return_matches && ballotPrefix(m.op_return)).slice(-16);
  }

  async coin(point: Ref, readVote = false): Promise<Coin> {
    const { txid, vout } = ref(point);
    const [previousTx, unspent] = await Promise.all([
      this.raw(txid),
      this.backend.rpc<{ confirmations: number; scriptPubKey: { hex: string } } | null>('gettxout', [txid, vout, true]),
    ]);
    const tx = parseTransaction(previousTx);
    const output = tx.outputs[vout];
    check(
      unspent && unspent.confirmations >= 1 && output && unspent.scriptPubKey.hex === output.scriptPubKeyHex,
      'Input spent or unconfirmed. Refresh and retry.',
    );
    const { valueSats, scriptPubKeyHex: script } = output;
    const dest = scriptToAddress(script, true);
    check(dest, 'Unknown output script');
    const data = decodeAssetSuffix(Buffer.from(script, 'hex'));
    let voteHash: string | undefined;
    let asset = 'XNA',
      amount = valueSats;
    if (data) {
      asset = data.name;
      check(valueSats === 0n && ['owner', 'transfer', 'issue', 'reissue'].includes(data.operation), 'Unexpected asset input');
      amount = data.operation === 'owner' ? COIN : xnaToSats(data.amount ?? '');
      if (asset.endsWith('!')) {
        const standard = (['xna', 'rvn'] as const).some(assetMarker =>
          [createOwnerAssetIssueOutput(dest, asset, { assetMarker }), createAssetTransferOutput(dest, asset, COIN, { assetMarker })].some(
            o => o.scriptPubKeyHex === script,
          ),
        );
        // A public proposal returns the owner to its signer with the digest
        // of the announcement. Vote locks are accepted only by the ballot reader.
        const payload = !standard && noteBytes(tx.outputs);
        const message = payload && bytesToHex(sha256(payload));
        const matches = (hash: string) =>
          createTransferWithMessageOutput({ address: dest, assetName: asset, amountRaw: COIN, message: hash, ...marker })
            .scriptPubKeyHex === script;
        if (readVote && payload && payload.length > 36 && matches(bytesToHex(payload.subarray(4, 36)))) {
          voteHash = bytesToHex(payload.subarray(4, 36));
        }
        check(
          amount === COIN && (standard || (message && matches(message)) || voteHash),
          'Owner has a message or an unsupported script. Transfer it to yourself without a message first.',
        );
      }
    } else check(createXnaOutput(dest, valueSats).scriptPubKeyHex === script, 'Unexpected script suffix');
    check(amount > 0n, 'Empty output');
    // A previous vault spend may contain 16 large PQ witnesses. Its txid
    // commits to the stripped transaction, which suffices for every PSBT input.
    return { txid, vout, voteHash, previousTx: serializeTransaction(tx, { includeWitness: false }), address: dest, asset, amount };
  }

  async holder(role: string, readVote = false) {
    const balances = await this.backend.rpc<Record<string, unknown>>('listaddressesbyasset', [owner(role)]);
    check(balances && typeof balances === 'object' && Object.keys(balances).length === 1, `Missing or ambiguous owner ${role}`);
    const dest = address(Object.keys(balances)[0]);
    const coins = await this.indexed([dest], role);
    check(coins.length === 1 && coins[0].amount === COIN, `No confirmed owner ${role}`);
    const coin = await this.coin(coins[0], readVote);
    check(coin.address === dest && coin.asset === role, `Wrong owner ${role}`);
    return coin;
  }

  async lookupRoles(v: Vault, eligible = v.pay.roles) {
    const roles: Coin[] = [];
    const unavailable: string[] = [];
    for (let i = 0; i < eligible.length; i += 3) {
      const names = eligible.slice(i, i + 3);
      const group = await Promise.allSettled(
        names.map(async name => {
          const coin = await this.holder(name);
          address(coin.address, true);
          return coin;
        }),
      );
      group.forEach((result, j) => {
        if (result.status === 'fulfilled') roles.push(result.value);
        else unavailable.push(names[j]);
      });
    }
    return { roles, unavailable };
  }

  // Creation and migration require a complete roster. Existing M-of-N funds
  // can still be spent when an unrelated owner is unavailable.
  async roles(v: Vault) {
    const { roles, unavailable } = await this.lookupRoles(v);
    check(!unavailable.length, 'Unavailable roles · ' + unavailable.join(', '));
    return roles;
  }

  async discover(root: string) {
    const coin = await this.holder(root + '!');
    const vault = readAnnouncement(parseTransaction(coin.previousTx).outputs);
    check(vault.root === root && vault.admin?.address === coin.address, 'Root custody does not match the announcement');
    return vault;
  }

  async available(name: string) {
    owner(name + '!');
    const result = await this.backend.rpc('getassetdata', [name]);
    check(result === null, `Asset already exists: ${name}`);
  }

  async status(txid: string) {
    try {
      const info = await this.backend.rpc<{ confirmations?: number }>('getrawtransaction', [txid, true]);
      return Number(info.confirmations) > 0 ? 'confirmed' : 'pending';
    } catch (e) {
      // The service wraps node RPC errors. Timeouts and incomplete responses
      // must never clear the journal for a possibly accepted transaction.
      if (e instanceof Error && /No such mempool or blockchain transaction/i.test(e.message)) return 'unknown';
      throw e;
    }
  }

  async confirmed(txid: string) {
    return (await this.status(txid)) === 'confirmed';
  }

  async publish(hex: string) {
    const txid = computeTxid(hex);
    const [res] = await this.backend.rpc<{ allowed: number | boolean; 'reject-reason'?: string }[]>('testmempoolaccept', [[hex]]);
    check(res?.allowed === 1 || res?.allowed === true, res?.['reject-reason'] ?? 'Transaction rejected');
    check((await this.backend.broadcast(hex)) === txid, 'Unexpected broadcast response');
    return txid;
  }
}

export async function connectVault(backend: NeuraiBackend) {
  check(backend.kind === 'wss' && isTestnetChain(backend.chain), 'MultiVault requires Neurai Wallet Services on testnet');
  const [genesis, info] = await Promise.all([
    backend.rpc<string>('getblockhash', [0]),
    backend.rpc<{ chain: string; asset_marker: string }>('getblockchaininfo', []),
  ]);
  check(genesis === TESTNET_GENESIS_HASH && info.chain === 'test' && info.asset_marker === 'xna', 'Unexpected testnet or asset marker');
  return new VaultChain(backend);
}
