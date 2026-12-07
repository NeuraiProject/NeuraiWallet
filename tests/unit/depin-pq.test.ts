/**
 * The PQ mode of DePIN (RPC 7, envelope format 4) in the wallet: chat
 * identities of the three families with their receive/v1 reception keys, the
 * pool pin by address and its change of mode, sending and reading sealed
 * through a PQ pool with the real SDK cryptography, and the NKEM registration
 * transaction. Test-only words and keys: never funded, never on any chain.
 */
import * as bitcoin from 'bitcoinjs-lib';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { encodeDestinationScript, parseTransaction } from '@neuraiproject/neurai-create-transaction';

import { deriveDepinChatIdentity, isDepinChatSupportedNetwork } from '../../blue_modules/neurai/depinChatIdentity';
import { chatReceiveKeys, chatSignerFor, CLASSIC_REJECTS_PQ, DEVICE_PQ_UNSUPPORTED } from '../../blue_modules/neurai/depinChatSigner';
import { DepinPoolPinMismatchError, getVerifiedPool, pinnedPoolMode, trustNewPool } from '../../blue_modules/neurai/depinPool';
import { readableMessages, receiveDepinPage } from '../../blue_modules/neurai/depinReceive';
import { sendDepinGroupMessage, sendDepinPrivateMessage, verifiedRecipients } from '../../blue_modules/neurai/depinSend';
import { NeuraiHDWallet } from '../../class/wallets/neurai-hd-wallet';
import { NeuraiPQWallet } from '../../class/wallets/neurai-pq-wallet';
import { hasKemRegistration, parseKemRegistration } from '../../components/depinChat/utils';
import { PRIVATE_TAG } from '../../hooks/useDePINChat';
import { fakePqPool, sdk } from './helpers/depin-pq';
import { fakePool } from './helpers/depin-rpc5';

const WORDS =
  'legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title';
const legacy = deriveDepinChatIdentity({ network: 'xna-test', mnemonic: WORDS });
const ecdsa = deriveDepinChatIdentity({ network: 'xna-ecdsa-test', mnemonic: WORDS });
const pq = deriveDepinChatIdentity({ network: 'xna-pq-test', mnemonic: WORDS });

describe('chat identities in the PQ mode', () => {
  test('a testnet PQ wallet gets a strict PQ identity at account 100 that the SDK rebuilds', async () => {
    expect(isDepinChatSupportedNetwork('xna-pq-test')).toBe(true);
    expect(isDepinChatSupportedNetwork('xna-pq')).toBe(false);
    expect(pq.family).toBe('pq');
    expect(pq.address.startsWith('tpq1z')).toBe(true);
    expect(pq.path).toBe("m_pq/100'/1'/100'/0'/0'");
    expect(pq.wif).toBe('');
    const signer = await chatSignerFor(pq, 'testnet', 'pq');
    expect(signer.address).toBe(pq.address);
    const signature = await signer.signMessage('probe');
    expect(await sdk.verifyDepinAddressMessage('probe', signature, pq.address)).toBe(true);
  });

  test('every family reads with the receive/v1 key of the words, bound to its own address', async () => {
    const expected = {
      legacy: (await sdk.createSoftwareIdentity({ privateKey: legacy.wif, network: 'test', receive: { mnemonic: WORDS } })).kemKeyId,
      ecdsa: (
        await sdk.createSoftwareIdentity({ privateKey: ecdsa.wif, network: 'test', addressType: 'ecdsa', receive: { mnemonic: WORDS } })
      ).kemKeyId,
      pq: (await sdk.createSoftwareIdentity({ addressType: 'pq', pqSeed: pq.pqSeed!, network: 'test', receive: { mnemonic: WORDS } }))
        .kemKeyId,
    };
    for (const [family, identity] of Object.entries({ legacy, ecdsa, pq })) {
      const keys = await chatReceiveKeys(identity, 'testnet');
      expect(keys.keyId).toBe(expected[family as keyof typeof expected]);
      const reader = (await chatSignerFor(identity, 'testnet', 'pq')) as { kemKeyId: string };
      expect(reader.kemKeyId).toBe(keys.keyId);
    }
    expect(new Set(Object.values(expected)).size).toBe(3);
  });

  test('a PQ address has no place in a classic pool, nor a device in a PQ pool', async () => {
    await expect(chatSignerFor(pq, 'testnet', 'classic')).rejects.toThrow(CLASSIC_REJECTS_PQ);
    const device = { ...legacy, wif: '', deviceBacked: true };
    await expect(chatSignerFor(device, 'testnet', 'pq')).rejects.toThrow(DEVICE_PQ_UNSUPPORTED);
    expect((await chatSignerFor(legacy, 'testnet', 'classic')).address).toBe(legacy.address);
  });

  test('a private tag names an address of any family', () => {
    for (const identity of [legacy, ecdsa, pq]) {
      const match = `@${identity.address} hola`.match(PRIVATE_TAG);
      expect(match?.[1]).toBe(identity.address);
      expect(match?.[2]).toBe('hola');
    }
  });
});

