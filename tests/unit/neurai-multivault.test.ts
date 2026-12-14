import { Buffer } from 'buffer';
import { chatParts, chatInbox, sendChatParts } from '../../blue_modules/neurai/multivault/chat';
import {
  createBallot,
  inspectBallot,
  scanBallots,
  executeBallot,
  prepareVote,
  signVote,
} from '../../blue_modules/neurai/multivault/ballots';
import { decodeAssetSuffix, inspectSignPsbt, scriptToAddress } from '../../blue_modules/neurai/connect/psbt';
import { fakePool, openStored } from './helpers/depin-rpc5';
import { sendDepinGroupMessage } from '../../blue_modules/neurai/depinSend';
import { BlueURDecoder } from '../../blue_modules/ur';
import { encodeNeuraiPaymentUri } from '../../class/neurai-uri-match';
import { vaultFrames, scanValue } from '../../screen/wallets/multivault/UI';
import {
  computeTxid,
  createOwnerAssetIssueOutput,
  createUnsignedTransaction,
  createXnaOutput,
  decodePsbt,
  estimateTransactionSize,
  parseTransaction,
  type SerializedTxOutput,
} from '@neuraiproject/neurai-create-transaction';
import { getAddressPair } from '@neuraiproject/neurai-key';
import { TESTNET_GENESIS_HASH } from '@neuraiproject/neurai-rpc';
import type { NeuraiBackend } from '../../blue_modules/neurai/NeuraiBackend';
import { NeuraiHDWallet } from '../../class/wallets/neurai-hd-wallet';
import { NeuraiPQWallet } from '../../class/wallets/neurai-pq-wallet';
import { NeuraiECDSAWallet } from '../../class/wallets/neurai-ecdsa-wallet';
import {
  address,
  announcement,
  createVault,
  emissionCost,
  groupRoles,
  parseVault,
  readAnnouncement,
} from '../../blue_modules/neurai/multivault/policy';
import { COIN, marker, connectVault } from '../../blue_modules/neurai/multivault/chain';
import { prepareIssue, signIssue, remaining, transfer } from '../../blue_modules/neurai/multivault/transactions';
import { discoverGroups, snapshot } from '../../blue_modules/neurai/multivault/records';
import {
  MAX_PROPOSAL_CHARS,
  encodeProposal,
  parseProposal,
  requestSigners,
  offerToSign,
  prepareJoint,
  replacesRequest,
  recheck,
  propose,
  inspect,
  signProposal,
  finalizeProposal,
  merge,
} from '../../blue_modules/neurai/multivault/proposals';

const seed = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const recv = (i: number, main = false) => getAddressPair(main ? 'xna-legacy' : 'xna-legacy-test', seed, 0, i).external.address;
const ext = createVault({ roles: ['CARL!', 'ALICE!', 'BOB!'], payments: 2 });
const root = '&GRUPO';
const roles = groupRoles(root, 5);
const v = createVault({ root, roles, payments: 3, admins: [roles[0], roles[2], roles[4]], required: 2 });

function fixture() {
  const rows: {
    address: string;
    assetName: string;
    txid: string;
    outputIndex: number;
    height: number;
    satoshis: string;
    script: string;
    hex: string;
  }[] = [];
  const add = (dest: string, assetName: string, sats: bigint, output: SerializedTxOutput, extra: SerializedTxOutput[] = []) => {
    const hex = createUnsignedTransaction({
      version: 2,
      inputs: [{ txid: 'ff'.repeat(32), vout: rows.length }],
      outputs: [output, ...extra],
    });
    rows.push({
      address: dest,
      assetName,
      txid: computeTxid(hex),
      outputIndex: 0,
      height: 10,
      satoshis: String(sats),
      script: output.scriptPubKeyHex,
      hex,
    });
  };
  const cash = (dest: string, n = 8n) => add(dest, 'XNA', COIN * n, createXnaOutput(dest, COIN * n));
  const role = (dest: string, name: string) => add(dest, name, COIN, createOwnerAssetIssueOutput(dest, name, marker));
  const ledger = {
    height: 120,
    index: true,
    archive: new Map<string, string>(),
    notices: [] as { channel: string; txid: string; vout: number; op_return_matches: boolean; op_return: string }[],
  };
  const rpc = jest.fn(async (method: string, params: any[]) => {
    const [arg] = params;
    const row = rows.find(r => r.txid === arg);
    switch (method) {
      case 'getblockcount':
        return ledger.height;
      case 'getchannelmessages':
        if (!ledger.index) throw Error('channel index disabled');
        return { channel: arg, messages: ledger.notices.filter(n => n.channel === arg) };
      case 'getblockhash':
        return TESTNET_GENESIS_HASH;
      case 'getblockchaininfo':
        return { chain: 'test', asset_marker: 'xna' };
      case 'getaddressutxos':
        return rows.filter(
          r => arg.addresses.includes(r.address) && (arg.assetName === '*' ? r.assetName !== 'XNA' : r.assetName === arg.assetName),
        );
      case 'listaddressesbyasset':
        return Object.fromEntries(rows.filter(r => r.assetName === arg).map(r => [r.address, 1]));
      case 'getrawtransaction':
        return params[1] ? { confirmations: 2 } : (row?.hex ?? ledger.archive.get(arg));
      case 'gettxout':
        return row ? { confirmations: 1, scriptPubKey: { hex: row.script } } : null;
      case 'getassetdata':
        return null;
      case 'testmempoolaccept':
        return [{ allowed: 0, 'reject-reason': 'test rejection' }];
      default:
        throw new Error(method);
    }
  });
  const backend = { chain: 'xna-test', kind: 'wss', rpc, broadcast: jest.fn() } as unknown as NeuraiBackend;
  function mineRole(hex: string, name: string) {
    const tx = parseTransaction(hex);
    const outputIndex = tx.outputs.findIndex(o => decodeAssetSuffix(Buffer.from(o.scriptPubKeyHex, 'hex'))?.name === name);
    const script = tx.outputs[outputIndex].scriptPubKeyHex;
    const dest = scriptToAddress(script, true)!;
    const row = rows.find(r => r.assetName === name)!;
    const txid = computeTxid(hex);
    if (row.address === dest)
      ledger.notices.push({
        channel: name,
        txid,
        vout: outputIndex,
        op_return_matches: true,
        op_return: tx.outputs.find(o => o.scriptPubKeyHex.startsWith('6a'))?.scriptPubKeyHex.includes('4d564232') ? '4d564232' : '4d564231',
      });
    ledger.archive.set(row.txid, row.hex);
    Object.assign(row, { hex, address: dest, script, txid, outputIndex });
    ledger.height++;
  }
  return { rows, backend, add, role, cash, rpc, ledger, mineRole };
}

