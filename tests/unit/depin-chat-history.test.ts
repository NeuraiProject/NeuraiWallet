/**
 * The optional encrypted DePIN chat history: off by default, opens only with
 * the Keystore secret and the bucket's secret together, never shows channel
 * names or text on disk, keeps nothing past the pool's expiry, and turning it
 * off leaves nothing that can be opened.
 */
import {
  BUCKET_FIELD,
  KEYCHAIN_SERVICE,
  __idleForTests,
  __resetForTests,
  disableChatHistory,
  enableChatHistory,
  isChatHistoryEnabled,
  loadChannelHistory,
  pruneChannel,
  saveChannelHistory,
  sweepChatHistory,
  wipeChatHistory,
  type StoredChannel,
} from '../../blue_modules/neurai/depinChatHistory';

const mockFiles = new Map<string, string>();
jest.mock('react-native-fs', () => ({
  DocumentDirectoryPath: '/docs',
  exists: jest.fn(async (path: string) => mockFiles.has(path) || [...mockFiles.keys()].some(k => k.startsWith(path + '/'))),
  mkdir: jest.fn(async () => undefined),
  readFile: jest.fn(async (path: string) => {
    if (!mockFiles.has(path)) throw new Error('ENOENT ' + path);
    return mockFiles.get(path);
  }),
  writeFile: jest.fn(async (path: string, value: string) => {
    mockFiles.set(path, value);
  }),
  moveFile: jest.fn(async (from: string, to: string) => {
    if (!mockFiles.has(from)) throw new Error('ENOENT ' + from);
    if (mockFiles.has(to)) throw new Error('EEXIST ' + to); // iOS refuses an existing target
    mockFiles.set(to, mockFiles.get(from)!);
    mockFiles.delete(from);
  }),
  unlink: jest.fn(async (path: string) => {
    for (const key of [...mockFiles.keys()]) if (key === path || key.startsWith(path + '/')) mockFiles.delete(key);
  }),
  readDir: jest.fn(async (dir: string) =>
    [...mockFiles.keys()]
      .filter(key => key.startsWith(dir + '/') && !key.slice(dir.length + 1).includes('/'))
      .map(key => ({ name: key.slice(dir.length + 1), path: key, isFile: () => true })),
  ),
}));

const mockKeychain = { items: new Map<string, { password: string; level: unknown }>(), noHardware: false };
jest.mock('react-native-keychain', () => ({
  ACCESSIBLE: { WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'AccessibleWhenUnlockedThisDeviceOnly' },
  STORAGE_TYPE: { AES_GCM_NO_AUTH: 'KeystoreAESGCM_NoAuth' },
  SECURITY_LEVEL: { SECURE_SOFTWARE: 0, SECURE_HARDWARE: 1, ANY: 2 },
  getGenericPassword: jest.fn(async ({ service }: { service: string }) => {
    const item = mockKeychain.items.get(service);
    return item ? { username: 'depin-chat', password: item.password, service } : false;
  }),
  setGenericPassword: jest.fn(async (_user: string, password: string, options: { service: string; securityLevel: unknown }) => {
    if (mockKeychain.noHardware && options.securityLevel === 1) throw new Error('Cannot generate keys with required security guarantees');
    mockKeychain.items.set(options.service, { password, level: options.securityLevel });
    return { service: options.service, storage: 'KeystoreAESGCM_NoAuth' };
  }),
  resetGenericPassword: jest.fn(async ({ service }: { service: string }) => mockKeychain.items.delete(service)),
}));