describe('reception key state from getpubkey', () => {
  test('confirmed, someone else’s, none, or a server without the PQ mode', async () => {
    const mine = await chatReceiveKeys(legacy, 'testnet');
    const other = await chatReceiveKeys(ecdsa, 'testnet');
    const entry = (keys: { publicKey: string; keyId: string }) => ({ suite: 'ML-KEM-768', pubkey: keys.publicKey, key_id: keys.keyId });
    expect(parseKemRegistration({ kem_keys: [entry(mine)] }, mine)).toBe('confirmed');
    expect(parseKemRegistration({ kem_keys: [entry(other)] }, mine)).toBe('mismatch');
    expect(parseKemRegistration({ kem_keys: [] }, mine)).toBe('none');
    expect(parseKemRegistration({ pubkey: '02'.padEnd(66, 'a'), revealed: true }, mine)).toBeNull();
    expect(hasKemRegistration({ kem_keys: [entry(other)] })).toBe(true);
    expect(hasKemRegistration({ kem_keys: [] })).toBe(false);
    expect(hasKemRegistration({ revealed: true })).toBeNull();
  });
});

describe('a PQ pool', () => {
  async function pqPoolWithMembers() {
    const holders = new Map<string, string | null>();
    for (const identity of [legacy, ecdsa, pq]) holders.set(identity.address, (await chatReceiveKeys(identity, 'testnet')).publicKey);
    return fakePqPool({ holders });
  }

  test('is pinned by its address on first contact and keeps its mode', async () => {
    const node = await pqPoolWithMembers();
    const first = await node.verified();
    expect(first.protocol).toBe(7);
    expect(first.firstContact).toBe(true);
    expect(first.pin.poolAddress).toBe(node.signer.address);
    expect(first.fingerprint).toBe(sdk.poolAddressFingerprint(node.signer.address));
    expect(await pinnedPoolMode('testnet', node.url)).toBe('pq');
    const second = await node.verified();
    expect(second.firstContact).toBe(false);
  });

  test('group and private messages travel sealed and open only for their readers', async () => {
    const node = await pqPoolWithMembers();
    const pool = await node.verified();
    const call = node.call as never;

    const directory = await verifiedRecipients({
      call,
      pool,
      token: node.root,
      senderAddress: pq.address,
      senderPubKey: pq.publicKey,
      network: 'testnet',
    });
    expect(directory.map(r => r.address).sort()).toEqual([legacy.address, ecdsa.address, pq.address].sort());
    expect(directory.every(r => r.pubkey === null && /^[0-9a-f]{64}$/.test(String(r.keyId)))).toBe(true);

    const group = await sendDepinGroupMessage({
      call,
      pool,
      identity: await chatSignerFor(pq, 'testnet', 'pq'),
      token: node.root,
      message: 'hello from a PQ address',
      timestamp: Math.floor(Date.now() / 1000),
      network: 'testnet',
    });
    expect(group.recipientCount).toBe(3);
    const toPq = await sendDepinPrivateMessage({
      call,
      pool,
      identity: await chatSignerFor(legacy, 'testnet', 'pq'),
      token: node.root,
      toAddress: pq.address,
      message: 'only for you',
      timestamp: Math.floor(Date.now() / 1000),
      network: 'testnet',
    });
    // Every authenticated request travelled sealed to the pool.
    expect(
      node.state.requests.filter(r => ['depinchallenge', 'depinsubmitmsg', 'depinreceiveseq'].includes(r.method)).every(r => r.sealed),
    ).toBe(true);

    const read = async (identity: typeof legacy) =>
      readableMessages(
        (
          await receiveDepinPage({
            call,
            identity: await chatSignerFor(identity, 'testnet', 'pq'),
            token: node.root,
            pool,
            network: 'testnet',
          })
        ).messages,
      );
    const byPq = await read(pq);
    expect(byPq.map(m => m.plaintext)).toEqual(['hello from a PQ address', `@${pq.address} only for you`]);
    expect(byPq[1].hash).toBe(toPq.messageHash);
    expect(byPq[0].sender).toBe(pq.address);
    // The Legacy sender reads its own private message back; the ECDSA holder only the group.
    expect((await read(legacy)).map(m => m.plaintext)).toEqual(['hello from a PQ address', `@${pq.address} only for you`]);
    expect((await read(ecdsa)).map(m => m.plaintext)).toEqual(['hello from a PQ address']);
  });

  test('a pin of the classic mode refuses the PQ pool until the user accepts exactly what it showed', async () => {
    const classic = await fakePool({ maxRecipients: 20, complete: true });
    await classic.verified();
    const node = await pqPoolWithMembers();
    // Same endpoint, now serving the PQ mode.
    const switched = { call: node.call, network: 'testnet', url: classic.url };
    const error = (await getVerifiedPool(switched).catch(e => e)) as DepinPoolPinMismatchError;
    expect(error).toBeInstanceOf(DepinPoolPinMismatchError);
    expect(error.expectedMode).toBe('classic');
    expect(error.seenMode).toBe('pq');
    expect(error.seenPin).toMatchObject({ protocol: 7, mode: 'pq', poolAddress: node.signer.address });
    expect(error.seenFingerprint).toBe(sdk.poolAddressFingerprint(node.signer.address));
    expect(error.message).toMatch(/post-quantum mode/);
    // Still refused: observing the new identity stored nothing.
    await expect(getVerifiedPool(switched)).rejects.toBeInstanceOf(DepinPoolPinMismatchError);

    await trustNewPool(error.seenPin!);
    const accepted = await getVerifiedPool(switched);
    expect(accepted.protocol).toBe(7);
    expect(accepted.firstContact).toBe(false);
    expect(await pinnedPoolMode('testnet', classic.url)).toBe('pq');
  });
});

