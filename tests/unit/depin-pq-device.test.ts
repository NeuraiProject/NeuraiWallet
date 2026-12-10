/**
 * A hardware wallet in a DePIN pool of the PQ mode (RPC 7, envelope format 4):
 * the SDK runs the pool transport as for a software key, and the NeuraiHW
 * device signs requests and messages, opens envelopes with its reception key
 * and signs the NKEM registration. Test-only words and keys: never funded,
 * never on any chain.
 */
import * as bitcoin from 'bitcoinjs-lib';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { encodeDestinationScript } from '@neuraiproject/neurai-create-transaction';

import { deriveDepinChatIdentity, deviceDepinChatIdentity } from '../../blue_modules/neurai/depinChatIdentity';
import { chatReceiveKeyOf, chatReceiveKeys, chatSignerFor, DEVICE_PQ_UNSUPPORTED } from '../../blue_modules/neurai/depinChatSigner';
import { endDeviceSession, withDevicePqIdentity, type DevicePqChannel } from '../../blue_modules/neurai/depinDevice';
import { readableMessages, receiveDepinPage } from '../../blue_modules/neurai/depinReceive';
import { sendDepinGroupMessage, sendDepinPrivateMessage } from '../../blue_modules/neurai/depinSend';
import { NeuraiHDWallet } from '../../class/wallets/neurai-hd-wallet';
import { parseKemRegistration } from '../../components/depinChat/utils';
import { modeConflict } from '../../hooks/useDepinChatSetup';
import { fakePqPool, sdk } from './helpers/depin-pq';
import { pqDeviceDouble } from './helpers/depin-pq-device-double';

const WORDS =
  'legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title';
const DEVICE_WORDS =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art';
const legacy = deriveDepinChatIdentity({ network: 'xna-test', mnemonic: WORDS });
const ecdsa = deriveDepinChatIdentity({ network: 'xna-ecdsa-test', mnemonic: WORDS });
// What the device holds: the Legacy account-100' identity of its own words.
const onDevice = deriveDepinChatIdentity({ network: 'xna-test', mnemonic: DEVICE_WORDS });
const deviceIdentity = deviceDepinChatIdentity({
  network: 'xna-test',
  address: onDevice.address,
  publicKey: onDevice.publicKey,
  path: onDevice.path,
});
const now = () => Math.floor(Date.now() / 1000);

async function setup() {
  const hw = await pqDeviceDouble({ wif: onDevice.wif, mnemonic: DEVICE_WORDS });
  expect(hw.me.address).toBe(deviceIdentity.address);
  const holders = new Map<string, string | null>([
    [legacy.address, (await chatReceiveKeys(legacy, 'testnet')).publicKey],
    [ecdsa.address, (await chatReceiveKeys(ecdsa, 'testnet')).publicKey],
    [deviceIdentity.address, hw.me.kemPublicKey],
  ]);
  const node = await fakePqPool({ holders });
  const pool = await node.verified();
  const approvals: boolean[] = [];
  const channel: DevicePqChannel = {
    device: hw.device,
    serviceUrl: node.url,
    token: node.root,
    pool,
    family: deviceIdentity.family,
    onApproval: pending => approvals.push(pending),
  };
  return { hw, node, pool, channel, approvals, call: node.call as never };
}

afterEach(async () => {
  await endDeviceSession();
});

test('a hardware wallet takes part in a PQ pool; a PQ address still has no place in a classic one', () => {
  expect(modeConflict(deviceIdentity, 'pq')).toBeNull();
  expect(modeConflict(deviceIdentity, 'classic')).toBeNull();
  expect(modeConflict({ ...deviceIdentity, family: 'pq' }, 'classic')).toBe('classic_rejects_pq');
});