const mockApp = {
  extras: {} as Record<string, unknown>,
  wallets: ['wallet-a', 'wallet-b'],
  loaded: true,
  saveFails: false,
  saves: 0,
};
jest.mock('../../class/blue-app', () => ({
  BlueApp: {
    getInstance: () => ({
      getBucketExtra: (name: string) => mockApp.extras[name],
      setBucketExtra: (name: string, value: unknown) => {
        const previous = mockApp.extras;
        const { [name]: _old, ...rest } = previous; // eslint-disable-line @typescript-eslint/no-unused-vars
        mockApp.extras = value === undefined ? rest : { ...rest, [name]: value };
        return { undo: () => (mockApp.extras = previous) };
      },
      saveToDisk: async () => {
        if (mockApp.saveFails) throw new Error('disk full');
        mockApp.saves++;
      },
      isSessionLoaded: () => mockApp.loaded,
      getWallets: () => mockApp.wallets.map(id => ({ getID: () => id })),
    }),
  },
}));

const DIR = '/docs/depin-chat-history';
const NOW = Math.floor(Date.now() / 1000);
const ADDRESS = 'tPXGaMRNwZuV1UKSrD9gABPscrJWUmedQ9';
const CHANNEL = `testnet|https://depin.test.invalid|${ADDRESS}|&SECRET/TOKEN`;
const OTHER = `testnet|https://depin.test.invalid|${ADDRESS}|&OTHER`;

const message = (text: string, timestamp: number, extra: Record<string, unknown> = {}) => ({
  recipient: ADDRESS,
  sender: 'tSender000000000000000000000000000',
  message: text,
  timestamp,
  date: new Date(timestamp * 1000).toLocaleString(),
  expires: '',
  messageHash: `hash-${text}`,
  messageType: 'group' as const,
  ...extra,
});

const channel = (overrides: Partial<StoredChannel> = {}): StoredChannel => ({
  groupMessages: [message('hello there', NOW - 60), message('second line', NOW - 30)],
  groupUnread: 1,
  privateConversations: [
    [
      'tFriend00000000000000000000000000',
      {
        address: 'tFriend00000000000000000000000000',
        displayName: 'tFri…0000',
        unreadCount: 1,
        lastMessageTime: NOW - 10,
        messages: [message('a private word', NOW - 10, { messageType: 'private', contactAddress: 'tFriend00000000000000000000000000' })],
      },
    ],
  ],
  lastTimestamp: NOW - 10,
  // Past 2^53, as the node's sequences are.
  cursor: {
    version: 1,
    stream_id: 'stream-1',
    after_seq: 9007199254740993n,
    scope: 'scope',
    address: ADDRESS,
    from_timestamp: 0,
  },
  ...overrides,
});

const historyFiles = () => [...mockFiles.keys()].filter(key => key.startsWith(DIR + '/'));

beforeEach(() => {
  mockFiles.clear();
  mockKeychain.items.clear();
  mockKeychain.noHardware = false;
  mockApp.extras = {};
  mockApp.wallets = ['wallet-a', 'wallet-b'];
  mockApp.loaded = true;
  mockApp.saveFails = false;
  mockApp.saves = 0;
  __resetForTests();
});

test('off by default: nothing is read or written', async () => {
  expect(isChatHistoryEnabled()).toBe(false);
  await saveChannelHistory(CHANNEL, 'wallet-a', channel());
  expect(await loadChannelHistory(CHANNEL)).toBeNull();
  expect(historyFiles()).toEqual([]);
  expect(mockKeychain.items.size).toBe(0);
});