describe('MultiVault policy and chain identity', () => {
  it('decodes an independent role set in canonical order and rejects corruption', () => {
    expect(ext.pay.roles).toEqual(['ALICE!', 'BOB!', 'CARL!']);
    expect(parseVault(ext.code)).toEqual(ext);
    expect(() => parseVault(ext.code + 'f')).toThrow();
    expect(() => parseVault(v.code.replace('TldWMQ', 'TldWMg'))).toThrow();
    expect(emissionCost(ext, false)).toBe(0n);
  });
  it.each(['ALICE', 'ALICE#1', 'ALICE#1!', 'BOB!', 'invalid!', '&A!'])('rejects invalid or repeated role %s', role => {
    expect(() => createVault({ roles: [role, 'BOB!'], payments: 2 })).toThrow();
  });
  it('accepts the wallet receive QR for role assignment and a P2AH address for deposits', () => {
    const qr = encodeNeuraiPaymentUri({ address: recv(1), amount: '0.3', label: 'Bob' });
    expect(scanValue(qr)).toBe(recv(1));
    expect(scanValue('XNA://' + v.pay.address)).toBe(v.pay.address);
    expect(NeuraiHDWallet.forNetwork('testnet', seed).isAddressValid(v.pay.address)).toBe(true);
    expect(scanValue('ALICE!')).toBe('ALICE!');
  });
  it('encodes subsets across both bytes and distinguishes policies', () => {
    const owners = groupRoles('TREASURY', 16);
    const a = createVault({ root: 'TREASURY', roles: owners, payments: 4, admins: [owners[15], owners[0]], required: 2 });
    expect(readAnnouncement([announcement(a)])).toEqual(a);
    expect(a.pay.address).not.toEqual(a.admin!.address);
    const equal = createVault({ root, roles, payments: 3, admins: roles, required: 3 });
    expect(equal.pay.address).toBe(equal.admin!.address);
    expect(() => createVault({ root, roles, payments: 2, admins: ['ALICE!'], required: 1 })).toThrow();
    expect(() => createVault({ root, roles, payments: 2, admins: roles.slice(0, 2), required: 3 })).toThrow();
    expect(emissionCost(a, false)).toEqual(4200n * COIN);
    expect(emissionCost(v, false)).toEqual(60n * COIN);
    expect(emissionCost(v, true)).toEqual(50n * COIN);
  });
  it('rejects mainnet, other genesis and Electrum instead of silently switching', async () => {
    const { backend, rpc } = fixture();
    expect(() => address(recv(1, true))).toThrow();
    expect(() => address(v.pay.address, true)).toThrow();
    await expect(connectVault({ ...backend, chain: 'xna' })).rejects.toThrow();
    await expect(connectVault({ ...backend, kind: 'electrum' })).rejects.toThrow();
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce('00'.repeat(32));
    await expect(connectVault(backend)).rejects.toThrow();
  });
  it('keeps vault state inside the testnet wallet and discards data from another genesis', () => {
    const w = NeuraiHDWallet.forNetwork('testnet', seed);
    w.multiVaults = [{ label: 'Example', code: v.code, proposals: [] }];
    const saved = JSON.stringify(w);
    expect((NeuraiHDWallet.fromJson(saved) as unknown as NeuraiHDWallet).multiVaults).toEqual(w.multiVaults);
    expect((NeuraiHDWallet.fromJson(saved.replace(TESTNET_GENESIS_HASH, 'old')) as unknown as NeuraiHDWallet).multiVaults).toBeUndefined();
  });
});

it('discovers and checks root custody, counts balances separately and enforces the admin subset', async () => {
  const { backend, cash, role, add, rows } = fixture();
  const chain = await connectVault(backend);
  const admin = v.admin!.address;
  roles.forEach((name, i) => role(recv(i), name));
  cash(v.pay.address, 8n);
  cash(admin, 40n);
  add(admin, root + '!', COIN, transfer(admin, root + '!'), [announcement(v)]);
  expect(await discoverGroups(chain, [recv(0)])).toEqual([v]);
  expect(await discoverGroups(chain, [recv(0)], roles[0])).toEqual([v]);
  expect(await discoverGroups(chain, [recv(0)], roles[1])).toEqual([]);
  expect(await snapshot(chain, v)).toMatchObject({ funds: 8n * COIN, reserve: 40n * COIN, rootMatches: true });
  const request = { kind: 'issue', name: root + '/R06', to: recv(8) } as const;
  await expect(propose(chain, v, request, roles.slice(0, 2))).rejects.toThrow();
  const p = await propose(chain, v, request, [roles[2], roles[0]]);
  const review = await inspect(chain, v, p);
  expect(review.burn).toBe(10n * COIN);
  expect(review.change).toBe(30n * COIN - review.fee);
  expect(decodePsbt(review.psbt).unsignedTx.outputs).toContainEqual(createXnaOutput(admin, review.change));
  const publicIssue = await createBallot(chain, v, request, 30);
  expect(publicIssue.plan.roles).toEqual(v.admin!.roles);
  expect(publicIssue.args.b).toBe(3);
  const adminRequest = await requestSigners(chain, v, request);
  expect((await inspect(chain, v, adminRequest)).participants.map(coin => coin.asset)).toEqual(v.admin!.roles);
  const next = createVault({ root, roles, payments: 4, admins: v.admin!.roles, required: 2 });
  const migration = await createBallot(chain, v, { kind: 'migrate', next: next.code }, 30);
  expect(migration.args.b).toBe(1);
  expect(migration.txOutputs.at(-1)).toEqual(announcement(next));
  rows[rows.length - 1].address = recv(2);
  await expect(chain.discover(root)).rejects.toThrow();
});

