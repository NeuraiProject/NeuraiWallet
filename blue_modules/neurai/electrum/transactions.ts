import {
  computeTxid,
  decodeAddress,
  encodeDestinationScript,
  parseTransaction,
  type DecodedTransaction,
} from '@neuraiproject/neurai-create-transaction';
import { sha256 } from '@noble/hashes/sha256';
import { Buffer } from 'buffer';
import { parseMoneySats, parseRawSats, satsToXna, xnaToSats } from '../amounts';
import { decodeAssetSuffix, scriptToAddress } from '../connect/psbt';
import type { AddressDelta, MempoolEntry, NeuraiUtxo } from '../NeuraiBackend';
import type { ElectrumSession } from './session';

export function destination(address: string, testnet: boolean) {
  if (decodeAddress(address).network.endsWith('-test') !== testnet) throw new Error('Address belongs to a different Neurai network');
  const bytes = encodeDestinationScript(address);
  return { address, script: Buffer.from(bytes).toString('hex'), hash: Buffer.from(sha256(bytes)).reverse().toString('hex') };
}
export type Destination = ReturnType<typeof destination>;
type HistoryEntry = { tx_hash: string; height: number };
type Unspent = HistoryEntry & { tx_pos: number; asset?: string | null; value: string | number };
type Output = DecodedTransaction['outputs'][number];

export async function inBatches<T, R>(items: T[], read: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += 8) results.push(...(await Promise.all(items.slice(i, i + 8).map(read))));
  return results;
}

function checkEntry(entry: HistoryEntry) {
  if (!entry || !/^[0-9a-f]{64}$/.test(entry.tx_hash) || !Number.isSafeInteger(entry.height) || entry.height < -1)
    throw new Error('Invalid Electrum history entry');
}

function payment(output: Output, destinationScript: string) {
  if (output.scriptPubKeyHex === destinationScript) return { assetName: 'XNA', satoshis: parseMoneySats(output.valueSats) };
  if (!output.scriptPubKeyHex.startsWith(destinationScript + 'c0')) return;
  const asset = decodeAssetSuffix(Buffer.from(output.scriptPubKeyHex, 'hex'));
  if (!asset || asset.name === 'XNA' || asset.operation === 'unknown' || (!asset.amount && asset.operation !== 'owner'))
    throw new Error('Unrecognized Neurai asset output');
  return { assetName: asset.name, satoshis: xnaToSats(asset.amount ?? '1') };
}

/** Only immutable, txid-checked transaction bodies are cached. Heights and spend status can change. */
export class ElectrumTransactions {
  private cache = new Map<string, Promise<DecodedTransaction>>();

  private readonly session: ElectrumSession;
  constructor(session: ElectrumSession) {
    this.session = session;
  }

  async raw(txid: string): Promise<string> {
    if (!/^[0-9a-f]{64}$/.test(txid)) throw new Error('Invalid transaction id');
    const raw = await this.session.call<string>('blockchain.transaction.get', [txid]);
    if (typeof raw !== 'string' || computeTxid(raw) !== txid) throw new Error('Electrum transaction id mismatch');
    return raw;
  }

  private read(txid: string): Promise<DecodedTransaction> {
    const cached = this.cache.get(txid);
    if (cached) return cached;
    const pending = this.raw(txid)
      .then(parseTransaction)
      .catch(error => {
        this.cache.delete(txid);
        throw error;
      });
    this.cache.set(txid, pending);
    if (this.cache.size > 256) this.cache.delete(this.cache.keys().next().value!);
    return pending;
  }

  /** jswallet asks for the previous script when spending unconfirmed change.
   * Check that the outpoint still appears in the server's live UTXO set. */
  async getTxOut(txid: string, index: number, testnet: boolean) {
    if (!Number.isSafeInteger(index) || index < 0) throw new Error('Invalid Electrum output index');
    const output = (await this.read(txid)).outputs[index];
    if (!output) return null;
    const address = scriptToAddress(output.scriptPubKeyHex, testnet);
    if (!address) return null;
    const dest = destination(address, testnet);
    const paid = payment(output, dest.script);
    if (!paid) return null;
    const unspent = await this.session.call<Unspent[]>('blockchain.scripthash.listunspent', [dest.hash, true]);
    const entry = unspent.find(item => item.tx_hash === txid && item.tx_pos === index);
    if (!entry) return null;
    checkEntry(entry);
    if (paid.assetName !== (entry.asset ?? 'XNA') || paid.satoshis !== parseRawSats(entry.value))
      throw new Error('Electrum prevout mismatch');
    return { value: satsToXna(output.valueSats), scriptPubKey: { hex: output.scriptPubKeyHex } };
  }

