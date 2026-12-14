import { Transaction, Psbt } from 'bitcoinjs-lib';
import { createXnaOutput } from '@neuraiproject/neurai-create-transaction';
import { NeuraiESP32, INeuraiTransport, encodeDestinationScript } from '@neuraiproject/neurai-sign-esp32/react-native';
import { getAddressByPath, getAddressPair, getHDKey, getPQAuthScriptAddress } from '@neuraiproject/neurai-key';
import { signPsbt } from '@neuraiproject/neurai-sign-transaction';
import { NeuraiHardwareWallet } from '../../class/wallets/neurai-hardware-wallet';
import { deriveHdAddress } from '../../blue_modules/neurai-hw/xpubDerivation';
import { RpcBackend } from '../../blue_modules/neurai/RpcBackend';
import { createVault } from '../../blue_modules/neurai/multivault/policy';

// A NeuraiHW in ECDSA mode (strict witness v3, m/84') set up with these words
// on testnet. The values are what the firmware reports (ESP32-testing
// test/hw/goldens.json and test_40_ecdsa.py).
const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const FINGERPRINT = '73c5da0a';
const ACCOUNT_PATH = "m/84'/1'/0'";
const DEVICE_XPUB = 'tpubDC8msFGeGuwnKG9Upg7DM2b4DaRqg3CUZa5g8v2SRQ6K4NSkxUgd7HsL2XVWbVm39yBA4LAxysQAm397zwQSQoQgewGiYZqrA9DsP4zbQ1M';
const DEVICE_ADDRESS = 'tnq1r0c9zl485wv7wcfutxfyv8k2ltpfk5hdyp3s7g4chlphx8d2m6npqwxvjya';
const DEVICE_PUBKEY = '02e7ab2537b5d49e970309aae06e9e49f36ce1c9febbd44ec8e0d1cca0b4f9c319';

const LEGACY_XPUB = 'xpub661MyMwAqRbcGmUDQVKxmhEESB5xTk8hbsdTSV3Pmhm3HE9Fj3s45R9Y8LwyaQWjXXPytZjuhTKSyCBPeNrB1VVWQq1HCvjbEZ27k44oNmg';
const recipient = deriveHdAddress(LEGACY_XPUB, 'xna-test', 0, 9).address;

describe('deriveHdAddress', () => {
  it("follows the device's m/84' tree, the one the software ECDSA wallets use", () => {
    expect(getHDKey('xna-test', MNEMONIC).derive(ACCOUNT_PATH).publicExtendedKey).toBe(DEVICE_XPUB);
    expect(deriveHdAddress(DEVICE_XPUB, 'xna-ecdsa-test', 0, 0)).toEqual({
      address: DEVICE_ADDRESS,
      pubkeyHex: DEVICE_PUBKEY,
      change: 0,
      index: 0,
    });
    for (const index of [0, 1, 7]) {
      const pair = getAddressPair('xna-test', MNEMONIC, 0, index);
      expect(deriveHdAddress(DEVICE_XPUB, 'xna-ecdsa-test', 0, index).address).toBe(pair.external.address);
      expect(deriveHdAddress(DEVICE_XPUB, 'xna-ecdsa-test', 1, index).address).toBe(pair.internal.address);
    }
  });

  it('keeps P2PKH for the Legacy chains and refuses the PQ ones', () => {
    expect(recipient).toMatch(/^t/);
    expect(() => deriveHdAddress(DEVICE_XPUB, 'xna-pq-test', 0, 0)).toThrow('no secp256k1 HD tree');
  });
});

function ecdsaWallet(): NeuraiHardwareWallet {
  const wallet = new NeuraiHardwareWallet();
  const path = `${ACCOUNT_PATH}/0/0`;
  wallet.setFromDeviceInfo(
    {
      status: 'success',
      device: 'NeuraiHW',
      version: '0.2.6',
      chip: 'ESP32-S3',
      network: 'NeuraiTest',
      key_type: 'ecdsa',
      coin_type: 1,
      master_fingerprint: FINGERPRINT,
      path,
      address: DEVICE_ADDRESS,
      pubkey: DEVICE_PUBKEY,
    },
    { status: 'success', type: 'ecdsa', address: DEVICE_ADDRESS, pubkey: DEVICE_PUBKEY, path },
    { status: 'success', bip32_pubkey: DEVICE_XPUB, master_fingerprint: FINGERPRINT, path: ACCOUNT_PATH },
  );
  return wallet;
}