it('signs the reviewed last issuance with an HD wallet and returns the parent only to the administrative policy', async () => {
  const { backend, cash, add } = fixture();
  const chain = await connectVault(backend);
  const wallet = NeuraiHDWallet.forNetwork('testnet', seed);
  wallet.setBackend(backend);
  const [own] = await wallet.getAddressesAsync();
  cash(own, 70n);
  add(own, root + '!', COIN, transfer(own, root + '!'));
  const f = { existing: true, txids: Array(4).fill('00'.repeat(32)), destinations: roles.map((_, i) => recv(i)) };
  f.txids[3] = (await chain.holder(root + '!')).txid;
  expect(remaining(v, f)).toEqual([root + '/R05']);
  const review = await prepareIssue(chain, wallet, v, f);
  await expect(signIssue(chain, wallet, v, f, '00'.repeat(32))).rejects.toThrow();
  const signed = await signIssue(chain, wallet, v, f, review.txid);
  const tx = parseTransaction(signed.hex);
  expect(readAnnouncement(tx.outputs)).toEqual(v);
  expect(tx.outputs).toContainEqual(transfer(v.admin!.address, root + '!'));
  expect(tx.outputs.at(-2)).toEqual(createOwnerAssetIssueOutput(recv(4), roles[4], marker));
  expect(tx.inputs.every(i => i.scriptSigHex)).toBeTruthy();
  expect(backend.broadcast).not.toHaveBeenCalled();
});

it('merges independent HD and ECDSA signatures, rejects tampering and spent inputs and never broadcasts on rejection', async () => {
  const { backend, cash, role, rows } = fixture();
  const chain = await connectVault(backend);
  const a = NeuraiHDWallet.forNetwork('testnet', seed);
  const b = NeuraiECDSAWallet.forNetwork('testnet', seed);
  a.setBackend(backend);
  b.setBackend({ ...backend, chain: 'xna-ecdsa-test' });
  const [alice] = await a.getAddressesAsync(),
    [bob] = await b.getAddressesAsync();
  cash(ext.pay.address);
  role(alice, 'ALICE!');
  role(bob, 'BOB!');
  role(recv(7), 'CARL!');
  const request = { kind: 'payment', amount: '100000000', to: recv(8) } as const;
  const p = await propose(chain, ext, request, ['BOB!', 'ALICE!']);
  const copy = parseProposal(ext, encodeProposal(p));
  expect(copy).toEqual(p);
  await expect(inspect(chain, ext, { ...p, action: { ...request, to: recv(2) } })).rejects.toThrow();
  await expect(inspect(chain, ext, { ...p, action: { ...request, amount: '1' } })).rejects.toThrow();
  expect(() => parseProposal(v, encodeProposal(p))).toThrow();
  expect(() => parseProposal(ext, encodeProposal({ ...p, points: [p.points[0], p.points[0], p.points[2]] }))).toThrow();
  const first = await signProposal(chain, ext, p, a);
  await expect(signProposal(chain, ext, first, a)).rejects.toThrow();
  await expect(finalizeProposal(chain, ext, first)).rejects.toThrow();
  const second = await signProposal(chain, ext, copy, b);
  const merged = merge(first, second);
  const frames = vaultFrames(encodeProposal(merged));
  expect(frames.length).toBeGreaterThan(1);
  const decoder = new BlueURDecoder();
  frames.reverse().forEach(frame => decoder.receivePart(frame));
  expect(decoder.isComplete()).toBe(true);
  expect(parseProposal(ext, decoder.toString())).toEqual(merged);
  await expect(inspect(chain, ext, { ...merged, signatures: [second.signatures[1], first.signatures[0]] })).rejects.toThrow();
  const { hex } = await finalizeProposal(chain, ext, merged);
  const tx = parseTransaction(hex);
  expect(tx.outputs).toContainEqual(createXnaOutput(request.to, COIN));
  const review = await inspect(chain, ext, merged);
  expect(review.change).toBe(7n * COIN - review.fee);
  expect(tx.outputs).toContainEqual(createXnaOutput(ext.pay.address, review.change));
  expect(tx.outputs).toContainEqual(transfer(alice, 'ALICE!'));
  expect(tx.outputs).toContainEqual(transfer(bob, 'BOB!'));
  expect(tx.inputs[0].witness?.at(-1)).toBe(ext.pay.script);
  expect(Buffer.from(tx.inputs[1].scriptSigHex, 'hex').length).toBeGreaterThan(0);
  await expect(chain.publish(hex)).rejects.toThrow('test rejection');
  expect(backend.broadcast).not.toHaveBeenCalled();
  rows.shift();
  await expect(inspect(chain, ext, merged)).rejects.toThrow();
});

it('returns change from 0.001 XNA to the payment contract and includes smaller remainders in the fee', async () => {
  const { backend, cash, role } = fixture();
  const chain = await connectVault(backend);
  cash(ext.pay.address, 8n);
  role(recv(1), 'ALICE!');
  role(recv(2), 'BOB!');
  const payment = async (value: bigint) => {
    const action = { kind: 'payment', amount: String(value), to: recv(8) } as const;
    return inspect(chain, ext, await propose(chain, ext, action, ['ALICE!', 'BOB!']));
  };
  const { fee } = await payment(COIN);
  const spendable = 8n * COIN - fee;
  const exact = await payment(spendable - 100000n);
  expect(exact.change).toBe(100000n);
  expect(decodePsbt(exact.psbt).unsignedTx.outputs).toContainEqual(createXnaOutput(ext.pay.address, 100000n));
  const below = await payment(spendable - 99999n);
  expect(below.change).toBe(0n);
  expect(below.fee).toBe(fee + 99999n);
});