describe('the NKEM registration transaction', () => {
  const coin = (address: string, satoshis: bigint, txid = '7835a810b870c3e63f8c84fbfc847c737f285d31c0ddd17c2d193986acf6cb0e') => ({
    txid,
    outputIndex: 0,
    satoshis,
    address,
    assetName: 'XNA',
    // What WssBackend returns: no script.
    script: '',
  });

  test('a Legacy chat address: its largest coin back to itself, minus the fee, and the NKEM output', async () => {
    const keys = await chatReceiveKeys(legacy, 'testnet');
    const nkemScript = sdk.buildNkemScript(keys.publicKey);
    const built = await NeuraiHDWallet.forNetwork('testnet', WORDS).buildDepinKemRegistrationTransaction({
      depinAddress: legacy.address,
      signer: { wif: legacy.wif },
      utxos: [coin(legacy.address, 5_000_000n, '11'.repeat(32)), coin(legacy.address, 100_000_000n)],
      nkemScript,
    });
    const tx = parseTransaction(built.signedHex);
    const script = Buffer.from(encodeDestinationScript(legacy.address)).toString('hex');
    expect(tx.inputs).toHaveLength(1);
    expect(tx.inputs[0].txid).toBe('7835a810b870c3e63f8c84fbfc847c737f285d31c0ddd17c2d193986acf6cb0e');
    expect(tx.inputs[0].sequence).toBe(0xffffffff);
    expect(tx.outputs).toHaveLength(2);
    expect(tx.outputs[0].scriptPubKeyHex).toBe(script);
    expect(BigInt(tx.outputs[0].valueSats)).toBe(100_000_000n - built.feeSats);
    expect(BigInt(tx.outputs[1].valueSats)).toBe(0n);
    expect(tx.outputs[1].scriptPubKeyHex).toBe(nkemScript);
    expect(sdk.parseNkemScript(tx.outputs[1].scriptPubKeyHex)?.keyId).toBe(keys.keyId);
    expect(built.feeSats).toBeGreaterThan(0n);

    // A SIGHASH_ALL signature over the real P2PKH script.
    const signed = bitcoin.Transaction.fromHex(built.signedHex);
    const [sigWithType, pubkey] = bitcoin.script.decompile(signed.ins[0].script) as Buffer[];
    const { signature, hashType } = bitcoin.script.signature.decode(sigWithType);
    expect(hashType).toBe(bitcoin.Transaction.SIGHASH_ALL);
    const sighash = signed.hashForSignature(0, Buffer.from(script, 'hex'), hashType);
    expect(secp256k1.verify(signature, sighash, pubkey, { prehash: false } as never)).toBe(true);
  });

  test('a strict PQ chat address signs it with its ML-DSA-44 key', async () => {
    const keys = await chatReceiveKeys(pq, 'testnet');
    const built = await NeuraiPQWallet.forNetwork('testnet', WORDS).buildDepinKemRegistrationTransaction({
      depinAddress: pq.address,
      signer: { seedKey: pq.pqSeed!, publicKey: pq.publicKey },
      utxos: [coin(pq.address, 100_000_000n)],
      nkemScript: sdk.buildNkemScript(keys.publicKey),
    });
    const tx = parseTransaction(built.signedHex);
    expect(tx.inputs).toHaveLength(1);
    expect(tx.inputs[0].scriptSigHex).toBe('');
    expect((tx.inputs[0].witness ?? []).some(item => item.includes(pq.publicKey))).toBe(true);
    expect(tx.outputs[0].scriptPubKeyHex).toBe(Buffer.from(encodeDestinationScript(pq.address)).toString('hex'));
    expect(BigInt(tx.outputs[0].valueSats)).toBe(100_000_000n - built.feeSats);
    expect(sdk.parseNkemScript(tx.outputs[1].scriptPubKeyHex)?.keyId).toBe(keys.keyId);
  });

  test('refuses when no single coin covers the fee, and a script that is not NKEM', async () => {
    const keys = await chatReceiveKeys(legacy, 'testnet');
    const wallet = NeuraiHDWallet.forNetwork('testnet', WORDS);
    await expect(
      wallet.buildDepinKemRegistrationTransaction({
        depinAddress: legacy.address,
        signer: { wif: legacy.wif },
        utxos: [coin(legacy.address, 10_000n)],
        nkemScript: sdk.buildNkemScript(keys.publicKey),
      }),
    ).rejects.toThrow(/Insufficient funds.*does not cover the fee/);
    await expect(
      wallet.buildDepinKemRegistrationTransaction({
        depinAddress: legacy.address,
        signer: { wif: legacy.wif },
        utxos: [coin(legacy.address, 100_000_000n)],
        nkemScript: '6a0100',
      }),
    ).rejects.toThrow(/Not an NKEM/);
  });
});