test('turning it on puts a hardware Keystore secret and a store secret in place, saved with the bucket', async () => {
  await enableChatHistory();
  expect(isChatHistoryEnabled()).toBe(true);
  expect(mockKeychain.items.get(KEYCHAIN_SERVICE)?.level).toBe(1);
  expect(mockApp.extras[BUCKET_FIELD]).toEqual({ v: 1, secret: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
  expect(mockApp.saves).toBe(1);
  // Turning it on again changes nothing.
  await enableChatHistory();
  expect(mockApp.saves).toBe(1);
});

test('without secure hardware the Keystore secret is kept in software', async () => {
  mockKeychain.noHardware = true;
  await enableChatHistory();
  expect(mockKeychain.items.get(KEYCHAIN_SERVICE)?.level).toBe(0);
});

test('a store that could not be saved leaves it off', async () => {
  mockApp.saveFails = true;
  await expect(enableChatHistory()).rejects.toThrow('disk full');
  expect(isChatHistoryEnabled()).toBe(false);
  expect(mockApp.extras[BUCKET_FIELD]).toBeUndefined();
});

test('a saved channel comes back as it was, cursor included, and nothing readable is on disk', async () => {
  await enableChatHistory();
  const saved = channel();
  await saveChannelHistory(CHANNEL, 'wallet-a', saved);
  __resetForTests(); // an app restart
  expect(await loadChannelHistory(CHANNEL)).toEqual(saved);

  const files = historyFiles();
  expect(files).toHaveLength(1);
  const [path] = files;
  const name = path.slice(DIR.length + 1);
  expect(name).toMatch(/^[0-9a-f]{32}$/);
  const body = mockFiles.get(path)!;
  expect(body.startsWith('dch1.')).toBe(true);
  for (const secret of ['hello', 'private word', ADDRESS, 'SECRET', 'TOKEN', 'depin.test', 'stream-1', 'wallet-a']) {
    expect(body).not.toContain(secret);
    expect(name).not.toContain(secret);
  }
});

test('each channel has its own file, and a file moved to another channel name does not open', async () => {
  await enableChatHistory();
  await saveChannelHistory(CHANNEL, 'wallet-a', channel());
  await saveChannelHistory(OTHER, 'wallet-a', channel({ groupMessages: [message('other channel', NOW - 5)], privateConversations: [] }));
  const [first, second] = historyFiles();
  expect(first).not.toEqual(second);
  const swapped = mockFiles.get(first)!;
  mockFiles.set(first, mockFiles.get(second)!);
  mockFiles.set(second, swapped);
  __resetForTests();
  expect(await loadChannelHistory(CHANNEL)).toBeNull();
  expect(await loadChannelHistory(OTHER)).toBeNull();
});

test('a changed byte makes the file a miss, and it is removed', async () => {
  await enableChatHistory();
  await saveChannelHistory(CHANNEL, 'wallet-a', channel());
  const [path] = historyFiles();
  const body = mockFiles.get(path)!;
  const at = body.length - 5;
  mockFiles.set(path, body.slice(0, at) + (body[at] === 'A' ? 'B' : 'A') + body.slice(at + 1));
  expect(await loadChannelHistory(CHANNEL)).toBeNull();
  expect(historyFiles()).toEqual([]);
});

test('the files do not open without the Keystore secret, as on another phone or from a backup', async () => {
  await enableChatHistory();
  await saveChannelHistory(CHANNEL, 'wallet-a', channel());
  const copy = new Map(mockFiles);
  mockKeychain.items.clear();
  __resetForTests();
  mockFiles.clear();
  for (const [key, value] of copy) mockFiles.set(key, value);
  expect(await loadChannelHistory(CHANNEL)).toBeNull();
  // The new device secret it made cannot open them either, so the sweep after that first read removed them.
  await __idleForTests();
  expect(historyFiles()).toEqual([]);
});

test('another wallet store bucket neither reads the history nor keeps it', async () => {
  await enableChatHistory();
  const real = mockApp.extras;
  await saveChannelHistory(CHANNEL, 'wallet-a', channel());
  expect(historyFiles()).toHaveLength(1);

  // The decoy bucket (another password): history on, with its own secret.
  mockApp.extras = {};
  __resetForTests();
  await enableChatHistory();
  expect(await loadChannelHistory(CHANNEL)).toBeNull();
  await __idleForTests();
  expect(historyFiles()).toEqual([]);

  // Back in the real bucket, the history is gone too: it was only a cache of the pool.
  mockApp.extras = real;
  __resetForTests();
  expect(await loadChannelHistory(CHANNEL)).toBeNull();
});

test('nothing outlives the pool: expired messages go on save and on load', async () => {
  const old = NOW - 200 * 3600;
  const data = channel({
    groupMessages: [message('expired', old), message('alive', NOW - 60)],
    groupUnread: 2,
  });
  const pruned = pruneChannel(data, 168, NOW);
  expect(pruned.groupMessages.map(m => m.message)).toEqual(['alive']);
  expect(pruned.groupUnread).toBe(1);

  await enableChatHistory();
  await saveChannelHistory(CHANNEL, 'wallet-a', data, 168);
  expect((await loadChannelHistory(CHANNEL))!.groupMessages.map(m => m.message)).toEqual(['alive']);

  // A server keeping 720 h keeps the older one; a later load with a shorter expiry drops it.
  await saveChannelHistory(CHANNEL, 'wallet-a', data, 720);
  expect((await loadChannelHistory(CHANNEL))!.groupMessages.map(m => m.message)).toEqual(['expired', 'alive']);
  expect((await loadChannelHistory(CHANNEL, 168))!.groupMessages.map(m => m.message)).toEqual(['alive']);

  // Longer than any node allows is cut to 720 h.
  expect(pruneChannel(channel({ groupMessages: [message('ancient', NOW - 800 * 3600)] }), 100000, NOW).groupMessages).toEqual([]);
});

test('a channel with nothing left is removed rather than kept', async () => {
  await enableChatHistory();
  await saveChannelHistory(CHANNEL, 'wallet-a', channel());
  expect(historyFiles()).toHaveLength(1);
  await saveChannelHistory(CHANNEL, 'wallet-a', channel({ groupMessages: [], privateConversations: [] }));
  expect(historyFiles()).toEqual([]);
});

test('the sweep removes files of deleted wallets and of channels that expired unopened', async () => {
  await enableChatHistory();
  await saveChannelHistory(CHANNEL, 'wallet-a', channel());
  await saveChannelHistory(OTHER, 'wallet-b', channel());
  mockFiles.set(`${DIR}/0123456789abcdef0123456789abcdef.tmp`, 'half written');
  expect(historyFiles()).toHaveLength(3);

  mockApp.wallets = ['wallet-a'];
  await sweepChatHistory();
  expect(historyFiles()).toHaveLength(1);
  expect(await loadChannelHistory(CHANNEL)).not.toBeNull();

  // Before the wallets are loaded no file is taken for a deleted wallet's.
  mockApp.loaded = false;
  mockApp.wallets = [];
  await sweepChatHistory();
  expect(historyFiles()).toHaveLength(1);
});

test('turning it off removes the store secret, every file and the Keystore secret', async () => {
  await enableChatHistory();
  await saveChannelHistory(CHANNEL, 'wallet-a', channel());
  await disableChatHistory();
  expect(isChatHistoryEnabled()).toBe(false);
  expect(mockApp.extras[BUCKET_FIELD]).toBeUndefined();
  expect(mockApp.saves).toBe(2);
  expect(historyFiles()).toEqual([]);
  expect(mockKeychain.items.has(KEYCHAIN_SERVICE)).toBe(false);

  // A save still in flight after that writes nothing.
  await saveChannelHistory(CHANNEL, 'wallet-a', channel());
  expect(historyFiles()).toEqual([]);
});

test('turning it off keeps it on when the store could not be saved', async () => {
  await enableChatHistory();
  await saveChannelHistory(CHANNEL, 'wallet-a', channel());
  mockApp.saveFails = true;
  await expect(disableChatHistory()).rejects.toThrow('disk full');
  expect(isChatHistoryEnabled()).toBe(true);
  expect(await loadChannelHistory(CHANNEL)).not.toBeNull();
});

test('a storage reset wipes every file and the Keystore secret', async () => {
  await enableChatHistory();
  await saveChannelHistory(CHANNEL, 'wallet-a', channel());
  await wipeChatHistory();
  expect(historyFiles()).toEqual([]);
  expect(mockKeychain.items.size).toBe(0);
});
