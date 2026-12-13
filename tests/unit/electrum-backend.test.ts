import { EventEmitter } from 'events';
import { Buffer } from 'buffer';
import { MAINNET_GENESIS_HASH, TESTNET_GENESIS_HASH } from '@neuraiproject/neurai-rpc';
import { computeTxid, encodeDestinationScript, parseTransaction, serializeTransaction } from '@neuraiproject/neurai-create-transaction';
import { ElectrumBackend } from '../../blue_modules/neurai/ElectrumBackend';
import { destination } from '../../blue_modules/neurai/electrum/transactions';
import { parseElectrumEndpoint } from '../../blue_modules/neurai/electrum/transport';
import { NeuraiHDWallet } from '../../class/wallets/neurai-hd-wallet';

jest.mock('react-native-tcp-socket', () => ({ connectTLS: jest.fn() }));
const connectTLS: jest.Mock = require('react-native-tcp-socket').connectTLS;
const address = 'NWeC9vTbTHJXMJyWt93CVeD8HQYjc4HMwt';
const hash = '2c44d359634e78c51026e59c5f9fd6d7ef1ccbf867b2d48a27d2082394add5e2';
const script = Buffer.from(encodeDestinationScript(address)).toString('hex');
const large = 10000000000000001n;
const url = 'ssl://electrum.example:50002';
const originalWS = global.WebSocket;

function transaction(amount: bigint, previous = 'f'.repeat(64), output = script) {
  const raw = serializeTransaction({
    version: 2,
    inputs: [{ txid: previous, vout: 0, scriptSigHex: '', sequence: 4294967295 }],
    outputs: [{ valueSats: amount, scriptPubKeyHex: output }],
    locktime: 0,
    vrefin: [],
  });
  return { raw, id: computeTxid(raw) };
}

type Request = { id: number; method: string; params: unknown[] };
const calls: Request[] = [];
let responses: Partial<Record<string, (params: unknown[]) => unknown>>;
let backend: ElectrumBackend;
let socket: EventEmitter;

function reply(line: string) {
  const request: Request = JSON.parse(line);
  calls.push(request);
  const handler = responses[request.method];
  const result = handler?.(request.params);
  return JSON.stringify(
    handler ? { id: request.id, result } : { id: request.id, error: { code: -32601, message: 'Unknown method' } },
    (_, value) => (typeof value === 'bigint' ? '#' + value : value),
  ).replace(/"#(-?\d+)"/g, '$1');
}

beforeEach(() => {
  calls.length = 0;
  responses = {
    'server.version': () => ['electrs-neurai', '1.4'],
    'server.features': () => ({ genesis_hash: MAINNET_GENESIS_HASH, hash_function: 'sha256' }),
    'server.ping': () => null,
    'blockchain.headers.subscribe': () => ({ height: 900 }),
    'blockchain.scripthash.subscribe': () => null,
  };
  connectTLS.mockReset().mockImplementation((_options, opened) => {
    const client = Object.assign(new EventEmitter(), {
      write(line: string) {
        const data = Buffer.from(reply(line) + '\n');
        client.emit('data', data.subarray(0, 7));
        client.emit('data', data.subarray(7));
      },
      destroy() {
        client.emit('close');
      },
    });
    socket = client;
    Promise.resolve().then(opened);
    return client;
  });
  backend = new ElectrumBackend({ chain: 'xna', url });
});

afterEach(() => {
  backend.disconnect();
  global.WebSocket = originalWS;
});

it('rejects insecure, credential-bearing and malformed Electrum endpoints', () => {
  for (const invalid of ['tcp://node:50001', 'ws://node', 'wss://user:pass@node', 'wss://node:99999', 'ssl://node:0', 'ssl://node']) {
    expect(() => parseElectrumEndpoint(invalid)).toThrow();
  }
  expect(parseElectrumEndpoint('tls://node:50002')).toEqual({ type: 'tls', host: 'node', port: 50002 });
});

it('makes no network requests for an empty list or a wrong-network address', async () => {
  await backend.setSubscribedAddresses([]);
  expect(await backend.getUtxos([])).toEqual([]);
  expect(await backend.getAddressHistory([])).toEqual([]);
  expect(await backend.getBalance([])).toBe(0n);
  await expect(backend.getBalance(['tAc2uWDixKv5UwTFnZdzJ3yVo89SSrExES'])).rejects.toThrow('different Neurai network');
  expect(connectTLS).not.toHaveBeenCalled();
});

it('checks genesis before revealing any script hash, even for simultaneous requests', async () => {
  responses['server.features'] = () => ({ genesis_hash: TESTNET_GENESIS_HASH });
  await expect(Promise.all([backend.setSubscribedAddresses([address]), backend.getBalance([address])])).rejects.toThrow('genesis');
  expect(calls.map(c => c.method)).toEqual(['server.version', 'server.features']);
  expect(connectTLS).toHaveBeenCalledTimes(1);
});