test('the device sends and reads through the SDK flows, and only its own entries cross the USB line', async () => {
  const { hw, node, pool, channel, approvals, call } = await setup();

  const sent = await withDevicePqIdentity(channel, identity =>
    sendDepinGroupMessage({
      call,
      pool,
      identity,
      token: node.root,
      message: 'desde el dispositivo',
      timestamp: now(),
      network: 'testnet',
    }),
  );
  expect(sent.recipientCount).toBe(3);
  // A member with a software key reads it, signed by the device's address.
  const byLegacy = await receiveDepinPage({
    call,
    identity: await chatSignerFor(legacy, 'testnet', 'pq'),
    token: node.root,
    pool,
    network: 'testnet',
  });
  expect(readableMessages(byLegacy.messages).map(m => [m.sender, m.plaintext])).toEqual([[deviceIdentity.address, 'desde el dispositivo']]);

  const ecdsaSigner = await chatSignerFor(ecdsa, 'testnet', 'pq');
  const base = { call, pool, identity: ecdsaSigner, token: node.root, timestamp: now(), network: 'testnet' };
  await sendDepinPrivateMessage({ ...base, toAddress: deviceIdentity.address, message: 'solo para el chip' });
  await sendDepinPrivateMessage({ ...base, toAddress: legacy.address, message: 'no es para el chip' });

  const page = await withDevicePqIdentity(channel, identity =>
    receiveDepinPage({ call, identity, token: node.root, pool, network: 'testnet', limit: 10 }),
  );
  expect(readableMessages(page.messages).map(m => m.plaintext)).toEqual([
    'desde el dispositivo',
    `@${deviceIdentity.address} solo para el chip`,
  ]);

  // Two envelopes were for the device, each reduced to its entry; the third never reached it.
  const opens = hw.commands.filter(c => c.action === 'depin_pq_open');
  expect(opens).toHaveLength(2);
  for (const c of opens) expect(sdk.parseDepinEnvelopePQ(Buffer.from(c.encrypted_payload_b64, 'base64')).entries).toHaveLength(1);
  // The message travelled to the device for its signature and beside the submit request.
  expect(hw.commands.filter(c => c.action === 'depin_pq_sign_message')).toHaveLength(1);
  expect(hw.commands.find(c => c.action === 'depin_pq_sign_request' && c.method === 'depinsubmitmsg')?.message_b64).toBeTruthy();
  // One approval for the channel; the pool saw only sealed authenticated requests.
  expect(hw.sessions()).toBe(1);
  expect(approvals).toEqual([true, false]);
  expect(hw.commands.find(c => c.action === 'depin_session_begin')).toMatchObject({
    mode: 'pq',
    token: node.root,
    pool_root: node.root,
    pool_address: node.signer.address,
    address_type: 'legacy',
    rate_per_min: 600,
  });
  expect(node.state.requests.filter(r => r.address === deviceIdentity.address).every(r => r.sealed)).toBe(true);
});

test('a session the device dropped is reopened once, with a new approval', async () => {
  const { hw, node, pool, channel, call } = await setup();
  const read = () =>
    withDevicePqIdentity(channel, identity => receiveDepinPage({ call, identity, token: node.root, pool, network: 'testnet' }));
  await read();
  await read();
  expect(hw.sessions()).toBe(1);
  hw.dropSession();
  await read();
  expect(hw.sessions()).toBe(2);
});

test('another channel ends the previous session before asking for the next', async () => {
  const { hw, channel } = await setup();
  await withDevicePqIdentity(channel, async identity => identity.address);
  await withDevicePqIdentity({ ...channel, token: `${channel.token}/OTRO` }, async identity => identity.token);
  const order = hw.commands.map(c => c.action).filter(a => a === 'depin_session_begin' || a === 'depin_session_end');
  expect(order).toEqual(['depin_session_begin', 'depin_session_end', 'depin_session_begin']);
});

