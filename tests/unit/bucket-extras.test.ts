/**
 * Free bucket fields (`getBucketExtra` / `setBucketExtra`), used for the DePIN
 * chat history secret: stored inside the open bucket only, encrypted with
 * it, kept across restarts, never in another bucket, and unable to touch the
 * store's own fields.
 */
import * as encryption from '../../blue_modules/encryption';
import { NeuraiHDWallet } from '../../class/wallets/neurai-hd-wallet';
import { StorageNotLoadedError } from '../../class/storage-errors';
import { appOn, StorageDouble } from './helpers/storage-double';

const WORDS_A = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const WORDS_B = 'legal winner thank year wave sausage worth useful legal winner thank yellow';

function walletRecord(words: string, label: string): string {
  const wallet = NeuraiHDWallet.forNetwork('mainnet', words);
  wallet.setLabel(label);
  return JSON.stringify(wallet);
}

const bucketJson = (records: string[]) => JSON.stringify({ wallets: records, tx_metadata: {}, counterparty_metadata: {} });

function twoBuckets(): StorageDouble {
  const data = JSON.stringify([
    encryption.encrypt(bucketJson([walletRecord(WORDS_A, 'Real')]), 'password-a'),
    encryption.encrypt(bucketJson([walletRecord(WORDS_B, 'Decoy')]), 'password-b'),
  ]);
  return new StorageDouble().seed({ data, data_encrypted: '1' });
}

const SECRET = 'c2VjcmV0LXNlY3JldC1zZWNyZXQtc2VjcmV0LXNlY3I';

describe('bucket extras', () => {
  it('stay in the bucket that set them, encrypted with it, across a restart', async () => {
    const disk = twoBuckets();
    const app = appOn(disk);
    expect(await app.loadFromDisk('password-a')).toBe(true);
    expect(app.getBucketExtra('depinChatHistory')).toBeUndefined();
    app.setBucketExtra('depinChatHistory', { v: 1, secret: SECRET });
    await app.saveToDisk();

    expect(disk.primary.get('data')).not.toContain(SECRET);
    const restarted = appOn(disk);
    expect(await restarted.loadFromDisk('password-a')).toBe(true);
    expect(restarted.getBucketExtra('depinChatHistory')).toEqual({ v: 1, secret: SECRET });

    const decoy = appOn(disk);
    expect(await decoy.loadFromDisk('password-b')).toBe(true);
    expect(decoy.getBucketExtra('depinChatHistory')).toBeUndefined();
    expect(decoy.wallets.map(wallet => wallet.getLabel())).toEqual(['Decoy']);
  });

  it('are removed with undefined, and undo puts back the previous value', async () => {
    const disk = twoBuckets();
    const app = appOn(disk);
    await app.loadFromDisk('password-a');
    app.setBucketExtra('depinChatHistory', { v: 1, secret: SECRET });
    const removal = app.setBucketExtra('depinChatHistory', undefined);
    expect(app.getBucketExtra('depinChatHistory')).toBeUndefined();
    removal.undo();
    expect(app.getBucketExtra('depinChatHistory')).toEqual({ v: 1, secret: SECRET });
  });

  it('cannot replace the store fields, nor be set before the store is loaded', async () => {
    const disk = twoBuckets();
    const app = appOn(disk);
    expect(() => app.setBucketExtra('depinChatHistory', 1)).toThrow(StorageNotLoadedError);
    await app.loadFromDisk('password-a');
    for (const name of ['wallets', 'tx_metadata', 'counterparty_metadata', 'storageReset']) {
      expect(() => app.setBucketExtra(name, [])).toThrow('is not a free bucket field');
    }
    expect(app.getBucketExtra('wallets')).toBeUndefined();
    expect(app.wallets.map(wallet => wallet.getLabel())).toEqual(['Real']);
  });
});
