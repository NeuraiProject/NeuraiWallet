import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { address } from 'bitcoinjs-lib';
import { mnemonicToSeedSync } from 'bip39';
import { computeTxid, createPaymentTransaction, parseTransaction } from '@neuraiproject/neurai-create-transaction';
import { createLocalWallet, PROFILE, TESTNET, type Rpc } from '@neuraiproject/neurai-privacy';
import { bip39Seed } from '../../blue_modules/neurai/depinMsg';
import { PrivacyHostBridge, publicQuery } from '../../blue_modules/neurai/privacy/bridge';
import { SeldonChain } from '../../blue_modules/neurai/privacy/chain';
import { privateReader, reviewAccount, verifyDisclosure } from '../../blue_modules/neurai/privacy/disclosure';
import { PendingPayment } from '../../blue_modules/neurai/privacy/pending';
import { PRIVACY_TX_TAGS_PREFIX, privacyTxKind, tagPrivacyTxs } from '../../blue_modules/neurai/privacy/txTags';
import {
  exactCoin,
  fundingAddresses,
  payoutScript,
  SELDON_POOL_ID,
  signDeposit,
  supportsSeldon,
  terms,
  type PoolRpc,
} from '../../blue_modules/neurai/privacy/wallet';
import { NeuraiHDWallet } from '../../class/wallets/neurai-hd-wallet';
import { NeuraiECDSAWallet } from '../../class/wallets/neurai-ecdsa-wallet';
import { NeuraiPQWallet } from '../../class/wallets/neurai-pq-wallet';
import { NeuraiHardwareWallet } from '../../class/wallets/neurai-hardware-wallet';
import { useSeldon } from '../../hooks/useSeldon';
import { usePrivacyHost } from '../../components/privacy/PrivacyHost';

jest.mock('../../components/privacy/PrivacyHost', () => ({ usePrivacyHost: jest.fn() }));
jest.mock('../../hooks/context/useStorage', () => ({ useStorage: () => ({ saveToDisk: async () => {} }) }));

const words = 'result pact model attract result puzzle final boss private educate luggage era';
const id = 'ab'.repeat(32);
const seed = mnemonicToSeedSync(words);
const wasm = readFileSync(require.resolve('@neuraiproject/neurai-privacy/seldon.wasm'));
const wallet = NeuraiECDSAWallet.forNetwork('testnet', words);
const activePool = { protocol: 'Seldon', version: 1, profile: PROFILE, active: true };
const mockState: Rpc = async (method, params) => {
  switch (method) {
    case 'getblockchaininfo':
      return { chain: 'test', seldon: { activation_height: 10, active_for_next_block: true, active_at_tip: true } };
    case 'getseldonstate':
      return { ...activePool, height: 10, blockhash: id };
    case 'getblockhash':
      return params[0] === 0 ? TESTNET : params[0] === 9 ? 'bc'.repeat(32) : id;
    case 'getbestblockhash':
      return id;
    case 'getblock':
      return { height: 10, hash: id, previousblockhash: 'bc'.repeat(32), tx: [] };
    default:
      throw new Error('Unexpected public method ' + method);
  }
};
beforeAll(() => {
  if (!globalThis.crypto?.getRandomValues) Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
});