it('requires a new review after a role is transferred, and rejects superseded policies with the same admin address', async () => {
  const { backend, role, cash, add, rows } = fixture();
  const chain = await connectVault(backend);
  const admin = v.admin!;
  roles.forEach((name, i) => role(recv(i), name));
  cash(admin.address, 45n);
  const announce = (policy: typeof v) => add(admin.address, root + '!', COIN, transfer(admin.address, root + '!'), [announcement(policy)]);
  announce(v);
  const next = createVault({ root, roles, payments: 4, admins: admin.roles, required: admin.required });
  expect(next.admin?.address).toBe(admin.address);
  const p = await propose(chain, v, { kind: 'migrate', next: next.code }, [roles[0], roles[2]]);
  const reviewed = await inspect(chain, v, p);
  expect(reviewed.nextHolders).toEqual(roles.map((_, i) => recv(i)));
  rows.splice(1, 1);
  role(recv(8), roles[1]);
  await expect(recheck(chain, v, p, reviewed.nextHolders)).rejects.toThrow('Role holders have changed');
  rows.splice(
    rows.findIndex(row => row.assetName === root + '!'),
    1,
  );
  announce(next);
  await expect(propose(chain, v, { kind: 'issue', name: root + '/R06', to: recv(9) }, [roles[0], roles[2]])).rejects.toThrow(
    'Root policy has changed',
  );
});

it('allows payments by an available quorum while a different owner is unavailable', async () => {
  const { backend, role, cash } = fixture();
  const chain = await connectVault(backend);
  role(recv(1), 'ALICE!');
  role(recv(2), 'BOB!');
  cash(ext.pay.address);
  const state = await snapshot(chain, ext);
  expect(state.unavailable).toEqual(['CARL!']);
  await expect(chain.roles(ext)).rejects.toThrow('CARL!');
  const p = await propose(chain, ext, { kind: 'payment', amount: '100000000', to: recv(9) }, ['ALICE!', 'BOB!']);
  expect((await inspect(chain, ext, p)).participants.map(c => c.asset)).toEqual(['ALICE!', 'BOB!']);
});

it('checks the complete issuance budget before the first burn', async () => {
  const { backend, cash } = fixture();
  const wallet = NeuraiHDWallet.forNetwork('testnet', seed);
  wallet.setBackend(backend);
  const chain = await connectVault(backend);
  const [addr] = await wallet.getAddressesAsync();
  cash(addr, 60n);
  const formation = { existing: false, txids: [], destinations: roles.map((_, i) => recv(i)) };
  await expect(prepareIssue(chain, wallet, v, formation)).rejects.toThrow('Insufficient funds for all issues');
  cash(addr, 1n);
  expect((await prepareIssue(chain, wallet, v, formation)).name).toBe(root);
  expect(backend.broadcast).not.toHaveBeenCalled();
});

it('distinguishes a missing issuance from one in the mempool or a network failure', async () => {
  const { backend, rpc } = fixture();
  const chain = await connectVault(backend);
  const id = 'aa'.repeat(32);
  rpc.mockRejectedValueOnce(new Error('No such mempool or blockchain transaction.'));
  expect(await chain.status(id)).toBe('unknown');
  rpc.mockRejectedValueOnce(new Error('timeout'));
  await expect(chain.status(id)).rejects.toThrow('timeout');
  rpc.mockResolvedValueOnce({ confirmations: 0 });
  expect(await chain.status(id)).toBe('pending');
  expect(await chain.confirmed(id)).toBe(true);
});

