import { parseRoleSignature, readRoleSignature, signVaultInputs, verifyRoleSignature, type RoleSignature } from './signatures';
import { Buffer } from 'buffer';
import {
  createXnaOutput,
  decodePsbt,
  extractPsbtTransaction,
  finalizePsbt,
  updatePsbtInput,
  type SerializedTxOutput,
} from '@neuraiproject/neurai-create-transaction';
import { assertNoDuplicateJsonKeys } from '@neuraiproject/neurai-rpc';
import { buildAssetAuthArgs, buildAuthScriptWitnessNoAuth, bytesToHex } from '@neuraiproject/neurai-scripts';
import { address, announcement, burn, check, parseVault, type Vault } from './policy';
import { ref, distinct, type Ref, type Coin, type VaultChain } from './chain';
import { build, issue, take, transfer, fund } from './transactions';
import type { PsbtWallet } from '../connect/psbt';
import { parseMoneySats } from '../amounts';

export type Action =
  | { kind: 'reserve'; to: string; amount: string }
  | { kind: 'payment'; to: string; amount: string }
  | { kind: 'asset'; to: string; name: string; amount: string }
  | { kind: 'issue'; to: string; name: string }
  | { kind: 'migrate'; next: string };

// Allow up to 16 ML-DSA-44 signatures plus 96 outpoints and the action.
export const MAX_PROPOSAL_CHARS = 96 * 1024;

// QR transport carries only the recipe, fixed outpoints and partial signatures.
// Each device rebuilds the PSBT using the confirmed transactions from its own
// backend. No caller-supplied script, change, fee or signing index is accepted.
export interface Proposal {
  vault: string;
  action: Action;
  points: Ref[];
  txid: string;
  signatures: (RoleSignature | null)[];
}
export const isAdmin = (action: Action) => action.kind === 'reserve' || action.kind === 'issue' || action.kind === 'migrate';
export function policyFor(v: Vault, action: Action) {
  const policy = isAdmin(action) ? v.admin : v.pay;
  check(policy, 'No common root');
  return policy;
}