test('the reception key of a hardware wallet comes from the device, once, and must be its own', async () => {
  const hw = await pqDeviceDouble({ wif: onDevice.wif, mnemonic: DEVICE_WORDS });
  const first = await chatReceiveKeyOf(deviceIdentity, 'testnet', hw.device);
  const again = await chatReceiveKeyOf(deviceIdentity, 'testnet', hw.device);
  expect(again).toEqual(first);
  expect(first.keyId).toBe(hw.me.kemKeyId);
  expect(hw.commands.filter(c => c.action === 'get_depin_kem_key')).toEqual([{ action: 'get_depin_kem_key', address_type: 'legacy' }]);
  // The device's key is the one the words give for that address (receive/v1).
  const fromWords = await sdk.deriveDepinReceiveKeys({ address: onDevice.address, network: 'test', mnemonic: DEVICE_WORDS } as never);
  expect(first.keyId).toBe(fromWords.keyId);
  expect(parseKemRegistration({ kem_keys: [{ suite: 'ML-KEM-768', pubkey: first.publicKey, key_id: first.keyId }] }, first)).toBe(
    'confirmed',
  );
  await expect(chatReceiveKeyOf({ ...deviceIdentity, address: legacy.address }, 'testnet', hw.device)).rejects.toThrow(
    /another DePIN address/,
  );
  await expect(chatReceiveKeyOf(deviceIdentity, 'testnet', null)).rejects.toThrow(DEVICE_PQ_UNSUPPORTED);
  await expect(chatSignerFor(deviceIdentity, 'testnet', 'pq')).rejects.toThrow(DEVICE_PQ_UNSUPPORTED);
});

describe('the NKEM registration of a hardware wallet', () => {
  const script = Buffer.from(encodeDestinationScript(deviceIdentity.address));
  const prev = new bitcoin.Transaction();
  prev.version = 2;
  prev.addInput(Buffer.alloc(32, 7), 0);
  prev.addOutput(script, 100_000_000n);
  const coin = {
    txid: prev.getId(),
    outputIndex: 0,
    satoshis: 100_000_000n,
    address: deviceIdentity.address,
    assetName: 'XNA',
    script: '',
  };

  test('is signed on the device, which checks the template against its own key and coin', async () => {
    const hw = await pqDeviceDouble({ wif: onDevice.wif, mnemonic: DEVICE_WORDS });
    const keys = await chatReceiveKeyOf(deviceIdentity, 'testnet', hw.device);
    const nkemScript = sdk.buildNkemScript(keys.publicKey);
    const fetched: string[] = [];
    const built = await NeuraiHDWallet.forNetwork('testnet', WORDS).buildDepinKemRegistrationTransaction({
      depinAddress: deviceIdentity.address,
      signer: {
        device: hw.device,
        addressType: 'legacy',
        fetchRawTx: async txid => {
          fetched.push(txid);
          return prev.toHex();
        },
      },
      utxos: [coin],
      nkemScript,
    });
    expect(fetched).toEqual([prev.getId()]);
    const register = hw.commands.find(c => c.action === 'depin_kem_register');
    expect(register).toMatchObject({ prev_tx: prev.toHex(), address_type: 'legacy' });

    const signed = bitcoin.Transaction.fromHex(built.signedHex);
    expect(signed.outs.map(o => [o.value, Buffer.from(o.script).toString('hex')])).toEqual([
      [100_000_000n - built.feeSats, script.toString('hex')],
      [0n, nkemScript],
    ]);
    const [sigWithType, pubkey] = bitcoin.script.decompile(signed.ins[0].script) as Buffer[];
    const { signature, hashType } = bitcoin.script.signature.decode(sigWithType);
    expect(hashType).toBe(bitcoin.Transaction.SIGHASH_ALL);
    const sighash = signed.hashForSignature(0, script, hashType);
    expect(secp256k1.verify(signature, sighash, pubkey, { prehash: false } as never)).toBe(true);
  });

  test('is refused when the device returns another transaction than the one built', async () => {
    const hw = await pqDeviceDouble({ wif: onDevice.wif, mnemonic: DEVICE_WORDS, tamperRegistration: true });
    const keys = await chatReceiveKeyOf(deviceIdentity, 'testnet', hw.device);
    await expect(
      NeuraiHDWallet.forNetwork('testnet', WORDS).buildDepinKemRegistrationTransaction({
        depinAddress: deviceIdentity.address,
        signer: { device: hw.device, addressType: 'legacy', fetchRawTx: async () => prev.toHex() },
        utxos: [coin],
        nkemScript: sdk.buildNkemScript(keys.publicKey),
      }),
    ).rejects.toThrow(/another transaction/);
  });
});