describe('MultiVault with strict PQ testnet addresses', () => {
  async function setup() {
    const data = fixture();
    const backend: NeuraiBackend = { ...data.backend, chain: 'xna-pq-test' };
    const chain = await connectVault(backend);
    const wallet = NeuraiPQWallet.forNetwork('testnet', seed);
    wallet.setBackend(backend);
    const [alice] = await wallet.getAddressesAsync();
    return { ...data, backend, chain, wallet, alice };
  }

  it('creates a group with a PQ issuer, signs both the fee and parent, then returns the parent to the vault', async () => {
    const { chain, wallet, alice, cash, add, backend } = await setup();
    expect(alice).toMatch(/^tpq1z/);
    expect(address(alice, true)).toBe(alice);
    expect(scanValue(encodeNeuraiPaymentUri({ address: alice }))).toBe(alice);
    const destinations = roles.map((_, i) => (i === 4 ? alice : recv(i)));
    cash(alice, 70n);
    const first = { existing: false, txids: [], destinations };
    const tx = await prepareIssue(chain, wallet, v, first);
    const rootTx = await signIssue(chain, wallet, v, first, tx.txid);
    expect(parseTransaction(rootTx.hex).inputs[0].witness?.[2]).toHaveLength(2 * 1313);
    add(alice, root + '!', COIN, transfer(alice, root + '!'));
    const last = { existing: true, txids: Array(4).fill((await chain.holder(root + '!')).txid), destinations };
    const reviewed = await prepareIssue(chain, wallet, v, last);
    const { hex } = await signIssue(chain, wallet, v, last, reviewed.txid);
    const parsed = parseTransaction(hex);
    expect(parsed.inputs).toHaveLength(2);
    expect(parsed.inputs.every(i => i.witness?.[1].length === 2 * 2421)).toBe(true);
    expect(parsed.outputs.at(-2)).toEqual(createOwnerAssetIssueOutput(alice, roles[4], marker));
    expect(parsed.outputs).toContainEqual(transfer(v.admin!.address, root + '!'));
    expect(readAnnouncement(parsed.outputs)).toEqual(v);
    expect(reviewed.fee).toBeGreaterThanOrEqual(BigInt(estimateTransactionSize(hex).vsize) * 1200n);
    expect(backend.broadcast).not.toHaveBeenCalled();
  });

  it.each(['ecdsa', 'pq'] as const)('combines PQ and %s signers and rejects tampering before signing or finalizing', async kind => {
    const { chain, wallet, alice, backend, cash, role } = await setup();
    const b = kind === 'pq' ? NeuraiPQWallet.forNetwork('testnet', seed, 'bob') : NeuraiECDSAWallet.forNetwork('testnet', seed);
    b.setBackend({ ...backend, chain: kind === 'pq' ? 'xna-pq-test' : 'xna-ecdsa-test' });
    const [bob] = await b.getAddressesAsync();
    cash(ext.pay.address);
    role(alice, 'ALICE!');
    role(bob, 'BOB!');
    const p = await propose(chain, ext, { kind: 'payment', amount: String(COIN), to: alice }, ['ALICE!', 'BOB!']);
    const review = await inspect(chain, ext, p);
    expect(() => inspectSignPsbt({ psbt: review.psbt, signInputs: [{ address: alice, index: review.offset }] }, wallet, true)).toThrow(
      /Neurai Connect/,
    );
    const first = parseProposal(ext, encodeProposal(await signProposal(chain, ext, p, wallet)));
    await expect(finalizeProposal(chain, ext, first)).rejects.toThrow('Not enough signatures');
    const sig = first.signatures[0];
    if (!sig || !('pq' in sig)) throw Error('Expected a PQ signature');
    const corrupt = (index: number) => {
      const bytes = Buffer.from(sig.pq, 'base64');
      bytes[index] = (bytes[index] + 1) % 256;
      return { ...first, signatures: [{ pq: bytes.toString('base64') }, null] };
    };
    expect(() => parseProposal(ext, encodeProposal(corrupt(0)))).toThrow('Invalid PQ signature');
    expect(() => parseProposal(ext, encodeProposal(corrupt(3733)))).toThrow('Invalid PQ signature');
    expect(() => parseProposal(ext, encodeProposal({ ...first, signatures: [{ ...sig, signatureHex: '01' }, null] }))).toThrow(
      'Unexpected PQ',
    );
    await expect(inspect(chain, ext, corrupt(1))).rejects.toThrow('commitment');
    await expect(signProposal(chain, ext, corrupt(1500), b)).rejects.toThrow('verification failed');
    const second = await signProposal(chain, ext, p, b);
    const merged = merge(first, second);
    await expect(finalizeProposal(chain, ext, merge(corrupt(1400), second))).rejects.toThrow('verification failed');
    await expect(inspect(chain, ext, { ...merged, signatures: [...merged.signatures].reverse() })).rejects.toThrow();
    for (const signed of [merged, await signProposal(chain, ext, first, b), await signProposal(chain, ext, second, wallet)]) {
      const { hex } = await finalizeProposal(chain, ext, signed);
      const tx = parseTransaction(hex);
      expect(tx.outputs).toContainEqual(transfer(alice, 'ALICE!'));
      expect(tx.outputs).toContainEqual(transfer(bob, 'BOB!'));
      expect(tx.inputs[1].witness).toEqual(['01', expect.stringMatching(/01$/), expect.stringMatching(/^05/), '51']);
      expect(tx.inputs[2].witness?.[2]).toHaveLength(kind === 'pq' ? 2626 : 66);
      expect(review.fee).toBeGreaterThanOrEqual(BigInt(estimateTransactionSize(hex).vsize) * 1200n);
    }
    expect(backend.broadcast).not.toHaveBeenCalled();
  });

  it('round-trips 16 signed PQ roles through the animated QR and text formats', async () => {
    const { chain, wallet, alice, cash, role, rows } = await setup();
    const owners = groupRoles('TEAM', 16);
    const group = createVault({ roles: owners, payments: owners.length });
    cash(group.pay.address);
    // A wallet can accumulate more than one vote through transfers.
    owners.forEach(name => role(alice, name));
    const p = await propose(chain, group, { kind: 'payment', amount: String(COIN), to: recv(1) }, owners);
    const signed = await signProposal(chain, group, p, wallet);
    const text = encodeProposal(signed);
    expect(text.length).toBeGreaterThan(79000);
    expect(text.length).toBeLessThan(MAX_PROPOSAL_CHARS);
    expect(() => parseProposal(group, text.padEnd(MAX_PROPOSAL_CHARS + 1))).toThrow();
    const decoder = new BlueURDecoder();
    vaultFrames(text)
      .reverse()
      .forEach(frame => decoder.receivePart(frame));
    expect(decoder.isComplete()).toBe(true);
    const roundTrip = parseProposal(group, decoder.toString());
    expect(roundTrip).toEqual(signed);
    const { hex } = await finalizeProposal(chain, group, roundTrip);
    const tx = parseTransaction(hex);
    expect(tx.inputs).toHaveLength(17);
    // Reusing a role after a large payment must keep the previous txid and
    // owner output without embedding all previous witnesses again.
    const txid = computeTxid(hex);
    rows.push({ ...rows[1], txid, outputIndex: 2, hex, script: tx.outputs[2].scriptPubKeyHex });
    const coin = await chain.coin({ txid, vout: 2 });
    expect(coin.asset).toBe(owners[0]);
    expect(computeTxid(coin.previousTx)).toBe(txid);
    expect(coin.previousTx.length).toBeLessThan(hex.length / 10);
  });
});