describe('Seldon testnet boundary', () => {
  it('keeps mainnet and devices out, and excludes Legacy from direct funding and payout', async () => {
    const legacy = NeuraiHDWallet.forNetwork('testnet', words);
    expect(supportsSeldon(legacy)).toBe(true);
    expect(supportsSeldon(wallet)).toBe(true);
    expect(supportsSeldon(new NeuraiHardwareWallet())).toBe(false);
    expect(supportsSeldon(NeuraiPQWallet.forNetwork('mainnet', words))).toBe(false);
    await expect(fundingAddresses(legacy, false)).rejects.toThrow();
    const old = await legacy.getStaticReceiveAddress();
    expect(() => payoutScript(old)).toThrow();
    const main = await NeuraiECDSAWallet.forNetwork('mainnet', words).getStaticReceiveAddress();
    expect(() => payoutScript(main)).toThrow();
    expect(payoutScript(address.toBase58Check(Buffer.alloc(20, 1), 196))).toBe('a914' + '01'.repeat(20) + '87');
    expect(payoutScript(await wallet.getStaticReceiveAddress())).toMatch(/^5320/);
    expect(payoutScript(await NeuraiPQWallet.forNetwork('testnet', words).getStaticReceiveAddress())).toMatch(/^5220/);
  });
  it('uses the same normalized BIP39 words as DePIN and preserves passphrase spacing', () => {
    expect(Buffer.from(bip39Seed('  ' + words.toUpperCase().replace(/ /g, '   '), ' A '))).toEqual(mnemonicToSeedSync(words, ' A '));
    expect(Buffer.from(bip39Seed(words, 'A'))).not.toEqual(mnemonicToSeedSync(words, ' A '));
  });
  it('accepts fractional XNA and only the five fee levels, with exact base units', () => {
    expect(terms('0,00000001', '10000000')).toEqual({ amount: '1', total: '10000001' });
    expect(terms('90071992.54740993', '160000000').amount).toBe('9007199254740993');
    for (const amount of ['0', '-1', '1.000000001', '1e2', '21000000000']) expect(() => terms(amount, '10000000')).toThrow();
    expect(() => terms('1', '10000')).toThrow();
  });
  it.each([
    ['ECDSA', wallet],
    ['PQ', NeuraiPQWallet.forNetwork('testnet', words)],
  ] as const)(
    'checks outpoint, unspent script, amount and carrier before signing a real local %s deposit',
    async (_kind, source) => {
      const owner = await source.getStaticReceiveAddress();
      const previousTx = createPaymentTransaction({
        inputs: [{ txid: id, vout: 1 }],
        payments: [{ address: owner, valueSats: 110000000n }],
      }).rawTx;
      const script = payoutScript(owner);
      const txid = computeTxid(previousTx);
      const rows = jest
        .spyOn(source, 'listOwnUtxos')
        .mockResolvedValue([{ address: owner, assetName: 'XNA', txid, outputIndex: 0, script, satoshis: '110000000' }]);
      const status = { confirmations: 0, scriptPubKey: { hex: script } };
      const rpc = (async (method: string) => (method === 'gettxout' ? status : previousTx)) as PoolRpc;
      expect(await exactCoin(source, rpc, '110000000')).toBeNull();
      status.confirmations = 2;
      const funding = await exactCoin(source, rpc, '110000000');
      expect(funding?.previousTx).toBe(previousTx);
      const local = await createLocalWallet({ seed, wasm });
      const signer = jest.spyOn(source, 'getSigningKey');
      try {
        await local.sync(mockState);
        const template = local.prepareDeposit(previousTx, 0, '100000000', '10000000');
        await expect(signDeposit(source, template, funding!, '100000001', '10000000')).rejects.toThrow();
        expect(signer).not.toHaveBeenCalled();
        const raw = await signDeposit(source, template, funding!, '100000000', '10000000');
        const signed = parseTransaction(raw);
        expect(signed.inputs[0].witness?.length).toBeGreaterThan(0);
        expect(signed.outputs).toEqual(parseTransaction(template).outputs);
      } finally {
        rows.mockRestore();
        signer.mockRestore();
        local.close();
      }
    },
    60000,
  );
});