it('uses Electrum JSON frames over WSS, negotiates 1.0, and reads testnet header timestamps', async () => {
  const server = 'wss://example.test:60004/electrum';
  responses['server.features'] = () => ({ genesis_hash: TESTNET_GENESIS_HASH });
  responses['server.version'] = () => ['Neurai', '1.0'];
  const header = Buffer.alloc(120);
  header.writeUInt32LE(1712345678, 68);
  responses['blockchain.block.header'] = () => header.toString('hex');
  global.WebSocket = jest.fn(() => {
    const ws = {
      onopen: () => {},
      onmessage: (_e: { data: string }) => {},
      send: (text: string) => ws.onmessage({ data: reply(text) }),
      close: jest.fn(),
    };
    Promise.resolve().then(() => ws.onopen());
    return ws;
  }) as never;
  backend = new ElectrumBackend({ chain: 'xna-test', url: server, authToken: 'must-not-be-sent' });
  expect(await backend.getTipHeight()).toBe(900);
  expect(await backend.ping()).toBe(true);
  expect(await backend.getBlockTimes([900, 900])).toEqual({ 900: 1712345678 });
  expect(global.WebSocket).toHaveBeenCalledWith(server);
  expect(JSON.stringify(calls)).not.toContain('must-not-be-sent');
  expect(connectTLS).not.toHaveBeenCalled();
});

it('sends the reversed SHA256 of the script, deduplicates addresses and preserves exact integer units', async () => {
  responses['blockchain.scripthash.get_balance'] = ([, all]) =>
    all ? { rvn: { confirmed: large }, TOKEN: { confirmed: 123456789 } } : { confirmed: large };
  expect(await backend.getBalance([address, address])).toBe(large);
  expect(calls[2].params).toEqual([hash]);
  expect(await backend.getAssetBalances([address])).toEqual([
    { assetName: 'XNA', balance: large },
    { assetName: 'TOKEN', balance: 123456789n },
  ]);
  expect(calls[3].params).toEqual([hash, true]);
  expect(calls).toHaveLength(4);
});

it('reconstructs receipts, spent outputs, change and unconfirmed debits from verified transactions', async () => {
  const first = transaction(large);
  const change = transaction(6000n, first.id);
  const pending = transaction(1000n, change.id);
  const raws = new Map([first, change, pending].map(tx => [tx.id, tx.raw]));
  responses['blockchain.scripthash.get_history'] = () => [
    { tx_hash: change.id, height: 11 },
    { tx_hash: first.id, height: 10 },
    { tx_hash: pending.id, height: 0 },
  ];
  responses['blockchain.transaction.get'] = ([txid]) => raws.get(String(txid));
  const history = await backend.getAddressHistory([address]);
  expect(history.map(d => d.satoshis)).toEqual([6000n, -large, large]);
  expect(history[1].prevtxid).toBe(first.id);
  expect(await backend.getMempool([address])).toEqual([
    expect.objectContaining({ txid: pending.id, satoshis: 1000n }),
    expect.objectContaining({ txid: pending.id, satoshis: -6000n, prevtxid: change.id, prevout: 0 }),
  ]);
  responses['blockchain.scripthash.get_balance'] = () => ({ rvn: { confirmed: 6000 } });
  expect(await backend.rpc('getaddressbalance', [{ addresses: [address] }, true])).toEqual([
    expect.objectContaining({ assetName: 'XNA', balance: 6000n, received: large + 6000n }),
  ]);
  expect(calls.filter(c => c.method === 'blockchain.transaction.get')).toHaveLength(3);
  responses['blockchain.scripthash.listunspent'] = () => [{ tx_hash: pending.id, tx_pos: 0, height: 0, value: 1000 }];
  expect(await backend.getUtxos([address])).toEqual([]);
  expect(await backend.rpc('gettxout', [pending.id, 0, true])).toEqual({ value: '0.00001', scriptPubKey: { hex: script } });
  expect(await backend.rpc('gettxout', [change.id, 0, true])).toBeNull();
});

it('matches a token output against the asset suffix and excludes native outputs from the token wildcard', async () => {
  const amount = Buffer.alloc(8);
  amount.writeBigUInt64LE(150000000n);
  const payload = Buffer.concat([Buffer.from('xnat'), Buffer.from([5]), Buffer.from('TOKEN'), amount]);
  const assetScript = script + 'c0' + payload.length.toString(16) + payload.toString('hex') + '75';
  const token = transaction(0n, undefined, assetScript);
  responses['blockchain.scripthash.listunspent'] = () => [
    { tx_hash: token.id, tx_pos: 0, height: 18, asset: 'TOKEN', value: 150000000 },
    { tx_hash: transaction(1n).id, tx_pos: 0, height: 18, asset: null, value: 1 },
  ];
  responses['blockchain.transaction.get'] = () => token.raw;
  expect(await backend.rpc('getaddressutxos', [{ addresses: [address], assetName: '*' }])).toEqual([
    expect.objectContaining({ assetName: 'TOKEN', satoshis: 150000000n, script: assetScript }),
  ]);
});