  async utxos(destinations: Destination[], assetName?: string): Promise<NeuraiUtxo[]> {
    const entries = await inBatches(destinations, async dest => {
      const params = !assetName || assetName === 'XNA' ? [dest.hash] : [dest.hash, assetName === '*' ? true : assetName];
      const unspent = await this.session.call<Unspent[]>('blockchain.scripthash.listunspent', params);
      // jswallet asks for native outputs separately. Electrum's all-assets
      // filter includes them, unlike the node's assetName wildcard.
      return unspent
        .filter(entry => assetName !== '*' || entry.asset != null)
        .map(entry => {
          checkEntry(entry);
          return { dest, entry };
        });
    });
    const seen = new Set<string>();
    // As with the node address index, only confirmed outputs can fund a new send.
    return inBatches(
      entries.flat().filter(({ entry }) => entry.height > 0),
      async ({ dest, entry }) => {
        const { tx_hash: txid, tx_pos: outputIndex, height } = entry;
        const key = txid + ':' + outputIndex;
        if (!Number.isSafeInteger(outputIndex) || outputIndex < 0 || seen.has(key))
          throw new Error('Invalid or repeated Electrum outpoint');
        seen.add(key);
        const output = (await this.read(txid)).outputs[outputIndex];
        const paid = output && payment(output, dest.script);
        if (
          !paid ||
          paid.assetName !== (entry.asset ?? 'XNA') ||
          paid.satoshis !== parseRawSats(entry.value) ||
          (assetName !== '*' && paid.assetName !== (assetName || 'XNA'))
        )
          throw new Error('Electrum prevout mismatch');
        return {
          ...paid,
          address: dest.address,
          height,
          outputIndex,
          txid,
          script: output.scriptPubKeyHex,
          value: satsToXna(paid.satoshis),
        };
      },
    );
  }

  /** Electrum supplies transaction ids, not address deltas. A spent output must
   * itself be in the history of the same script. Resolve by outpoint so the
   * order of transactions in a block does not affect change or self-payments. */
  async history(destinations: Destination[], pending: boolean): Promise<(AddressDelta & { prevout?: number })[]> {
    const lists = await inBatches(destinations, async dest => {
      const entries = await this.session.call<HistoryEntry[]>('blockchain.scripthash.get_history', [dest.hash]);
      const seen = new Set<string>();
      for (const entry of entries) {
        checkEntry(entry);
        if (seen.has(entry.tx_hash)) throw new Error('Repeated Electrum history entry');
        seen.add(entry.tx_hash);
      }
      return { dest, seen, entries: entries.filter(e => (pending ? e.height <= 0 : e.height > 0)) };
    });
    const ids = [...new Set(lists.flatMap(list => list.entries.map(e => e.tx_hash)))];
    const transactions = new Map(await inBatches(ids, async id => [id, await this.read(id)] as const));
    const deltas: (AddressDelta & { prevout?: number })[] = [];
    for (const { dest, seen, entries } of lists) {
      for (const { tx_hash: txid, height } of entries) {
        const tx = transactions.get(txid)!;
        const base = { address: dest.address, txid, height, blockindex: 0 };
        tx.outputs.forEach((output, index) => {
          const paid = payment(output, dest.script);
          if (paid) deltas.push({ ...base, ...paid, index });
        });
        for (const [index, input] of tx.inputs.entries()) {
          if (!seen.has(input.txid)) continue;
          const previous = transactions.get(input.txid) ?? (await this.read(input.txid));
          const output = previous.outputs[input.vout];
          if (!output) throw new Error('Missing Electrum prevout');
          const paid = payment(output, dest.script);
          if (paid)
            deltas.push({ ...base, assetName: paid.assetName, satoshis: -paid.satoshis, index, prevtxid: input.txid, prevout: input.vout });
        }
      }
    }
    return deltas;
  }

  async mempool(destinations: Destination[]): Promise<MempoolEntry[]> {
    const deltas = await this.history(destinations, true);
    const timestamp = Math.floor(Date.now() / 1000);
    return deltas.map(({ address, assetName, txid, index, satoshis, prevtxid, prevout }) => ({
      address,
      assetName,
      txid,
      index,
      satoshis,
      timestamp,
      prevtxid: prevtxid ?? '',
      prevout: prevout ?? 0,
    }));
  }
}