describe('Seldon transport', () => {
  it('follows the exact self-payment on a new tip and the timer, then waits for a separate approval', async () => {
    const source = NeuraiECDSAWallet.forNetwork('testnet', words);
    const [owner, change] = await source.listOwnAddresses();
    const funding = createPaymentTransaction({
      inputs: [{ txid: id, vout: 2 }],
      payments: [
        { address: change, valueSats: 100010000000n },
        { address: owner, valueSats: 100010000000n },
      ],
    }).rawTx;
    const fundingId = computeTxid(funding);
    const index = parseTransaction(funding).outputs.findIndex(o => o.scriptPubKeyHex === payoutScript(owner));
    const build = jest.spyOn(source, 'buildSendTransaction').mockResolvedValue({ signedHex: funding, feeSats: 50000n } as never);
    const rows = jest.spyOn(source, 'listOwnUtxos').mockResolvedValue([]);
    const store = new PendingPayment(seed);
    const local = await createLocalWallet({ seed, wasm });
    let read!: Rpc;
    const open = async (_seed: Uint8Array, _accounts: number, transport: Rpc) => {
      read = transport;
    };
    const call = async (method: keyof typeof local, ...args: unknown[]) =>
      method === 'sync' ? local.sync(read) : Reflect.apply(local[method], local, args);
    jest.mocked(usePrivacyHost).mockReturnValue({ open, call } as unknown as PrivacyHostBridge);
    let funded = false,
      spendable = false,
      deposited = false;
    const sent: string[] = [];
    const nextBlock = 'dc'.repeat(32);
    let onTip: (() => Promise<void>) | undefined;
    const rpc = jest.fn(async (method: string, params: unknown[]) => {
      if (method === 'gettxout') {
        if (!spendable || params[0] !== fundingId || params[1] !== index || params[2] !== true) return null;
        return { confirmations: 1, scriptPubKey: { hex: payoutScript(owner) } };
      }
      if (method === 'getrawtransaction') {
        if (!params[1]) return funding;
        if (params[0] === fundingId) return { hex: funding, confirmations: funded ? 1 : 0, blockhash: id };
        return { hex: sent[1], confirmations: deposited ? 1 : 0, blockhash: nextBlock };
      }
      if (method === 'testmempoolaccept') return [{ txid: computeTxid((params[0] as string[])[0]), allowed: true }];
      if (method === 'sendrawtransaction') {
        const raw = String(params[0]);
        if ((await store.load())?.raw !== raw) throw new Error('Unpersisted payment');
        sent.push(raw);
        return computeTxid(raw);
      }
      if (deposited) {
        if (method === 'getseldonstate') return { ...activePool, height: 11, blockhash: nextBlock };
        if (method === 'getbestblockhash' || (method === 'getblockhash' && params[0] === 11)) return nextBlock;
        if (method === 'getblock' && params[0] === nextBlock)
          return { height: 11, hash: nextBlock, previousblockhash: id, tx: [{ txid: computeTxid(sent[1]), hex: sent[1] }] };
      }
      return mockState(method, params);
    });
    jest.spyOn(source, 'getBackend').mockReturnValue({
      kind: 'wss',
      rpc,
      onChainTip: (fn: typeof onTip) => {
        onTip = fn;
        return () => {
          onTip = undefined;
        };
      },
    } as never);
    let pool!: ReturnType<typeof useSeldon>;
    let renderer!: TestRenderer.ReactTestRenderer;
    function Probe() {
      // eslint-disable-next-line react-hooks/globals -- expose hook results to the test
      pool = useSeldon(source, 0);
      return null;
    }
    const mount = () =>
      act(async () => {
        renderer = TestRenderer.create(React.createElement(Probe));
      });
    const tick = () =>
      act(async () => {
        await jest.advanceTimersByTimeAsync(15000);
      });
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      await mount();
      await act(async () => pool.prepare({ action: 'deposit', input: '1000', fee: '10000000', destination: pool.address, reusePQ: false }));
      expect(pool.preview).toMatchObject({
        action: 'funding',
        amount: '100010000000',
        deposit: { amount: '100000000000', fee: '10000000' },
      });
      await act(async () => pool.publish(async () => true));
      expect(sent).toEqual([funding]);
      expect(pool.progress).toBe('waiting');
      const scans = () => rpc.mock.calls.filter(([method]) => method === 'getseldonstate').length;
      const before = scans();
      await tick();
      expect(scans()).toBe(before);
      const oldListener = onTip!;
      await act(async () => renderer.unmount());
      expect(onTip).toBeUndefined();
      await oldListener();
      await mount();
      expect(pool.pending?.txid).toBe(fundingId);
      funded = true;
      await act(async () => onTip!());
      expect(pool.progress).toBe('unavailable');
      expect(pool.preview).toBeNull();
      spendable = true;
      await tick();
      expect(pool.preview).toMatchObject({
        action: 'deposit',
        amount: '100000000000',
        fee: '10000000',
        funding: { txid: fundingId, vout: index },
      });
      expect(onTip).toBeUndefined();
      expect((await store.load())?.txid).toBe(fundingId);
      await act(async () => pool.publish(async () => false));
      expect(sent).toHaveLength(1);
      expect(build).toHaveBeenCalledTimes(1);
      expect(rows).toHaveBeenCalledTimes(1);
      await act(async () => pool.publish(async () => true));
      expect(sent).toHaveLength(2);
      expect(parseTransaction(sent[1]).inputs[0]).toMatchObject({ txid: fundingId, vout: index });
      expect((await store.load())?.txid).toBe(computeTxid(sent[1]));
      deposited = true;
      await act(async () => onTip!());
      expect(pool.pending).toBeNull();
      expect(pool.completed?.txid).toBe(computeTxid(sent[1]));
      expect(pool.snapshot?.balance.confirmed).toBe('100000000000');
      expect(onTip).toBeUndefined();
      expect(await store.load()).toBeNull();
    } finally {
      await act(async () => renderer.unmount());
      jest.useRealTimers();
      local.close();
      await store.load().then(p => p && store.clear(p.txid));
      store.close();
    }
  }, 60000);
  it('recovers a lost broadcast response on reopen and clears the pending deposit only on the confirmed branch', async () => {
    const owner = await wallet.getStaticReceiveAddress();
    const previousTx = createPaymentTransaction({
      inputs: [{ txid: id, vout: 2 }],
      payments: [{ address: owner, valueSats: 110000000n }],
    }).rawTx;
    const script = payoutScript(owner);
    const txid = computeTxid(previousTx);
    const blockhash = 'dc'.repeat(32);
    let confirmed = false;
    let stored = '';
    let broadcast = '';
    const store = new PendingPayment(seed);
    const rpc = jest.fn(async (method: string, params: unknown[]) => {
      if (method === 'gettxout') return { confirmations: 1, scriptPubKey: { hex: script } };
      if (method === 'getrawtransaction') {
        if (params[0] === txid) return previousTx;
        return { hex: broadcast, confirmations: confirmed ? 1 : 0, blockhash };
      }
      if (method === 'testmempoolaccept') return [{ txid: computeTxid((params[0] as string[])[0]), allowed: true }];
      if (method === 'sendrawtransaction') {
        stored = (await store.load())?.raw ?? '';
        broadcast = String(params[0]);
        throw new Error('Dropped reply');
      }
      if (confirmed) {
        if (method === 'getseldonstate') return { ...activePool, height: 11, blockhash };
        if (method === 'getbestblockhash' || (method === 'getblockhash' && params[0] === 11)) return blockhash;
        if (method === 'getblock' && params[0] === blockhash)
          return { height: 11, hash: blockhash, previousblockhash: id, tx: [{ hex: broadcast, txid: computeTxid(broadcast) }] };
      }
      return mockState(method, params);
    });
    const backend = jest.spyOn(wallet, 'getBackend').mockReturnValue({ kind: 'wss', rpc } as never);
    const rows = jest
      .spyOn(wallet, 'listOwnUtxos')
      .mockResolvedValue([{ address: owner, assetName: 'XNA', txid, outputIndex: 0, script, satoshis: '110000000' }]);
    let pool!: ReturnType<typeof useSeldon>;
    let renderer!: TestRenderer.ReactTestRenderer;
    let local!: Awaited<ReturnType<typeof createLocalWallet>>;
    function Probe() {
      // eslint-disable-next-line react-hooks/globals -- expose hook results to the test
      pool = useSeldon(wallet, 0);
      return null;
    }
    const mount = async () => {
      local = await createLocalWallet({ seed, wasm });
      let read!: Rpc;
      const open = jest.fn(async (bytes: Uint8Array, accounts: number, transport: Rpc) => {
        expect(Buffer.from(bytes)).toEqual(seed);
        expect(accounts).toBe(1);
        read = transport;
      });
      const call = async (method: keyof typeof local, ...args: unknown[]) =>
        method === 'sync' ? local.sync(read) : Reflect.apply(local[method], local, args);
      jest.mocked(usePrivacyHost).mockReturnValue({ open, call } as unknown as PrivacyHostBridge);
      await act(async () => {
        renderer = TestRenderer.create(React.createElement(Probe));
      });
      expect(open.mock.calls[0][0].every(b => b === 0)).toBe(true);
      expect(pool.error).toBe('');
    };
    const unmount = async () => {
      await act(async () => renderer.unmount());
      local.close();
    };
    try {
      await mount();
      await act(async () => pool.prepare({ action: 'deposit', input: '1', fee: '10000000', destination: pool.address, reusePQ: false }));
      const payment = pool.preview;
      expect(payment?.amount).toBe('100000000');
      expect(broadcast).toBe('');
      await act(async () => pool.publish(async () => true));
      expect(pool.progress).toBe('waiting');
      expect(pool.error).toBe('');
      expect(stored).toBe(payment?.raw);
      expect(broadcast).toBe(stored);
      await unmount();
      await mount();
      expect(pool.pending).toEqual(payment);
      confirmed = true;
      await act(async () => pool.refresh());
      expect(pool.snapshot?.balance.confirmed).toBe('100000000');
      expect(wallet.getPrivacyPoolBalance(SELDON_POOL_ID)?.sats).toBe(100000000n);
      expect(await store.load()).toBeNull();
      expect(rpc.mock.calls.filter(([m]) => m === 'sendrawtransaction')).toHaveLength(1);
      rpc.mockRejectedValueOnce(new Error('Offline'));
      await act(async () => pool.refresh());
      expect(pool.snapshot).toBeNull();
      expect(wallet.getPrivacyPoolBalance(SELDON_POOL_ID)).toBeNull();
    } finally {
      await unmount();
      rows.mockRestore();
      backend.mockRestore();
      store.close();
    }
  }, 60000);
  it('rejects secret or unexpected arguments and propagates worker closure', async () => {
    const send = jest.fn();
    const rpc = jest.fn(mockState);
    const bridge = new PrivacyHostBridge({ send });
    const opened = bridge.open(seed, 1, rpc);
    expect(send).not.toHaveBeenCalled();
    bridge.receive('{"ready":true}');
    bridge.receive('{"id":1}');
    await opened;
    bridge.receive(JSON.stringify({ request: 2, method: 'importprivateviewkey', params: ['xsview1'] }));
    expect(rpc).not.toHaveBeenCalled();
    expect(publicQuery('getblockhash', [0, 'xsview1'])).toBe(false);
    expect(publicQuery('getblock', [id, 3])).toBe(false);
    expect(publicQuery('getseldonstate', [PROFILE])).toBe(true);
    expect(publicQuery('sendrawtransaction', ['00'])).toBe(false);
    const scan = bridge.call('sync');
    bridge.crashed();
    await expect(scan).rejects.toThrow(/stopped/);
    await expect(bridge.call('address')).rejects.toThrow(/closed/);
  });
  it('only accepts bounded public ranges and rechecks the persistent prefix on reorg', async () => {
    expect(publicQuery('getseldonupdates', [10, 4105])).toBe(true);
    for (const bad of [
      [10, 4106],
      [10, 9],
      [9, 9],
      [10, 10, 'key'],
      ['10', 10],
      [10, 10.1],
    ]) {
      expect(publicQuery('getseldonupdates', bad)).toBe(false);
    }
    const saved = new Map<string, string>();
    const storage = {
      getItem: async (key: string) => saved.get(key) ?? null,
      setItem: async (key: string, value: string) => {
        saved.set(key, value);
      },
      removeItem: async (key: string) => {
        saved.delete(key);
      },
    };
    let hash = id;
    const rpc = jest.fn(async (m: string, params: unknown[]) => {
      if (m === 'getseldonstate') return { ...activePool, height: 4105, blockhash: hash, updates_max_blocks: 4096, leaves: 1 };
      if (m === 'getbestblockhash') return hash;
      if (m === 'getseldonupdates')
        return {
          format: 'seldon-updates-v1',
          genesis: TESTNET,
          activation_height: 10,
          profile: PROFILE,
          startheight: 10,
          endheight: 4105,
          previousblockhash: 'bc'.repeat(32),
          blockhash: hash,
          leaves: 1,
          spent: 0,
          blocks: [{ height: 10, hash: id, previousblockhash: 'bc'.repeat(32), tx: [{ txid: id, hex: 'abcd', extra: 'unexpected' }] }],
          extra: 'unexpected',
        };
      return mockState(m, params);
    });
    async function replay() {
      const chain = new SeldonChain(rpc as PoolRpc, jest.fn(), {}, storage);
      await chain.read('getseldonstate', [PROFILE]);
      const page = await chain.read('getseldonupdates', [10, 4105]);
      expect(page).toMatchObject({ blockhash: hash });
      await chain.read('getbestblockhash', []);
      chain.close();
    }
    await replay();
    expect(saved.size).toBe(1);
    expect([...saved.values()][0]).not.toContain('unexpected');
    const interrupted = new SeldonChain(rpc as PoolRpc, jest.fn(), {}, storage);
    await interrupted.read('getseldonstate', [PROFILE]);
    rpc.mockRejectedValueOnce(new Error('Offline'));
    await expect(interrupted.read('getbestblockhash', [])).rejects.toThrow('Offline');
    await interrupted.discardPages();
    expect(saved.size).toBe(1);
    interrupted.close();
    await replay();
    expect(rpc.mock.calls.filter(([m]) => m === 'getseldonupdates')).toHaveLength(1);
    hash = 'cc'.repeat(32);
    await replay();
    expect(rpc.mock.calls.filter(([m]) => m === 'getseldonupdates')).toHaveLength(2);
    saved.set([...saved.keys()][0], '{');
    await replay();
    expect(rpc.mock.calls.filter(([m]) => m === 'getseldonupdates')).toHaveLength(3);
  });
  it('pins activation independently of Positronic and checks the anchor before reusing a block', async () => {
    const rpc = jest.fn(mockState);
    const chain = new SeldonChain(rpc as PoolRpc, jest.fn());
    await chain.checkNetwork();
    await chain.read('getblockhash', [10]);
    await chain.read('getblock', [id, 2]);
    await chain.read('getseldonstate', [PROFILE]);
    await chain.read('getblockhash', [10]);
    await chain.read('getblock', [id, 2]);
    expect(rpc.mock.calls.filter(([m]) => m === 'getblock')).toHaveLength(1);
    rpc.mockImplementation(async (m, p) => (m === 'getblockhash' && p[0] === 10 ? 'cd'.repeat(32) : mockState(m, p)));
    await expect(chain.checkBranch({ height: 10, blockhash: id })).rejects.toThrow(/branch/);
    await chain.read('getseldonstate', [PROFILE]);
    expect(await chain.read('getblockhash', [10])).toBe('cd'.repeat(32));
    rpc.mockImplementation(async (m, p) => (m === 'getblockchaininfo' ? { chain: 'test', positronic: { active: true } } : mockState(m, p)));
    await expect(chain.checkNetwork()).rejects.toThrow();
  });
  it('only permits discard after a definite missing-transaction response', async () => {
    const rpc = jest.fn(mockState);
    const chain = new SeldonChain(rpc as PoolRpc, jest.fn());
    await expect(chain.requireAbsent(id)).rejects.toThrow();
    rpc.mockImplementation(async (m, p) => (m === 'getrawtransaction' ? { confirmations: 0 } : mockState(m, p)));
    await expect(chain.requireAbsent(id)).rejects.toThrow(/known/);
    rpc.mockImplementation(async (m, p) =>
      m === 'getrawtransaction'
        ? Promise.reject(Object.assign(new Error('Missing transaction'), { details: { node_code: -5 } }))
        : mockState(m, p),
    );
    await expect(chain.requireAbsent(id)).resolves.toBeUndefined();
  });
  it('keeps the original encrypted transaction across restarts and refuses to replace it', async () => {
    const owner = await wallet.getStaticReceiveAddress();
    const raw = createPaymentTransaction({ inputs: [{ txid: id, vout: 1 }], payments: [{ address: owner, valueSats: 110000000n }] }).rawTx;
    const payment = {
      action: 'funding' as const,
      account: 0,
      raw,
      txid: computeTxid(raw),
      destination: owner,
      amount: '110000000',
      fee: '1000',
      deposit: { amount: '100000000', fee: '10000000' },
    };
    const pending = new PendingPayment(seed);
    await pending.save(payment);
    pending.close();
    const stored = await AsyncStorage.getItem((await AsyncStorage.getAllKeys()).find(key => key.startsWith('seldon_pending_'))!);
    expect(stored).toBeTruthy();
    expect(stored).not.toContain(owner);
    const restored = new PendingPayment(seed);
    expect(await restored.load()).toEqual(payment);
    await expect(restored.save({ ...payment, txid: id })).rejects.toThrow();
    const other = createPaymentTransaction({
      inputs: [{ txid: id, vout: 2 }],
      payments: [{ address: owner, valueSats: 110000000n }],
    }).rawTx;
    await expect(restored.save({ ...payment, txid: computeTxid(other), raw: other })).rejects.toThrow(/pending/);
    await restored.clear(payment.txid);
    expect(await restored.load()).toBeNull();
    restored.close();
    await expect(restored.save(payment)).rejects.toThrow(/closed/);
  });
});
describe('Seldon disclosures', () => {
  it('refuses public and unauthenticated readers', () => {
    for (const url of ['http://localhost', 'https://example.com', 'https://10.0.0.1@site', 'https://010.0.0.1', 'https://172.32.0.1']) {
      expect(() => privateReader({ url, user: 'test', password: 'test' })).toThrow();
    }
    expect(() => privateReader({ url: 'https://localhost', user: 'test', password: '' })).toThrow();
    expect(typeof privateReader({ url: 'https://192.168.1.1:8443', user: 'test', password: 'test' })).toBe('function');
  });
  it('verifies independent terms, rejects a detached block and discloses only a height to the service', async () => {
    const local = await createLocalWallet({ seed, wasm });
    const destination = local.address();
    local.close();
    const host = { call: jest.fn().mockResolvedValue(true) } as unknown as PrivacyHostBridge;
    const chain = jest.fn(mockState);
    const proof = { destination, genesis: TESTNET, profile: PROFILE, amount: '1', height: 10, txid: id, proof: id, blockhash: id };
    expect(await verifyDisclosure(host, chain, JSON.stringify(proof), destination, '1')).toBe(false);
    expect(await verifyDisclosure(host, chain, JSON.stringify(proof), destination, '0.00000001')).toBe(true);
    expect(chain.mock.calls).toEqual([['getblockhash', [10]]]);
    chain.mockResolvedValue('00'.repeat(32));
    expect(await verifyDisclosure(host, chain, JSON.stringify(proof), destination, '0.00000001')).toBe(false);
  });
  it('checks report arithmetic and partial events, forgetting every temporary session even on failure', async () => {
    const local = await createLocalWallet({ seed, wasm });
    const account = local.address();
    const key = local.exportAuditKey();
    const view = local.exportViewKey();
    local.close();
    const chain = jest.fn(mockState);
    const report = {
      format: 'seldon-audit-report-v1',
      scope: 'one_account_confirmed_only',
      unit: 'XNA_base_units',
      genesis: TESTNET,
      profile: PROFILE,
      activation_height: 10,
      address: account,
      access: 'audit',
      startheight: 10,
      endheight: 10,
      blockhash: id,
      events: [
        { height: 10, txid: id, action: 1, receipts: [{ slot: 0, amount: '100000000' }] },
        {
          height: 10,
          txid: 'de'.repeat(32),
          action: 4,
          receipts: [{ slot: 1, amount: '60000000' }],
          spent_notes: [{ txid: id, slot: 0, amount: '100000000' }],
          pool_fee: '10000000',
          sent: '30000000',
          destination: account,
        },
      ],
      partial_events: 0,
      opening_balance: '0',
      received_including_change: '160000000',
      spent_notes_total: '100000000',
      closing_balance: '60000000',
    };
    const incoming = {
      format: 'seldon-scan-v1',
      scope: report.scope,
      unit: report.unit,
      genesis: TESTNET,
      profile: PROFILE,
      activation_height: 10,
      address: account,
      access: 'incoming',
      startheight: 10,
      endheight: 10,
      blockhash: id,
      events: [report.events[0]],
      received_including_change: '100000000',
    };
    const reader = jest.fn(async (method: string, params: unknown[]) => {
      if (method === 'importprivateviewkey') return { address: account, access: params[0] === key ? 'audit' : 'incoming', handle: id };
      if (method === 'scanprivateaudit') return incoming;
      if (method === 'exportprivateauditreport') return report;
      if (method === 'forgetprivateviewkey') return true;
      return mockState(method, params);
    });
    const check = () => reviewAccount(reader, chain, key, account, 10, 10);
    expect(await check()).toEqual(report);
    report.partial_events = 1;
    await expect(check()).rejects.toThrow();
    report.partial_events = 0;
    report.closing_balance = '0';
    await expect(check()).rejects.toThrow();
    const scan = () => reviewAccount(reader, chain, view, account, 10, 10);
    expect(await scan()).toEqual(incoming);
    incoming.received_including_change = '100000001';
    await expect(scan()).rejects.toThrow(/inconsistent/);
    incoming.received_including_change = '100000000';
    Object.assign(incoming, { handle: id });
    await expect(scan()).rejects.toThrow(/field/);
    expect(reader.mock.calls.filter(([m]) => m === 'forgetprivateviewkey')).toHaveLength(6);
    expect(chain.mock.calls.every(([m, p]) => m === 'getblockhash' && p[0] === 10)).toBe(true);
  });
});
describe('privacy transaction tags', () => {
  const A = 'aa'.repeat(32);
  const B = 'bb'.repeat(32);
  const C = 'cc'.repeat(32);
  const stored = async (walletId: string) => JSON.parse((await AsyncStorage.getItem(PRIVACY_TX_TAGS_PREFIX + walletId)) ?? 'null');

  it('maps Seldon actions to list kinds', () => {
    expect(privacyTxKind('deposit')).toBe('deposit');
    expect(privacyTxKind('withdraw')).toBe('withdraw');
    expect(privacyTxKind('send')).toBe('other');
    expect(privacyTxKind('funding')).toBe('other');
  });

  it('persists valid txids per wallet and ignores the rest', async () => {
    await tagPrivacyTxs('w1', [
      [A, 'deposit'],
      [null, 'withdraw'],
      ['not-a-txid', 'other'],
    ]);
    await tagPrivacyTxs('w1', [[B, 'withdraw']]);
    await tagPrivacyTxs('w2', [[C, 'other']]);
    expect(await stored('w1')).toEqual({ [A]: 'deposit', [B]: 'withdraw' });
    expect(await stored('w2')).toEqual({ [C]: 'other' });
  });

  it('keeps saved tags and drops a damaged entry', async () => {
    await AsyncStorage.setItem(PRIVACY_TX_TAGS_PREFIX + 'w3', JSON.stringify({ [A]: 'withdraw', [B]: 'bogus', short: 'deposit' }));
    await tagPrivacyTxs('w3', [[C, 'deposit']]);
    expect(await stored('w3')).toEqual({ [A]: 'withdraw', [C]: 'deposit' });

    await AsyncStorage.setItem(PRIVACY_TX_TAGS_PREFIX + 'w4', '{damaged');
    await tagPrivacyTxs('w4', [[A, 'other']]);
    expect(await stored('w4')).toEqual({ [A]: 'other' });
  });
});
