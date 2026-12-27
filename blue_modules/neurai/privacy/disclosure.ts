import { Buffer } from 'buffer';
import {
  createSeldonClient,
  isSeldonAddress,
  PROFILE,
  TESTNET,
  type PaymentProof,
  type Rpc,
  type Scan,
} from '@neuraiproject/neurai-privacy';
import { parseRpcJson, stringifyRpcJson } from '@neuraiproject/neurai-rpc';
import { amountFromInput, xnaToSats } from '../amounts';
import type { PrivacyHostBridge } from './bridge';

const hash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

/** Check independent payment terms and the active block as well as the opening.
 * No part of the proof is relayed to a node. */
export async function verifyDisclosure(
  host: PrivacyHostBridge,
  rpc: Rpc,
  json: string,
  expectedAddress: string,
  expectedAmount: string,
): Promise<boolean> {
  const proof: PaymentProof = JSON.parse(json);
  const amount = String(xnaToSats(amountFromInput(expectedAmount.replace(',', '.'))));
  if (
    proof?.genesis !== TESTNET ||
    proof.profile !== PROFILE ||
    !hash(proof.txid) ||
    !hash(proof.proof) ||
    !hash(proof.blockhash) ||
    !Number.isSafeInteger(proof.height) ||
    proof.height < 10 ||
    !isSeldonAddress(expectedAddress) ||
    proof.destination !== expectedAddress ||
    proof.amount !== amount
  )
    return false;
  return (
    (await host.call('verifyPayment', proof.txid, proof.height, expectedAddress, amount, proof.proof)) &&
    proof.blockhash === (await rpc('getblockhash', [proof.height]))
  );
}

export type ReviewConnection = { url: string; user: string; password: string };

/** No default URL, saved credentials or Wallet Services fallback. This separate
 * transport is used only after confirmation with a manually supplied read key. */
export function privateReader({ url, user, password }: ReviewConnection, closed = () => false): Rpc {
  const match = /^https:\/\/(localhost|(?:\d{1,3}\.){3}\d{1,3})(?::([1-9]\d{0,4}))?\/?$/.exec(url);
  if (!match || Number(match[2]) > 65535 || !user || user.includes(':') || !password) throw new Error('Invalid reader');
  if (match[1] !== 'localhost') {
    const ip = match[1].split('.').map(Number);
    const [a, b] = ip;
    if (
      ip.some(n => n > 255) ||
      ip.join('.') !== match[1] ||
      !(a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31))
    )
      throw new Error('Expected a private reader');
  }
  const auth = 'Basic ' + Buffer.from(user + ':' + password, 'utf8').toString('base64');
  return async (method, params) => {
    if (closed() && method !== 'forgetprivateviewkey') throw new Error('Review closed');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    try {
      const response = await fetch(url, {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
        headers: { Authorization: auth, 'Content-Type': 'application/json' },
        body: stringifyRpcJson({ jsonrpc: '2.0', id: 1, method, params }),
      });
      if (!response.ok || response.redirected) throw new Error('Reader unavailable');
      const body = parseRpcJson(await response.text());
      if (body.id !== 1 || body.error) throw new Error('Reader rejected request');
      return body.result;
    } finally {
      clearTimeout(timer);
    }
  };
}

function exact(value?: string) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,29})$/.test(value)) throw new Error('Invalid report amount');
  return BigInt(value);
}

// Only export the documented v1 fields. In particular a response containing
// an echoed read key or a temporary session handle must never reach the clipboard.
function checkEvents(report: Scan) {
  const audit = report.access === 'audit';
  const fields = [
    'format',
    'scope',
    'unit',
    'genesis',
    'profile',
    'activation_height',
    'address',
    'access',
    'startheight',
    'endheight',
    'blockhash',
    'events',
    'received_including_change',
  ];
  const eventFields = ['txid', 'height', 'action', 'receipts'];
  if (audit) {
    fields.push('opening_balance', 'spent_notes_total', 'closing_balance', 'partial_events');
    eventFields.push('spent_notes', 'pool_fee', 'sent', 'destination', 'withdrawn', 'payout_script', 'partial');
  }
  const only = (row: object, names: string[]) => {
    if (Object.keys(row).some(k => !names.includes(k))) throw new Error('Unexpected disclosure field');
  };
  only(report, fields);
  let credits = 0n;
  let debits = 0n;
  const seen = new Set<string>();
  for (const event of report.events) {
    only(event, eventFields);
    if (
      seen.has(event.txid) ||
      ![1, 2, 3, 4, 5].includes(event.action) ||
      event.partial ||
      !Array.isArray(event.receipts) ||
      event.receipts.length > 2 ||
      (event.spent_notes !== undefined && (!Array.isArray(event.spent_notes) || event.spent_notes.length > 2))
    )
      throw new Error('Invalid disclosure event');
    seen.add(event.txid);
    for (const receipt of event.receipts) {
      only(receipt, ['slot', 'amount']);
      if (![0, 1].includes(receipt.slot)) throw new Error('Invalid receipt');
      credits += exact(receipt.amount);
    }
    for (const note of event.spent_notes ?? []) {
      only(note, ['txid', 'slot', 'amount']);
      if (!hash(note.txid) || ![0, 1].includes(note.slot)) throw new Error('Invalid spend');
      debits += exact(note.amount);
    }
    if (event.destination !== undefined && !isSeldonAddress(event.destination)) throw new Error('Invalid recipient');
    if (event.payout_script !== undefined && (typeof event.payout_script !== 'string' || !/^[0-9a-f]+$/.test(event.payout_script)))
      throw new Error('Invalid payout');
    for (const amount of [event.pool_fee, event.sent, event.withdrawn]) if (amount !== undefined) exact(amount);
  }
  if (
    exact(report.received_including_change) !== credits ||
    (audit &&
      (report.partial_events !== 0 ||
        exact(report.spent_notes_total) !== debits ||
        exact(report.opening_balance) + credits - debits !== exact(report.closing_balance)))
  )
    throw new Error('Incomplete or inconsistent report');
}

export async function reviewAccount(privateRpc: Rpc, chain: Rpc, key: string, expectedAddress: string, start: number, end: number) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 10 || end < start) throw new Error('Invalid interval');
  const client = createSeldonClient(privateRpc);
  const { activation, pool } = await client.status();
  if (activation.activation_height !== 10 || !activation.active_at_tip || end > pool.height) throw new Error('Invalid reader schedule');
  return client.withReadKey(key, expectedAddress, async session => {
    const audit = session.access === 'audit';
    const report = audit ? await client.report(session.handle, start, end) : await client.scan(session.handle, start, end);
    if (
      report.format !== (audit ? 'seldon-audit-report-v1' : 'seldon-scan-v1') ||
      report.scope !== 'one_account_confirmed_only' ||
      report.unit !== 'XNA_base_units' ||
      report.genesis !== TESTNET ||
      report.profile !== PROFILE ||
      report.activation_height !== 10 ||
      report.address !== expectedAddress ||
      report.access !== session.access ||
      report.startheight !== start ||
      report.endheight !== end ||
      !Array.isArray(report.events) ||
      report.events.length > 1000 ||
      report.events.some(e => !Number.isSafeInteger(e.height) || e.height < start || e.height > end || !hash(e.txid)) ||
      !hash(report.blockhash) ||
      report.blockhash !== (await chain('getblockhash', [end]))
    )
      throw new Error('Unexpected account report');
    checkEvents(report);
    return report;
  });
}