it('rejects altered raw transactions, wrong amounts and duplicate outpoints', async () => {
  const tx = transaction(large);
  const entry = { tx_hash: tx.id, tx_pos: 0, height: 11, value: large };
  responses['blockchain.scripthash.listunspent'] = () => [entry];
  responses['blockchain.transaction.get'] = () => transaction(20n).raw;
  await expect(backend.getUtxos([address])).rejects.toThrow('id mismatch');
  responses['blockchain.transaction.get'] = () => tx.raw;
  responses['blockchain.scripthash.listunspent'] = () => [{ ...entry, value: large - 1n }];
  await expect(backend.getUtxos([address])).rejects.toThrow('prevout mismatch');
  responses['blockchain.scripthash.listunspent'] = () => [entry, entry];
  await expect(backend.getUtxos([address])).rejects.toThrow('repeated');
});

it('refreshes subscriptions on reconnect and emits only changed statuses', async () => {
  const changed = jest.fn(),
    tip = jest.fn();
  backend.onAddressChanged(changed);
  backend.onChainTip(tip);
  await backend.setSubscribedAddresses([address]);
  const update = JSON.stringify({ method: 'blockchain.scripthash.subscribe', params: [hash, 'updated'] });
  const header = JSON.stringify({ method: 'blockchain.headers.subscribe', params: [{ height: 901 }] });
  socket.emit('data', Buffer.from([update, update, header, ''].join('\n')));
  expect(changed).toHaveBeenCalledTimes(1);
  expect(changed).toHaveBeenCalledWith({ address, status: 'updated' });
  expect(tip).toHaveBeenCalledWith(901);
  responses['blockchain.scripthash.subscribe'] = () => 'updated';
  await backend.resumeConnection();
  expect(calls.filter(c => c.method === 'blockchain.scripthash.subscribe')).toHaveLength(2);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(backend.getKnownStatuses()).toEqual({ [address]: 'updated' });
});

it('flags an interrupted subscription and retries only on the chosen service', async () => {
  const update = jest.fn();
  backend.onSyncStatus(update);
  await backend.setSubscribedAddresses([address]);
  expect(backend.getServiceStatus()).toBe('exact');
  socket.emit('close');
  expect(backend.getServiceStatus()).toBe('stale');
  delete responses['blockchain.scripthash.subscribe'];
  await expect(backend.setSubscribedAddresses([address])).rejects.toThrow('Unknown method');
  expect(backend.getServiceStatus()).toBe('stale');
  responses['blockchain.scripthash.subscribe'] = () => null;
  await backend.setSubscribedAddresses([address]);
  expect(backend.getServiceStatus()).toBe('exact');
  expect(connectTLS).toHaveBeenCalledTimes(2);
  expect(update).toHaveBeenCalled();
});

it('rejects duplicate JSON keys and closes the session without retrying a broadcast', async () => {
  const tx = transaction(1n);
  await backend.getTipHeight();
  jest.spyOn(socket as EventEmitter & { write: (line: string) => void }, 'write').mockImplementation(line => {
    const { id } = JSON.parse(line);
    socket.emit('data', Buffer.from('{"id":' + id + ',"result":"wrong","result":"' + tx.id + '"}\n'));
  });
  await expect(backend.broadcast(tx.raw)).rejects.toThrow('Malformed Electrum response');
  expect(connectTLS).toHaveBeenCalledTimes(1);
});

it('builds and signs a normal XNA payment locally and checks the simulated broadcast result', async () => {
  const wallet = NeuraiHDWallet.forNetwork(
    'mainnet',
    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
  );
  wallet.setBackend(backend);
  const [own] = await wallet.listOwnAddresses();
  const dest = destination(own, false);
  const funding = transaction(200000000n, undefined, dest.script);
  responses['blockchain.scripthash.listunspent'] = ([target]) =>
    target === dest.hash ? [{ tx_hash: funding.id, tx_pos: 0, height: 35, value: 200000000 }] : [];
  responses['blockchain.transaction.get'] = () => funding.raw;
  responses['blockchain.scripthash.get_history'] = () => [];
  responses['blockchain.scripthash.get_balance'] = () => ({});
  const built = await wallet.buildSendTransaction([{ address, amount: '1' }]);
  const tx = parseTransaction(built.signedHex);
  expect(tx.inputs[0].txid).toBe(funding.id);
  expect(tx.inputs[0].scriptSigHex).toBeTruthy();
  expect(tx.outputs).toContainEqual({ scriptPubKeyHex: script, valueSats: 100000000n });
  responses['blockchain.transaction.broadcast'] = ([raw]) => computeTxid(String(raw));
  expect(await backend.broadcast(built.signedHex)).toBe(computeTxid(built.signedHex));
  responses['blockchain.transaction.broadcast'] = () => '0'.repeat(64);
  await expect(backend.broadcast(built.signedHex)).rejects.toThrow('unexpected transaction id');
  await expect(backend.rpc('testmempoolaccept', [])).rejects.toThrow('does not support');
  expect(calls.filter(c => c.method === 'blockchain.transaction.broadcast')).toHaveLength(2);
});
