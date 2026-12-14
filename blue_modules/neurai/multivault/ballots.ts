import { Buffer } from 'buffer';
import { sha256 } from '@noble/hashes/sha256';
import { getNoAuthAddress } from '@neuraiproject/neurai-key';
import {
  createTransferWithMessageOutput,
  decodeAddress,
  extractPsbtTransaction,
  finalizePsbt,
  parseTransaction,
  updatePsbtInput,
} from '@neuraiproject/neurai-create-transaction';
import {
  assetAuthProposalHash,
  buildAssetAuthArgs,
  buildAssetAuthVoteExecuteArgs,
  buildAssetAuthVoteLockScript,
  buildAssetAuthVoteReturnArgs,
  buildAuthScriptWitnessNoAuth,
  bytesToHex,
  encodeNullDataScript,
} from '@neuraiproject/neurai-scripts';
import { address, burn, check, parseVault, type Vault } from './policy';
import { COIN, marker, noteBytes, distinct, ref, type Ref, type Coin, type VaultChain } from './chain';
import { outputs, parseAction, policyFor, propose, validateRoles, type Action } from './proposals';
import { build, fund, transfer, type Account } from './transactions';
import { signVaultInputs } from './signatures';

// P2AH policy v1 commits to every output, including the owner returns. The
// voting transactions replace the selected owner outpoints, never the vault
// outpoints. Each lock carries the full recipe so recovery needs no journal.
// Leave room for an announcement, at least one confirmed round of votes
// and execution in the following block.
export const MIN_VOTE_BLOCKS = 3;
export const MAX_VOTE_BLOCKS = 1440;
export interface Ballot {
  vault: string;
  hash: string;
  action: Action;
  points: Ref[];
  roles: string[];
  T: number;
}
type Entry = { plan: Ballot; role: string; back: string; locked: boolean };
export type Vote = Entry & { coin: Coin };

function note(v: Vault, { plan, role, back, locked }: Entry) {
  const packed = Buffer.alloc(plan.points.length * 36);
  plan.points.forEach(({ txid, vout }, i) => {
    Buffer.from(txid, 'hex').copy(packed, i * 36);
    packed.writeUInt32LE(vout, i * 36 + 32);
  });
  const indexes = plan.roles.map(r => v.pay.roles.indexOf(r));
  const tuple = [plan.vault, plan.T, plan.action, packed.toString('base64'), indexes, v.pay.roles.indexOf(role), back, locked];
  const bytes = Buffer.concat([Buffer.from('MVB1'), Buffer.from(plan.hash, 'hex'), Buffer.from(JSON.stringify(tuple))]);
  check(bytes.length <= 1596, 'Proposal too large for the chain');
  return bytes;
}

function readNote(v: Vault, bytes: Buffer): Entry {
  const hash = bytesToHex(bytes.subarray(4, 36));
  const [vault, T, input, packed, indexes, n, back, locked] = JSON.parse(Buffer.from(bytes.subarray(36)).toString('utf8'));
  check(vault === v.id && Number.isSafeInteger(T) && T > 0 && T <= 0x7fffffff && typeof locked === 'boolean', 'Wrong public proposal');
  const action = parseAction(v, input);
  const rule = policyFor(v, action);
  const role = v.pay.roles[n];
  check(Array.isArray(indexes) && indexes.length === rule.required && Number.isInteger(n) && rule.roles.includes(role), 'Unexpected roles');
  const roles: string[] = indexes.map((index: number) => v.pay.roles[index]);
  check(roles.includes(role) && roles.every((r, i) => rule.roles.includes(r) && (!i || roles[i - 1] < r)), 'Unexpected voter');
  check(typeof packed === 'string', 'Invalid public outpoints');
  const buf = Buffer.from(packed, 'base64');
  check(buf.length > 0 && buf.length % 36 === 0, 'Invalid public outpoints');
  const points = Array.from({ length: buf.length / 36 }, (_, i) =>
    ref({ txid: bytesToHex(buf.subarray(i * 36, i * 36 + 32)), vout: buf.readUInt32LE(i * 36 + 32) }),
  );
  distinct(points);
  const plan = { hash, vault, T, roles, points, action };
  const entry = { plan, role, back: address(back, true), locked };
  check(note(v, entry).equals(bytes), 'Noncanonical public proposal');
  return entry;
}