function withFunds(wallet: NeuraiHardwareWallet, amount: bigint) {
  const previous = new Transaction();
  previous.version = 2;
  previous.addInput(Buffer.alloc(32, 1), 0);
  previous.addOutput(encodeDestinationScript(DEVICE_ADDRESS), amount);
  const utxo = {
    address: DEVICE_ADDRESS,
    txid: previous.getId(),
    outputIndex: 0,
    satoshis: amount.toString(),
    assetName: 'XNA',
    script: Buffer.from(previous.outs[0].script).toString('hex'),
  };
  const backend = new RpcBackend({ chain: wallet.network, url: 'http://127.0.0.1:19211' });
  jest.spyOn(backend, 'rpc').mockImplementation(async method => {
    if (method === 'getaddressutxos') return [utxo];
    if (method === 'getaddressmempool') return [];
    if (method === 'getrawtransaction') return previous.toHex();
    throw new Error('Unexpected RPC: ' + method);
  });
  jest.spyOn(backend, 'getAddressHistory').mockResolvedValue([]);
  wallet.setBackend(backend);
  return { previous };
}

/** A device double that signs `sign_psbt` with the seed's key, as the firmware does (strict v3 sighash). */
function signingDevice() {
  const leaf = getAddressByPath('xna-test', getHDKey('xna-test', MNEMONIC), `${ACCOUNT_PATH}/0/0`);
  const sent: Record<string, unknown>[] = [];
  const transport: INeuraiTransport = {
    connected: true,
    open: async () => {},
    close: async () => {},
    sendCommand: async () => ({ status: 'ok', device: 'NeuraiHW' }) as Awaited<ReturnType<INeuraiTransport['sendCommand']>>,
    sendCommandFinal: async (command: Record<string, unknown>) => {
      sent.push(command);
      const psbt = signPsbt(
        'xna-test',
        command.psbt as string,
        { [leaf.address]: leaf },
        { inputs: [{ index: 0, address: leaf.address }] },
      );
      return { status: 'success', psbt } as never;
    },
    sendCommandHeartbeat: async () => ({}) as never,
  };
  return { device: new NeuraiESP32({ transport }), sent };
}