export function parseAction(v: Vault, a: Action): Action {
  switch (a.kind) {
    case 'reserve':
    case 'payment':
    case 'asset': {
      check(typeof a.amount === 'string' && /^[1-9][0-9]{0,18}$/.test(a.amount) && parseMoneySats(a.amount) > 0n, 'Invalid amount');
      const to = address(a.to);
      if (a.kind === 'reserve') {
        check(v.admin && v.admin.address !== v.pay.address && to === v.pay.address, 'Invalid reserve destination');
        return { kind: a.kind, to, amount: a.amount };
      }
      check(to !== v.pay.address, 'Payment to the same vault');
      if (a.kind === 'payment') return { kind: a.kind, to, amount: a.amount };
      check(
        typeof a.name === 'string' &&
          /^[A-Z0-9._/]+(#[A-Za-z0-9@$%&*()[\]{}_.?-]+)?$/.test(a.name) &&
          a.name.length <= 120 &&
          a.name !== 'XNA',
        'Only ordinary assets and NFTs can be paid',
      );
      return { kind: a.kind, name: a.name, to, amount: a.amount };
    }
    case 'issue':
      check(
        v.root && typeof a.name === 'string' && a.name.startsWith(v.root + '/') && /^[A-Z0-9._]+$/.test(a.name.slice(v.root.length + 1)),
        'Invalid subasset',
      );
      return { kind: a.kind, name: a.name, to: address(a.to, true) };
    case 'migrate': {
      const next = parseVault(a.next);
      check(v.root && next.root === v.root && v.id !== next.id, 'Use a different policy for the same root');
      return { kind: a.kind, next: next.code };
    }
    default:
      throw new Error('Unsupported vault action');
  }
}

export function encodeProposal(p: Proposal) {
  return 'mvp1:' + JSON.stringify(p);
}
export function parseProposal(v: Vault, text: string): Proposal {
  check(text.startsWith('mvp1:') && text.length <= MAX_PROPOSAL_CHARS, 'Expected a MultiVault proposal');
  const raw = text.slice(5);
  assertNoDuplicateJsonKeys(raw);
  const p = JSON.parse(raw) as Proposal;
  check(p.vault === v.id && typeof p.txid === 'string' && /^[a-f0-9]{64}$/.test(p.txid), 'Wrong vault or proposal ID');
  const action = parseAction(v, p.action);
  const rule = policyFor(v, action);
  check(
    Array.isArray(p.signatures) &&
      p.signatures.length === rule.required &&
      Array.isArray(p.points) &&
      p.points.length > rule.required &&
      p.points.length <= 96,
    'Unexpected proposal inputs',
  );
  distinct(p.points);
  return {
    vault: v.id,
    action,
    points: p.points.map(ref),
    txid: p.txid,
    signatures: p.signatures.map(s => (s === null ? null : parseRoleSignature(s))),
  };
}

export function outputs(v: Vault, a: Action, assets: Coin[], participants: Coin[]): SerializedTxOutput[] {
  const returns = participants.map(c => transfer(address(c.address, true), c.asset));
  if (a.kind === 'payment' || a.kind === 'reserve') {
    check(!assets.length, 'Unexpected asset input');
    return [createXnaOutput(a.to, BigInt(a.amount)), ...returns];
  }
  if (a.kind === 'asset') {
    const rest = assets.reduce((n, c) => n + c.amount, 0n) - BigInt(a.amount);
    check(assets.length && assets.every(c => c.asset === a.name) && rest >= 0n, 'Invalid asset inputs');
    return [transfer(a.to, a.name, BigInt(a.amount)), ...(rest ? [transfer(v.pay.address, a.name, rest)] : []), ...returns];
  }
  check(v.admin && assets.length === 1 && assets[0].asset === v.root + '!', 'Missing owner input');
  if (a.kind === 'migrate') {
    const next = parseVault(a.next);
    check(next.admin, 'Missing administration');
    return [transfer(next.admin.address, assets[0].asset), ...returns, announcement(next)];
  }
  const [cost, token, unit] = issue(a.name, a.to);
  return [cost, transfer(v.admin.address, assets[0].asset), ...returns, announcement(v), token, unit];
}

export function validateRoles(v: Vault, a: Action, participants: Coin[]) {
  const rule = policyFor(v, a);
  check(
    participants.length === rule.required &&
      participants.every((c, i) => rule.roles.includes(c.asset) && (i === 0 || participants[i - 1].asset < c.asset)),
    'Unexpected or duplicate role',
  );
}
async function checkAction(chain: VaultChain, v: Vault, a: Action): Promise<string[]> {
  if (a.kind !== 'migrate' && a.kind !== 'issue') return [];
  // A new announcement can supersede the descriptor without changing the
  // administrative address, e.g. when only the payment quorum changes.
  check(v.root && (await chain.discover(v.root)).code === v.code, 'Root policy has changed');
  if (a.kind === 'migrate') return (await chain.roles(parseVault(a.next))).map(c => c.address);
  await chain.available(a.name);
  return [];
}

export async function propose(chain: VaultChain, v: Vault, input: Action, selected: string[], voteLocks = false): Promise<Proposal> {
  const a = parseAction(v, input);
  const rule = policyFor(v, a);
  check(selected.length === rule.required && selected.every(r => rule.roles.includes(r)), 'Select the required roles');
  await checkAction(chain, v, a);
  const participants: Coin[] = [];
  for (const role of selected.slice().sort()) participants.push(await chain.holder(role));
  validateRoles(v, a, participants);
  const assets: Coin[] = [];
  if (isAdmin(a) && a.kind !== 'reserve') {
    const parent = await chain.holder(v.root + '!');
    check(parent.address === rule.address, 'Root has moved');
    assets.push(parent);
  } else if (a.kind === 'asset') {
    assets.push(...(await take(chain, await chain.indexed([rule.address], a.name), BigInt(a.amount))));
  }
  const tx = await fund(
    chain,
    [rule.address],
    assets,
    outputs(v, a, assets, participants),
    rule.address,
    rule.script,
    participants,
    [],
    voteLocks,
  );
  return { vault: v.id, action: a, points: tx.inputs.map(ref), txid: tx.txid, signatures: participants.map(() => null) };
}

export async function inspect(chain: VaultChain, v: Vault, input: Proposal) {
  const p = parseProposal(v, encodeProposal(input));
  const rule = policyFor(v, p.action);
  const nextHolders = await checkAction(chain, v, p.action);
  const coins: Coin[] = [];
  for (let i = 0; i < p.points.length; i += 4) coins.push(...(await Promise.all(p.points.slice(i, i + 4).map(point => chain.coin(point)))));
  const shared = coins.slice(0, -rule.required);
  const participants = coins.slice(-rule.required);
  validateRoles(v, p.action, participants);
  check(shared.every(c => c.address === rule.address) && shared[0].asset === 'XNA', 'Unexpected vault input');
  const assets = shared.filter(c => c.asset !== 'XNA');
  const tx = build(coins, outputs(v, p.action, assets, participants), rule.address, rule.script, shared.length);
  check(tx && tx.txid === p.txid, 'Transaction does not match the proposal');
  const decoded = decodePsbt(tx.psbt);
  const psbt = p.signatures.reduce((current, sig, i) => {
    if (!sig) return current;
    const index = shared.length + i;
    const update = verifyRoleSignature(decoded, index, participants[i].address, sig);
    return updatePsbtInput(current, index, update);
  }, tx.psbt);
  return {
    p,
    rule,
    psbt,
    participants,
    nextHolders,
    offset: shared.length,
    fee: tx.fee,
    change: tx.change,
    burn: p.action.kind === 'issue' ? burn(p.action.name) : 0n,
    assetInput: assets.reduce((sum, c) => sum + c.amount, 0n),
  };
}
export type Review = Awaited<ReturnType<typeof inspect>>;

export function merge(a: Proposal, b: Proposal): Proposal {
  check(a.txid === b.txid && a.vault === b.vault && a.signatures.length === b.signatures.length, 'Different proposals');
  return { ...a, signatures: a.signatures.map((sig, i) => sig ?? b.signatures[i]) };
}

// The policy binds token names. Holders may change even when the transaction
// bytes do not, so compare them with what this signer actually reviewed.
export async function recheck(chain: VaultChain, v: Vault, p: Proposal, expected: string[]) {
  const current = await inspect(chain, v, p);
  check(
    current.nextHolders.length === expected.length && current.nextHolders.every((addr, i) => addr === expected[i]),
    'Role holders have changed. Review again.',
  );
  return current;
}

export async function signProposal(chain: VaultChain, v: Vault, p: Proposal, wallet: PsbtWallet, expected: string[] = []) {
  const reviewed = await recheck(chain, v, p, expected);
  const { participants, offset, psbt } = reviewed;
  const signInputs = participants.flatMap((c, i) =>
    !reviewed.p.signatures[i] && wallet.weOwnAddress(c.address) ? [{ address: c.address, index: i + offset }] : [],
  );
  check(signInputs.length, 'This wallet has no unsigned role in the proposal');
  const signed = decodePsbt(await signVaultInputs(psbt, signInputs, wallet));
  for (const { index, address: holder } of signInputs) {
    const sig = readRoleSignature(signed.inputs[index]);
    verifyRoleSignature(signed, index, holder, sig);
    reviewed.p.signatures[index - offset] = sig;
  }
  return reviewed.p;
}
export async function finalizeProposal(chain: VaultChain, v: Vault, p: Proposal, expected: string[] = []) {
  const review = await recheck(chain, v, p, expected);
  check(review.p.signatures.every(Boolean), 'Not enough signatures');
  const finalScriptWitness = buildAuthScriptWitnessNoAuth({
    args: buildAssetAuthArgs(),
    witnessScript: Buffer.from(review.rule.script, 'hex'),
  }).map(bytesToHex);
  let signed = review.psbt;
  for (let i = 0; i < review.offset; i++) signed = updatePsbtInput(signed, i, { finalScriptWitness });
  return extractPsbtTransaction(finalizePsbt(signed));
}