function lockFor(v: Vault, entry: Entry) {
  const custody = policyFor(v, entry.plan.action);
  const witnessScript = buildAssetAuthVoteLockScript({
    T: entry.plan.T,
    custodyCommitment: decodeAddress(custody.address).program,
    returnScriptPubKey: transfer(entry.back, entry.role).scriptPubKeyHex,
  });
  return { witnessScript, address: getNoAuthAddress('xna-authscript-test', { witnessScript }).address };
}

function carrier(v: Vault, entry: Entry) {
  const bytes = note(v, entry);
  const dest = entry.locked ? lockFor(v, entry).address : entry.back;
  const message = entry.locked ? entry.plan.hash : bytesToHex(sha256(bytes));
  return [
    createTransferWithMessageOutput({ address: dest, assetName: entry.role, amountRaw: COIN, message, ...marker }),
    { valueSats: 0n, scriptPubKeyHex: bytesToHex(encodeNullDataScript(bytes, { allowNonStandard: true })) },
  ];
}

// The channel index is a hint. Bind its content to a real transaction output,
// the selected owner token and either a self-transfer or the exact vote lock.
function readEntry(v: Vault, raw: string, vout: number, role: string) {
  const tx = parseTransaction(raw);
  const data = noteBytes(tx.outputs);
  check(data, 'Missing public proposal');
  const entry = readNote(v, data);
  const out = tx.outputs[vout];
  check(
    entry.role === role && out?.valueSats === 0n && out.scriptPubKeyHex === carrier(v, entry)[0].scriptPubKeyHex,
    'Wrong public proposal output',
  );
  return entry;
}

function readVote(v: Vault, coin: Coin): Vote {
  const entry = readEntry(v, coin.previousTx, coin.vout, coin.asset);
  check(entry.locked && coin.voteHash === entry.plan.hash, 'Wrong vote lock');
  return { ...entry, coin };
}

async function resolveRole(chain: VaultChain, v: Vault, name: string) {
  const coin = await chain.holder(name, true);
  const vote = coin.voteHash ? readVote(v, coin) : undefined;
  return { coin, vote, holder: vote?.back ?? address(coin.address, true) };
}

async function review(chain: VaultChain, v: Vault, plan: Ballot) {
  const { action, points, T } = plan;
  const rule = policyFor(v, action);
  const height = await chain.height();
  check(plan.vault === v.id && T > height && T <= height + MAX_VOTE_BLOCKS, 'Expired or invalid voting period');
  const shared: Coin[] = [];
  for (let i = 0; i < points.length; i += 4) shared.push(...(await Promise.all(points.slice(i, i + 4).map(point => chain.coin(point)))));
  check(shared[0]?.asset === 'XNA' && shared.every(c => c.address === rule.address), 'Unexpected vault input');
  const voters = [];
  for (const name of plan.roles) voters.push(await resolveRole(chain, v, name));
  const participants = voters.map(p => ({ ...p.coin, address: p.holder }));
  validateRoles(v, action, participants);
  const assets = shared.filter(c => c.asset !== 'XNA');
  const tx = build([...shared, ...participants], outputs(v, action, assets, participants), rule.address, rule.script, shared.length, true);
  check(tx, 'Insufficient funds for execution');
  const txOutputs = parseTransaction(tx.unsignedTx).outputs;
  const args = { c: shared.length, a: txOutputs.length, b: 0, T };
  const hash = bytesToHex(assetAuthProposalHash({ ...args, chain: 'testnet', rawTx: tx.unsignedTx }));
  check(!plan.hash || plan.hash === hash, 'The proposal or owner addresses changed');
  check(
    voters.every(p => !p.vote || p.vote.plan.hash === hash),
    'Role locked in another proposal',
  );
  const nextHolders: string[] = [];
  if (action.kind === 'issue' || action.kind === 'migrate') {
    check(v.root && (await chain.discover(v.root)).code === v.code, 'Root policy has changed');
    if (action.kind === 'issue') await chain.available(action.name);
    else for (const role of parseVault(action.next).pay.roles) nextHolders.push((await resolveRole(chain, v, role)).holder);
  }
  return {
    plan: { ...plan, hash },
    voters,
    args,
    tx,
    txOutputs,
    rule,
    nextHolders,
    burn: action.kind === 'issue' ? burn(action.name) : 0n,
    assetInput: assets.reduce((n, c) => n + c.amount, 0n),
  };
}
export type BallotReview = Awaited<ReturnType<typeof review>>;