describe('NeuraiHardwareWallet in ECDSA mode', () => {
  it('reads the device as an HD ECDSA wallet on the ECDSA testnet chain', async () => {
    const wallet = ecdsaWallet();
    expect(wallet.keyType).toBe('ecdsa');
    expect(wallet.walletKind).toBe('ecdsa');
    expect(wallet.network).toBe('xna-ecdsa-test');
    expect(wallet.xpub).toBe(DEVICE_XPUB);
    expect(wallet.accountPath).toBe(ACCOUNT_PATH);
    // `sign_message` signs with the account's 0/0 key.
    await expect(wallet.getConnectAddressAsync()).resolves.toBe(DEVICE_ADDRESS);
    expect(wallet.weOwnAddress(DEVICE_ADDRESS)).toBe(true);
  });

  it('discovers tnq1r… receive and change addresses from the xpub', async () => {
    const wallet = ecdsaWallet();
    withFunds(wallet, 100000000n);
    await expect(wallet.getReceiveAddressAsync()).resolves.toBe(DEVICE_ADDRESS);
    await expect(wallet.getChangeAddressAsync()).resolves.toBe(getAddressPair('xna-test', MNEMONIC, 0, 0).internal.address);
    expect(wallet.getCachedAddresses().every(a => a.startsWith('tnq1r'))).toBe(true);
  });

  it('signs a testnet MultiVault deposit with the simulated ECDSA device', async () => {
    const wallet = ecdsaWallet();
    withFunds(wallet, 500000000n);
    const { pay } = createVault({ roles: ['ALICE!', 'BOB!'], payments: 2 });
    expect(wallet.isAddressValid(pay.address)).toBe(true);
    const draft = await wallet.buildUnsignedSend(pay.address, 100000000n, { feeRate: 1 });
    const { device } = signingDevice();
    const { signedHex } = await wallet.signWithDevice(device, draft);
    const [output] = Transaction.fromHex(signedHex).outs;
    expect(Buffer.from(output.script).toString('hex')).toBe(createXnaOutput(pay.address, 100000000n).scriptPubKeyHex);
    expect(output.value).toBe(100000000n);
  });

  it('spends a witness v3 output through sign_psbt and finalizes the strict witness', async () => {
    const wallet = ecdsaWallet();
    const { previous } = withFunds(wallet, 100000000n);
    const draft = await wallet.buildUnsignedSend(recipient, 30000000n, { feeRate: 1 });
    expect(draft.keyType).toBe('ecdsa');

    const psbt = Psbt.fromBase64(draft.psbtBase64!);
    expect(Buffer.from(psbt.data.inputs[0].nonWitnessUtxo!).toString('hex')).toBe(previous.toHex());
    const [derivation] = psbt.data.inputs[0].bip32Derivation!;
    expect(derivation.path).toBe(`${ACCOUNT_PATH}/0/0`);
    expect(Buffer.from(derivation.pubkey).toString('hex')).toBe(DEVICE_PUBKEY);
    expect(Buffer.from(derivation.masterFingerprint).toString('hex')).toBe(FINGERPRINT);
    const change = getAddressPair('xna-test', MNEMONIC, 0, 0).internal.address;
    expect(Buffer.from(psbt.txOutputs[1].script).toString('hex')).toBe(encodeDestinationScript(change).toString('hex'));

    const { device, sent } = signingDevice();
    const { signedHex, txId } = await wallet.signWithDevice(device, draft);
    expect(sent[0].action).toBe('sign_psbt');

    const tx = Transaction.fromHex(signedHex);
    expect(tx.getId()).toBe(txId);
    const witness = tx.ins[0].witness.map(item => Buffer.from(item).toString('hex'));
    expect(witness).toHaveLength(4);
    expect(witness[0]).toBe('02');
    expect(witness[2]).toBe(DEVICE_PUBKEY);
    expect(witness[3]).toBe('51');
    expect(tx.outs.reduce((sum, out) => sum + out.value, draft.feeSats)).toBe(100000000n);
    // Sized as a witness v3 input: the fee at 1 sat/vB covers the real transaction, no more than a few bytes over.
    expect(draft.feeSats).toBeGreaterThanOrEqual(BigInt(tx.virtualSize()));
    expect(draft.feeSats).toBeLessThan(BigInt(tx.virtualSize()) + 10n);
  });
});

it('sizes the fee of a PQ hardware send for an ML-DSA witness, not a P2PKH input', async () => {
  const address = getPQAuthScriptAddress(
    'xna-authscript-test',
    'result pact model attract result puzzle final boss private educate luggage era',
    0,
    0,
  ).address;
  const wallet = new NeuraiHardwareWallet();
  wallet.keyType = 'pq';
  wallet.network = 'xna-pq-test';
  wallet.address = address;
  const previous = new Transaction();
  previous.addInput(Buffer.alloc(32, 1), 0);
  previous.addOutput(encodeDestinationScript(address), 100000000n);
  const backend = new RpcBackend({ chain: wallet.network, url: 'http://127.0.0.1:19211' });
  jest.spyOn(backend, 'rpc').mockImplementation(async method => {
    if (method === 'getaddressutxos') {
      return [
        {
          address,
          txid: previous.getId(),
          outputIndex: 0,
          satoshis: '100000000',
          assetName: 'XNA',
          script: Buffer.from(previous.outs[0].script).toString('hex'),
        },
      ];
    }
    if (method === 'getaddressmempool') return [];
    throw new Error('Unexpected RPC: ' + method);
  });
  wallet.setBackend(backend);
  const draft = await wallet.buildUnsignedSend(recipient, 1000000n, { feeRate: 1 });
  // One PQ input alone is ~977 vB (pubkey + ML-DSA-44 signature in the witness).
  expect(draft.feeSats).toBeGreaterThan(1000n);
});
