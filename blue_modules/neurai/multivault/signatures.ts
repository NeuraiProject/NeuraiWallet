import { Buffer } from 'buffer';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { sha256 } from '@noble/hashes/sha256';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { buildStrictWitnessPQ, bytesToHex, PQ_PUBKEY_PREFIX, STRICT_PQ_PUBKEY_LENGTH } from '@neuraiproject/neurai-scripts';
import { signPsbt, type IPQPrivateKeyInput } from '@neuraiproject/neurai-sign-transaction';
import { Signature, verify } from '@noble/secp256k1';
import {
  decodeAddress,
  decodePsbt,
  getPsbtPreviousOutput,
  serializeOutput,
  serializeTransaction,
  type DecodedPsbt,
  type DecodedPsbtInput,
  type PsbtInputUpdate,
  type PsbtPartialSig,
} from '@neuraiproject/neurai-create-transaction';
import { scriptToAddress, signPsbtWithWallet, type PsbtWallet } from '../connect/psbt';
import { address, check } from './policy';

// Only used after reconstructing the issuance or proposal from confirmed coins.
// PQ signing is local to MultiVault. Neurai Connect keeps its own input policy.
export async function signVaultInputs(psbt: string, signInputs: { address: string; index: number }[], wallet: PsbtWallet) {
  check(signInputs.length, 'Missing signing inputs');
  if (decodeAddress(signInputs[0].address).type !== 'pq') {
    return signPsbtWithWallet({ psbt, signInputs }, wallet, true);
  }
  const decoded = decodePsbt(psbt);
  const keys: Record<string, IPQPrivateKeyInput> = {};
  for (const { index, address: holder } of signInputs) {
    const input = decoded.inputs[index];
    check(
      input?.previousTx && input.sighashType === 1 && !input.witnessScript && !input.finalScriptWitness && !input.partialSig.length,
      'Invalid PQ input',
    );
    const prev = getPsbtPreviousOutput(decoded, index);
    check(
      decodeAddress(address(holder, true)).type === 'pq' &&
        scriptToAddress(prev.scriptPubKeyHex, true) === holder &&
        wallet.weOwnAddress(holder),
      'Invalid PQ signing address',
    );
    if (keys[holder]) continue;
    const material = await wallet.getMessageSigningMaterial(holder);
    check(material && material.kind === 'pq', 'Missing PQ key');
    keys[holder] = { seedKey: material.seedKey, publicKey: material.publicKey };
  }
  return signPsbt('xna-pq-test', psbt, keys, { inputs: signInputs, debug: false });
}

// Strict v2 uses a final witness, not a PSBT partialSig. Only transport
// the versioned public key and signature. The other stack items are fixed.
export type RoleSignature = PsbtPartialSig | { pq: string };
const pqBytes = STRICT_PQ_PUBKEY_LENGTH + 2420 + 1; // ML-DSA-44 signature plus SIGHASH_ALL.
function decodePQ(value: string) {
  check(typeof value === 'string' && value.length === 4 * Math.ceil(pqBytes / 3), 'Invalid PQ signature size');
  const bytes = Buffer.from(value, 'base64');
  check(
    bytes.length === pqBytes && bytes.toString('base64') === value && bytes[0] === PQ_PUBKEY_PREFIX && bytes[pqBytes - 1] === 1,
    'Invalid PQ signature',
  );
  return { pubKey: bytes.subarray(0, STRICT_PQ_PUBKEY_LENGTH), signature: bytes.subarray(STRICT_PQ_PUBKEY_LENGTH) };
}

export function parseRoleSignature(sig: RoleSignature): RoleSignature {
  check(sig && typeof sig === 'object' && !Array.isArray(sig), 'Invalid role signature');
  if ('pq' in sig) {
    check(Object.keys(sig).length === 1, 'Unexpected PQ signature fields');
    decodePQ(sig.pq);
    return { pq: sig.pq };
  }
  check(
    Object.keys(sig).length === 2 &&
      typeof sig.pubkeyHex === 'string' &&
      /^0[23][a-f0-9]{64}$/.test(sig.pubkeyHex) &&
      typeof sig.signatureHex === 'string' &&
      /^[a-f0-9]{16,144}01$/.test(sig.signatureHex),
    'Invalid partial signature',
  );
  return { pubkeyHex: sig.pubkeyHex, signatureHex: sig.signatureHex };
}