describe('Public MultiVault votes', () => {
  async function setup(open = false) {
    const data = fixture();
    const { role, cash, backend } = data;
    const a = NeuraiPQWallet.forNetwork('testnet', seed);
    const b = NeuraiHDWallet.forNetwork('testnet', seed);
    a.setBackend({ ...backend, chain: 'xna-pq-test' });
    b.setBackend(backend);
    const [alice] = await a.getAddressesAsync();
    const [bob] = await b.getAddressesAsync();
    cash(ext.pay.address);
    cash(alice);
    cash(bob);
    role(alice, 'ALICE!');
    role(bob, 'BOB!');
    const c = NeuraiECDSAWallet.forNetwork('testnet', seed);
    c.setBackend({ ...backend, chain: 'xna-ecdsa-test' });
    const [carl] = await c.getAddressesAsync();
    role(carl, 'CARL!');
    cash(carl);
    const chain = await connectVault(backend);
    const action = { kind: 'payment', to: recv(6), amount: String(COIN) } as const;
    const draft = open ? await createBallot(chain, ext, action, 12) : await createBallot(chain, ext, action, ['ALICE!', 'BOB!'], 12);
    const plan = draft.plan;
    async function cast(kind: 'approve' | 'announce' | 'recover', second = false) {
      const wallet = second ? b : a;
      const name = second ? 'BOB!' : 'ALICE!';
      const review = await prepareVote(chain, ext, wallet, { kind, role: name, plan });
      const { hex } = await signVote(chain, ext, wallet, review);
      expect(review.tx.fee).toBeGreaterThanOrEqual(BigInt(estimateTransactionSize(hex).vsize) * 1200n);
      data.mineRole(hex, name);
      return hex;
    }
    return { ...data, chain, alice, bob, carl, a, b, c, action, draft, plan, cast };
  }

  it.each([
    [0, 1],
    [0, 2],
    [1, 2],
  ])('executes an open payment with roles %i and %i, even without the third owner', async (first, second) => {
    const { a, b, c, chain, plan, action, rows, mineRole, backend, draft } = await setup(true);
    const wallets = [a, b, c];
    expect(plan.roles).toEqual(ext.pay.roles);
    expect(plan.open).toBe(true);
    const pair = [first, second];
    const missing = ext.pay.roles[3 - first - second];
    rows.splice(
      rows.findIndex(row => row.assetName === missing),
      1,
    );
    const returns = [];
    for (const i of pair) {
      const role = ext.pay.roles[i];
      const vote = await prepareVote(chain, ext, wallets[i], { kind: 'approve', role, plan });
      returns.push(transfer(vote.holder, role));
      mineRole((await signVote(chain, ext, wallets[i], vote)).hex, role);
      expect((await scanBallots(chain, ext)).pending).toEqual([plan]);
      if (i === first) await expect(executeBallot(chain, ext, draft)).rejects.toThrow('Not enough votes');
    }
    const ready = await inspectBallot(chain, ext, plan);
    expect(ready.unavailable).toEqual([missing]);
    expect(ready.plan.hash).toEqual(draft.plan.hash);
    expect(ready.tx.change).toBe(draft.tx.change);
    expect(ready.tx.fee).toBe(draft.tx.fee);
    const { hex } = await executeBallot(chain, ext, ready);
    expect(parseTransaction(hex).outputs).toEqual([
      createXnaOutput(ext.pay.address, ready.tx.change),
      createXnaOutput(action.to, COIN),
      ...returns,
    ]);
    expect(ready.tx.fee).toBeGreaterThanOrEqual(BigInt(estimateTransactionSize(hex).vsize) * 1200n);
    expect(backend.broadcast).not.toHaveBeenCalled();
  });

  it.each([
    [0, 1],
    [0, 2],
    [1, 2],
  ])('collects independent availability from roles %i and %i before separate joint signatures', async (first, second) => {
    const { chain, action, a, b, c, backend } = await setup(true);
    const wallets = [a, b, c];
    const request = await requestSigners(chain, ext, action);
    const r = await inspect(chain, ext, parseProposal(ext, encodeProposal(request)));
    expect(r.p.availability).toEqual([null, null, null]);
    expect(r.p.points).toHaveLength(1);
    expect(r.psbt).toBe('');
    const reply = await offerToSign(chain, ext, r, wallets[first]);
    await expect(prepareJoint(chain, ext, await inspect(chain, ext, reply))).rejects.toThrow('Not enough responses');
    const other = await offerToSign(chain, ext, r, wallets[second]);
    const messages = chatParts(ext, other, 1024)
      .reverse()
      .map(message => ({ message, sender: 'member' }));
    const { p } = chatInbox(ext, messages)[0];
    const joined = merge(reply, p);
    expect(joined).toEqual(merge(p, reply));
    await expect(signProposal(chain, ext, joined, wallets[first])).rejects.toThrow('before signing');
    await expect(finalizeProposal(chain, ext, joined)).rejects.toThrow('Not enough signatures');
    const prepared = await prepareJoint(chain, ext, await inspect(chain, ext, joined));
    expect(prepared.signatures).toEqual([null, null]);
    expect(replacesRequest(prepared, joined)).toBe(true);
    expect(replacesRequest(prepared, { ...joined, txid: '00'.repeat(32) })).toBe(false);
    expect(prepared.points.slice(0, 1)).toEqual(request.points);
    const reviewed = await inspect(chain, ext, prepared);
    expect(reviewed.participants.map(coin => coin.asset)).toEqual([ext.pay.roles[first], ext.pay.roles[second]]);
    const one = await signProposal(chain, ext, prepared, wallets[first]);
    const two = await signProposal(chain, ext, prepared, wallets[second]);
    const { hex } = await finalizeProposal(chain, ext, merge(one, two));
    expect(parseTransaction(hex).outputs).toContainEqual(createXnaOutput(action.to, COIN));
    expect(backend.broadcast).not.toHaveBeenCalled();
  });

  it('rejects forged availability, cross-payment proofs and stale owners', async () => {
    const { chain, action, a, b, rows, role } = await setup(true);
    const request = await requestSigners(chain, ext, action);
    const r = await inspect(chain, ext, request);
    const signed = await offerToSign(chain, ext, r, a);
    const other = await requestSigners(chain, ext, { ...action, amount: '200000000' });
    expect(() => parseProposal(ext, encodeProposal({ ...signed, action: other.action }))).toThrow('request ID');
    await expect(inspect(chain, ext, { ...other, availability: signed.availability })).rejects.toThrow('availability');
    const forged = { ...signed, availability: [null, { ...signed.availability![0]!, point: request.points[0] }, null] };
    expect((await inspect(chain, ext, forged)).p.availability).toEqual([null, null, null]);
    const ready = await inspect(chain, ext, merge(signed, await offerToSign(chain, ext, r, b)));
    rows.splice(
      rows.findIndex(row => row.assetName === 'ALICE!'),
      1,
    );
    role(recv(8), 'ALICE!');
    await expect(prepareJoint(chain, ext, ready)).rejects.toThrow('Not enough responses');
  });

  it('returns all concurrent votes, refuses late approvals and pins the reviewed execution', async () => {
    const { chain, plan, a, b, c, alice, bob, carl, mineRole, draft } = await setup(true);
    const txs = [];
    for (const [i, wallet] of [a, b, c].entries()) {
      const preview = await prepareVote(chain, ext, wallet, { kind: 'approve', role: ext.pay.roles[i], plan });
      txs.push((await signVote(chain, ext, wallet, preview)).hex);
    }
    mineRole(txs[0], 'ALICE!');
    mineRole(txs[1], 'BOB!');
    const ready = await inspectBallot(chain, ext, plan);
    await expect(prepareVote(chain, ext, c, { kind: 'approve', role: 'CARL!', plan })).rejects.toThrow('Already approved');
    mineRole(txs[2], 'CARL!');
    await expect(executeBallot(chain, ext, ready)).rejects.toThrow('Transaction changed');
    const all = await inspectBallot(chain, ext, plan);
    expect(all.tx.fee).toBe(draft.tx.fee);
    const { hex } = await executeBallot(chain, ext, all);
    expect(parseTransaction(hex).outputs.slice(-3)).toEqual([transfer(alice, 'ALICE!'), transfer(bob, 'BOB!'), transfer(carl, 'CARL!')]);
    expect(all.tx.fee).toBeGreaterThanOrEqual(BigInt(estimateTransactionSize(hex).vsize) * 1200n);
  });

  it('distinguishes open announcements from votes and recovers after expiry without the original funds', async () => {
    const { cast, plan, ledger, chain, rows, alice, action } = await setup(true);
    await cast('announce');
    expect(await scanBallots(chain, ext)).toMatchObject({ pending: [plan], votes: [] });
    await expect(inspectBallot(chain, ext, { ...plan, roles: plan.roles.slice(0, 2) })).rejects.toThrow('Unexpected voter');
    await expect(inspectBallot(chain, ext, { ...plan, action: { ...action, to: recv(9) } })).rejects.toThrow('changed');
    await expect(inspectBallot(chain, ext, { ...plan, action: { ...action, amount: '1' } })).rejects.toThrow('changed');
    await expect(inspectBallot(chain, ext, { ...plan, T: plan.T + 1 })).rejects.toThrow('changed');
    await cast('approve', true);
    await cast('approve');
    ledger.index = false;
    ledger.height = plan.T;
    rows.shift();
    const inbox = await scanBallots(chain, ext);
    expect(inbox.votes).toHaveLength(2);
    expect(inbox.pending).toHaveLength(0);
    expect(parseTransaction(await cast('recover')).outputs).toContainEqual(transfer(alice, 'ALICE!'));
  });

  it('allows the other roles to approve a new payment while one role is locked elsewhere', async () => {
    const { cast, chain, b, c, action, mineRole, plan, ledger, rows } = await setup(true);
    await cast('announce');
    const second = await createBallot(chain, ext, { ...action, amount: '200000000' }, 15);
    await cast('approve');
    const waiting = await inspectBallot(chain, ext, second.plan);
    expect(waiting.unavailable).toEqual(['ALICE!']);
    expect(waiting.voters.every(p => !p.vote)).toBe(true);
    for (const [roleName, wallet] of [
      ['BOB!', b],
      ['CARL!', c],
    ] as const) {
      const preview = await prepareVote(chain, ext, wallet, { kind: 'approve', role: roleName, plan: second.plan });
      mineRole((await signVote(chain, ext, wallet, preview)).hex, roleName);
    }
    const ready = await inspectBallot(chain, ext, second.plan);
    const { hex } = await executeBallot(chain, ext, ready);
    expect(parseTransaction(hex).outputs).toContainEqual(createXnaOutput(action.to, 2n * COIN));
    expect((await chain.holder('ALICE!', true)).voteHash).toBe(plan.hash);
    expect(ledger.height).toBeLessThan(plan.T);
    expect(rows.filter(row => row.assetName === 'ALICE!')).toHaveLength(1);
  });

  it('finds older announcements through NIP-048 and ignores mismatched content and expired entries', async () => {
    const { cast, plan, ledger, chain, a, action, mineRole } = await setup();
    await cast('announce');
    const second = await createBallot(chain, ext, { ...action, amount: '200000000' }, plan.roles, 20);
    const req = await prepareVote(chain, ext, a, { kind: 'announce', role: 'ALICE!', plan: second.plan });
    mineRole((await signVote(chain, ext, a, req)).hex, 'ALICE!');
    const inbox = await scanBallots(chain, ext);
    expect(inbox.pending).toHaveLength(2);
    expect(inbox.pending).toContainEqual(plan);
    ledger.notices[0].op_return_matches = false;
    expect((await scanBallots(chain, ext)).pending).toEqual([second.plan]);
    ledger.notices[0].op_return_matches = true;
    ledger.height = plan.T - 1;
    await expect(cast('approve')).rejects.toThrow('Not enough blocks remaining');
    ledger.height = plan.T;
    expect((await scanBallots(chain, ext)).pending).toEqual([second.plan]);
  });
  it('distinguishes an announcement from an approval and executes only after both locks are confirmed', async () => {
    const { chain, cast, plan, alice, bob, backend, ledger, draft, action, a } = await setup();
    await expect(executeBallot(chain, ext, draft)).rejects.toThrow('Not enough votes');
    await expect(inspectBallot(chain, ext, { ...plan, action: { ...action, amount: '1' } })).rejects.toThrow('changed');
    await expect(inspectBallot(chain, ext, { ...plan, T: plan.T + 1 })).rejects.toThrow('changed');
    await expect(prepareVote(chain, ext, a, { kind: 'approve', role: 'BOB!', plan })).rejects.toThrow('Not your role');
    await cast('announce');
    expect(ledger.notices).toHaveLength(1);
    expect(await scanBallots(chain, ext)).toMatchObject({ pending: [plan], votes: [], index: true });
    expect((await chain.holder('ALICE!')).address).toBe(alice);
    await cast('approve');
    ledger.index = false;
    const inbox = await scanBallots(chain, ext);
    expect(inbox.index).toBe(false);
    expect(inbox.pending).toEqual([plan]);
    expect(inbox.votes.map(x => x.role)).toEqual(['ALICE!']);
    await expect(chain.holder('ALICE!')).rejects.toThrow();
    await expect(executeBallot(chain, ext, draft)).rejects.toThrow('Not enough votes');
    await cast('approve', true);
    const ready = await inspectBallot(chain, ext, plan);
    const { hex } = await executeBallot(chain, ext, ready);
    const tx = parseTransaction(hex);
    expect(tx.outputs).toContainEqual(transfer(alice, 'ALICE!'));
    expect(tx.outputs).toContainEqual(transfer(bob, 'BOB!'));
    expect(tx.outputs).toContainEqual(createXnaOutput(action.to, COIN));
    expect(ready.tx.change).toBe(7n * COIN - ready.tx.fee);
    expect(tx.outputs).toContainEqual(createXnaOutput(ext.pay.address, ready.tx.change));
    expect(ready.tx.fee).toBeGreaterThanOrEqual(BigInt(estimateTransactionSize(hex).vsize) * 1200n);
    expect(backend.broadcast).not.toHaveBeenCalled();
  });
  it('allows a safe return after timeout even if the original vault input is spent and the channel index is down', async () => {
    const { chain, cast, plan, alice, ledger, rows, draft } = await setup();
    await cast('approve');
    await expect(cast('recover')).rejects.toThrow('cannot be returned');
    ledger.index = false;
    ledger.height = plan.T;
    rows.shift();
    const inbox = await scanBallots(chain, ext);
    expect(inbox.pending).toEqual([]);
    expect(inbox.votes[0].back).toBe(alice);
    await expect(executeBallot(chain, ext, draft)).rejects.toThrow('Expired');
    const tx = parseTransaction(await cast('recover'));
    expect(tx.outputs).toContainEqual(transfer(alice, 'ALICE!'));
    expect((await chain.holder('ALICE!')).address).toBe(alice);
  });
  it('exchanges a PQ approval through encrypted DePIN group messages without trusting chat membership as a vote', async () => {
    const { chain, action, a, b } = await setup();
    const p = await propose(chain, ext, action, ['ALICE!', 'BOB!']);
    const first = await signProposal(chain, ext, p, a);
    const node = await fakePool({ maxRecipients: 20, complete: true });
    const pool = await node.verified();
    const frames = chatParts(ext, first, 1024);
    expect(frames.length).toBeGreaterThan(1);
    for (const [i, message] of frames.entries()) {
      expect(Buffer.byteLength(message)).toBeLessThanOrEqual(1024);
      await sendDepinGroupMessage({
        call: node.call,
        pool,
        identity: node.legacy,
        token: '&TEST/NEWS',
        network: 'testnet',
        message,
        timestamp: 1700000000 + i,
      });
    }
    const group = await Promise.all(
      node.messages.map(async msg => ({ sender: msg.sender, message: (await openStored(msg, '88'.repeat(32)))! })),
    );
    expect(chatInbox(ext, group.slice(1))).toEqual([]);
    expect(chatInbox(ext, [{ ...group[0], sender: 'other' }, ...group.slice(1)])).toEqual([]);
    expect(chatInbox(ext, [{ ...group[0], message: group[0].message + '?' }, ...group.slice(1)])).toEqual([]);
    expect(
      chatInbox(
        ext,
        group.map(m => ({ ...m, messageType: 'private' })),
      ),
    ).toEqual([]);
    expect(chatInbox(v, group)).toEqual([]);
    const recovered = chatInbox(ext, [...group.reverse(), group[0]]);
    expect(recovered).toHaveLength(1);
    expect(recovered[0].p).toEqual(first);
    await expect(finalizeProposal(chain, ext, recovered[0].p)).rejects.toThrow('Not enough signatures');
    const signed = await signProposal(chain, ext, recovered[0].p, b);
    expect((await finalizeProposal(chain, ext, signed)).hex.length).toBeGreaterThan(5000);
  });
});

it('resumes DePIN at the first missing receipt and restarts when the signed batch changes', async () => {
  const progress = { first: '', next: 0 };
  const arrived: string[] = [];
  const post = jest.fn(async (s: string) => {
    arrived.push(s);
  });
  const parts = ['start', 'middle', 'last'];
  const fail = jest.fn().mockResolvedValueOnce('ok').mockRejectedValueOnce(Error('try later'));
  await expect(sendChatParts(parts, progress, fail, () => {})).rejects.toThrow('try later');
  expect(progress.next).toBe(1);
  await sendChatParts(parts, progress, post, () => {});
  expect(arrived).toEqual(['middle', 'last']);
  progress.next = 1;
  await sendChatParts(['updated', 'new'], progress, post, () => {});
  expect(arrived.slice(-2)).toEqual(['updated', 'new']);
});