export async function createBallot(chain: VaultChain, v: Vault, action: Action, roles: string[], blocks: number) {
  check(Number.isSafeInteger(blocks) && blocks >= MIN_VOTE_BLOCKS && blocks <= MAX_VOTE_BLOCKS, 'Invalid voting period');
  const p = await propose(chain, v, action, roles, true);
  const T = (await chain.height()) + blocks;
  const draft = await review(chain, v, {
    vault: v.id,
    hash: '',
    action: p.action,
    points: p.points.slice(0, -roles.length),
    roles: roles.slice().sort(),
    T,
  });
  for (const { coin, holder } of draft.voters) note(v, { plan: draft.plan, role: coin.asset, back: holder, locked: true });
  return draft;
}

export async function inspectBallot(chain: VaultChain, v: Vault, plan: Ballot) {
  check(/^[0-9a-f]{64}$/.test(plan.hash), 'Missing proposal hash');
  return review(chain, v, plan);
}

export async function scanBallots(chain: VaultChain, v: Vault) {
  const height = await chain.height();
  const votes: Vote[] = [];
  const plans = new Map<string, Ballot>();
  let partial = false;
  let index = true;
  const add = ({ plan }: Entry) => {
    if (plan.T > height && plan.T <= height + MAX_VOTE_BLOCKS) plans.set(plan.hash, plan);
  };
  async function scan(role: string) {
    let current: Coin | undefined;
    try {
      current = await chain.holder(role, true);
      if (current.voteHash) {
        const vote = readVote(v, current);
        votes.push(vote);
        add(vote);
      } else if (noteBytes(parseTransaction(current.previousTx).outputs)) {
        add(readEntry(v, current.previousTx, current.vout, role));
      }
    } catch {
      partial = true;
    }
    // The latest announcement survives without NIP-048. The index additionally
    // finds older announcements even after the carrier has moved.
    if (!index) return;
    try {
      const messages = await chain.notices(role, Math.max(1, height - MAX_VOTE_BLOCKS));
      for (const row of messages) {
        if (row.txid === current?.txid || !/^[a-f0-9]{64}$/.test(row.txid)) continue;
        try {
          const entry = readEntry(v, await chain.raw(row.txid), row.vout, role);
          if (!entry.locked && (await chain.confirmed(row.txid))) add(entry);
        } catch {
          continue;
        }
      }
    } catch {
      index = false;
    }
  }
  for (let i = 0; i < v.pay.roles.length; i += 3) await Promise.all(v.pay.roles.slice(i, i + 3).map(scan));
  const pending: Ballot[] = [];
  for (const plan of plans.values()) {
    try {
      const input = await chain.coin(plan.points[0]);
      if (input.address === policyFor(v, plan.action).address && input.asset === 'XNA') pending.push(plan);
    } catch {
      continue;
    }
  }
  return { height, pending, votes, index, partial };
}
export type BallotInbox = Awaited<ReturnType<typeof scanBallots>>;