export function readRoleSignature(input: DecodedPsbtInput): RoleSignature {
  const stack = input.finalScriptWitness;
  if (!stack) {
    check(input.partialSig.length === 1, 'Missing partial signature');
    return parseRoleSignature(input.partialSig[0]);
  }
  check(
    !input.partialSig.length &&
      stack.length === 4 &&
      stack[0] === '01' &&
      stack[3] === '51' &&
      stack[2].length === 2 * STRICT_PQ_PUBKEY_LENGTH,
    'Unexpected PQ witness',
  );
  return parseRoleSignature({ pq: Buffer.from(stack[2] + stack[1], 'hex').toString('base64') });
}

const hash = (bytes: Uint8Array) => sha256(sha256(bytes));
const uint32 = (n: number) => {
  const buf = Buffer.alloc(4);
  buf.writeUInt32LE(n);
  return buf;
};

// Only reconstructed v2, no-reference SIGHASH_ALL transactions enter here.
// For strict v2 PQ and v3 ECDSA the scriptCode is OP_TRUE, and the node
// appends witness version and auth type before the sighash flag.
export function verifyRoleSignature(decoded: DecodedPsbt, index: number, holder: string, sig: RoleSignature): PsbtInputUpdate {
  const tx = decoded.unsignedTx;
  check(tx.version === 2 && !tx.vrefin.length, 'Unexpected transaction version');
  const prev = getPsbtPreviousOutput(decoded, index);
  check(prev.valueSats === 0n, 'Role contains XNA');
  const target = decodeAddress(address(holder, true));
  const key =
    'pq' in sig
      ? { isPQ: true as const, ...decodePQ(sig.pq) }
      : { isPQ: false as const, pubKey: Buffer.from(sig.pubkeyHex, 'hex'), partial: sig };
  check((target.type === 'pq') === key.isPQ, 'Wrong signature type');
  const keyHash = ripemd160(sha256(key.pubKey));
  let digest: Uint8Array;
  if (target.type === 'p2pkh') {
    check(Buffer.from(target.program).equals(keyHash), 'Wrong public key');
    // SIGHASH_ALL uses the full owner script for this input only. chain.coin
    // has already required the canonical owner issue or transfer script.
    const inputs = tx.inputs.map((input, i) => ({ ...input, scriptSigHex: i === index ? prev.scriptPubKeyHex : '' }));
    const bytes = serializeTransaction({ ...tx, inputs }, { includeWitness: false });
    digest = hash(Buffer.concat([Buffer.from(bytes, 'hex'), uint32(1)]));
  } else {
    const tag = sha256(Buffer.from('NeuraiAuthScript'));
    const scriptHash = sha256(Uint8Array.of(0x51));
    const descriptor = target.type === 'pq' ? Uint8Array.of(2, 1) : Uint8Array.of(3, 2);
    const commitment = sha256(Buffer.concat([tag, tag, descriptor, keyHash, scriptHash]));
    check(Buffer.from(target.program).equals(commitment), 'Wrong signing key commitment');
    const points = tx.inputs.map(i => Buffer.concat([Buffer.from(i.txid, 'hex').reverse(), uint32(i.vout)]));
    digest = hash(
      Buffer.concat([
        uint32(2),
        hash(Buffer.concat(points)),
        hash(Buffer.concat(tx.inputs.map(i => uint32(i.sequence)))),
        points[index],
        Uint8Array.of(1, 0x51),
        Buffer.alloc(8),
        uint32(tx.inputs[index].sequence),
        hash(Buffer.concat(tx.outputs.map(serializeOutput))),
        uint32(tx.locktime),
        descriptor,
        uint32(1),
      ]),
    );
  }
  if (key.isPQ) {
    const raw = key.signature.subarray(0, -1);
    check(ml_dsa44.verify(raw, digest, key.pubKey.subarray(1)), 'PQ signature verification failed');
    return { finalScriptWitness: buildStrictWitnessPQ(key).map(bytesToHex) };
  }
  const der = key.partial.signatureHex.slice(0, -2);
  const signature = Signature.fromDER(der);
  check(signature.toDERHex() === der, 'Noncanonical DER signature');
  check(verify(signature, digest, key.pubKey, { strict: true }), 'Signature verification failed');
  return { partialSig: [key.partial] };
}
