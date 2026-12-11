/**
 * The chat hook with the on-disk history: after a restart the channel comes
 * back from disk and the next read continues from the saved admission cursor
 * instead of fetching the whole pool again. While the history is off nothing
 * is read from or written to it.
 */
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { fakePool } from './helpers/depin-rpc5';
import { sendDepinGroupMessage } from '../../blue_modules/neurai/depinSend';
import { __forgetChannelMemoryForTests, useDePINChat } from '../../hooks/useDePINChat';
import type { DepinRpc } from '../../hooks/useDepinChatSetup';
import type { StoredChannel } from '../../blue_modules/neurai/depinChatHistory';

let endpoint = 'https://hook-history.test.invalid';
jest.mock('../../blue_modules/neurai/depinRpcOverrides', () => ({ getDepinRpcConfig: () => ({ url: endpoint }) }));

const mockDisk = new Map<string, { walletID: string; data: StoredChannel; retention?: number }>();
const mockHistory = { enabled: true, loads: 0 };
jest.mock('../../blue_modules/neurai/depinChatHistory', () => ({
  isChatHistoryEnabled: () => mockHistory.enabled,
  loadChannelHistory: jest.fn(async (channel: string) => {
    mockHistory.loads++;
    return mockDisk.get(channel)?.data ?? null;
  }),
  saveChannelHistory: jest.fn(async (channel: string, walletID: string, data: StoredChannel, retention?: number) => {
    mockDisk.set(channel, { walletID, data, retention });
  }),
}));

type Node = Awaited<ReturnType<typeof fakePool>>;
const mnemonicIdentity = (node: Node) => ({
  address: node.legacy.address,
  family: 'legacy' as const,
  publicKey: node.legacy.publicKey,
  wif: '77'.repeat(32),
  path: "m/44'/1'/100'/0/0",
  coinType: 1,
  account: 100,
  index: 0,
});
const chainAware =
  (node: Node): DepinRpc =>
  <T>(method: string, params: unknown[]) =>
    (method === 'listdepinaddresses'
      ? Promise.resolve(node.actors.map(a => ({ address: a.address, pubkey: a.publicKey })))
      : node.call(method, params)) as Promise<T>;

const mount = async (node: Node, rpc: DepinRpc) => {
  const handle = {} as { chat: ReturnType<typeof useDePINChat>; renderer: TestRenderer.ReactTestRenderer };
  function Probe() {
    handle.chat = useDePINChat({
      rpc,
      selectedAsset: '&TEST/NEWS',
      identity: mnemonicIdentity(node),
      recipientList: [],
      walletID: 'history-wallet',
      network: 'testnet',
      paused: true,
      messageExpiryHours: 168,
    });
    return null;
  }
  await act(async () => {
    handle.renderer = TestRenderer.create(React.createElement(Probe));
  });
  return handle;
};

beforeEach(() => {
  mockDisk.clear();
  mockHistory.enabled = true;
  mockHistory.loads = 0;
  __forgetChannelMemoryForTests();
});

test('after a restart the chat comes back from disk and reads only what arrived since', async () => {
  const node = await fakePool({ maxRecipients: 20, complete: true });
  endpoint = node.url;
  const pool = await node.verified(),
    rpc = chainAware(node);
  const send = (message: string, timestamp: number) =>
    sendDepinGroupMessage({ call: node.call, pool, identity: node.strict, token: 'TEST/NEWS', message, timestamp, network: 'testnet' });
  const now = Math.floor(Date.now() / 1000);
  await send('first', now - 120);

  const before = await mount(node, rpc);
  await act(async () => {
    await before.chat.refreshMessages();
  });
  expect(before.chat.groupMessages.map(m => m.message)).toEqual(['first']);
  // Leaving the chat writes what was still waiting for the delayed save.
  await act(async () => before.renderer.unmount());
  expect(mockDisk.size).toBe(1);
  const [stored] = [...mockDisk.values()];
  expect(stored.walletID).toBe('history-wallet');
  expect(stored.retention).toBe(168);
  expect(stored.data.groupMessages.map(m => m.message)).toEqual(['first']);
  const savedCursor = stored.data.cursor;
  expect(savedCursor).not.toBeNull();

  // The app restarts: memory is gone, the pool got one more message.
  __forgetChannelMemoryForTests();
  await send('second', now - 60);
  const readsBefore = node.call.mock.calls.filter(([method]) => method === 'depinreceiveseq').length;
  mockHistory.loads = 0;

  const after = await mount(node, rpc);
  expect(mockHistory.loads).toBe(1);
  expect(after.chat.groupMessages.map(m => m.message)).toEqual(['first']);
  await act(async () => {
    await after.chat.refreshMessages();
  });
  expect(after.chat.groupMessages.map(m => m.message)).toEqual(['first', 'second']);

  // The read continued from the saved position rather than the start.
  const reads = node.call.mock.calls.filter(([method]) => method === 'depinreceiveseq');
  expect(reads.length).toBe(readsBefore + 1);
  expect(reads[readsBefore][1][0]).toMatchObject({ args: { cursor: { after_seq: savedCursor!.after_seq } } });
  await act(async () => after.renderer.unmount());
  expect([...mockDisk.values()][0].data.groupMessages.map(m => m.message)).toEqual(['first', 'second']);
});

test('while the history is off nothing is read from or written to disk', async () => {
  mockHistory.enabled = false;
  const node = await fakePool({ maxRecipients: 20, complete: true });
  endpoint = node.url;
  const pool = await node.verified(),
    rpc = chainAware(node);
  await sendDepinGroupMessage({
    call: node.call,
    pool,
    identity: node.strict,
    token: 'TEST/NEWS',
    message: 'only in memory',
    timestamp: Math.floor(Date.now() / 1000) - 30,
    network: 'testnet',
  });
  const view = await mount(node, rpc);
  await act(async () => {
    await view.chat.refreshMessages();
  });
  expect(view.chat.groupMessages.map(m => m.message)).toEqual(['only in memory']);
  await act(async () => view.renderer.unmount());
  expect(mockHistory.loads).toBe(0);
  expect(mockDisk.size).toBe(0);
});