export type VoteIntent = { kind: 'announce' | 'approve' | 'recover'; role: string; plan: Ballot };
export async function prepareVote(chain: VaultChain, v: Vault, wallet: Account, intent: VoteIntent) {
  const { kind, role, plan } = intent;
  const addresses = await wallet.getAddressesAsync();
  const change = address(await wallet.getChangeAddressAsync(), true);
  check(wallet.weOwnAddress(change), 'Invalid change address');
  const { coin, vote, holder } = await resolveRole(chain, v, role);
  check(wallet.weOwnAddress(holder) && plan.roles.includes(role), 'Not your role');
  let nextHolders: string[] = [];
  if (kind === 'recover') {
    check(vote && vote.plan.hash === plan.hash && (await chain.height()) >= vote.plan.T, 'Vote cannot be returned yet');
  } else {
    check(!vote, 'Role already locked');
    check(plan.T - (await chain.height()) >= (kind === 'announce' ? MIN_VOTE_BLOCKS : 2), 'Not enough blocks remaining');
    const current = await inspectBallot(chain, v, plan);
    nextHolders = current.nextHolders;
    check(
      current.voters.some(p => p.coin.asset === role && p.coin.txid === coin.txid && p.coin.vout === coin.vout),
      'Role holders have changed',
    );
  }
  const outs = kind === 'recover' ? [transfer(holder, role)] : carrier(v, { plan, role, back: holder, locked: kind === 'approve' });
  const tx = await fund(chain, addresses, [coin], outs, change);
  const destination = kind === 'approve' ? lockFor(v, { plan, role, back: holder, locked: true }).address : holder;
  return { tx, intent, holder, destination, vote, nextHolders, change };
}
export type VoteReview = Awaited<ReturnType<typeof prepareVote>>;

function witness(witnessScript: Uint8Array, args: Uint8Array[]) {
  return buildAuthScriptWitnessNoAuth({ witnessScript, args }).map(bytesToHex);
}

export async function signVote(chain: VaultChain, v: Vault, wallet: Account, expected: VoteReview) {
  const { tx, vote, nextHolders, holder } = await prepareVote(chain, v, wallet, expected.intent);
  check(
    tx.txid === expected.tx.txid && holder === expected.holder && nextHolders.join() === expected.nextHolders.join(),
    'Transaction changed. Review it again.',
  );
  const personal = vote ? tx.inputs.slice(0, -1) : tx.inputs;
  let signed = await signVaultInputs(
    tx.psbt,
    personal.map((c, index) => ({ index, address: c.address })),
    wallet,
  );
  if (vote) {
    const returnOutput = tx.change > 0n ? 1 : 0;
    const finalScriptWitness = witness(lockFor(v, vote).witnessScript, buildAssetAuthVoteReturnArgs({ returnOutput }));
    signed = updatePsbtInput(signed, tx.inputs.length - 1, { finalScriptWitness });
  }
  return extractPsbtTransaction(finalizePsbt(signed));
}

export async function executeBallot(chain: VaultChain, v: Vault, expected: BallotReview) {
  const { tx, args, rule, voters, txOutputs, nextHolders } = await inspectBallot(chain, v, expected.plan);
  check(expected.nextHolders.join() === nextHolders.join(), 'Role holders have changed');
  const custody = witness(Buffer.from(rule.script, 'hex'), buildAssetAuthArgs(args));
  let psbt = tx.psbt;
  for (let i = 0; i < args.c; i++) psbt = updatePsbtInput(psbt, i, { finalScriptWitness: custody });
  for (const [i, { vote }] of voters.entries()) {
    check(vote, 'Not enough votes');
    const script = transfer(vote.back, vote.role).scriptPubKeyHex;
    const returnOutput = txOutputs.findIndex(o => o.scriptPubKeyHex === script);
    check(returnOutput >= 0, 'Missing owner return');
    const argsVote = buildAssetAuthVoteExecuteArgs({ custodyInput: 0, returnOutput });
    psbt = updatePsbtInput(psbt, args.c + i, { finalScriptWitness: witness(lockFor(v, vote).witnessScript, argsVote) });
  }
  return extractPsbtTransaction(finalizePsbt(psbt));
}
