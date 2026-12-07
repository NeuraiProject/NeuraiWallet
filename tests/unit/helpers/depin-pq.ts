/**
 * A pool in the PQ mode (RPC 7, envelope format 4), enough to drive the
 * wallet's flows with the real SDK cryptography: signed descriptor, public
 * requests in clear, authenticated ones sealed to its ML-KEM-768 transport key,
 * signed and encrypted answers, sequence reads with chained challenges.
 * Ported from the SDK's own test pool. No network connections.
 */
import { gcm } from '@noble/ciphers/aes.js';
import { parseRpcJson, stringifyRpcJson, TESTNET_GENESIS_HASH } from '@neuraiproject/neurai-rpc';

import { getVerifiedPool, type VerifiedPoolPQ } from '../../../blue_modules/neurai/depinPool';

export const sdk: typeof import('@neuraiproject/neurai-depin-msg') = require('@neuraiproject/neurai-depin-msg');

const Z32 = '00'.repeat(32);
let count = 0;

function seal(key: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Uint8Array {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  return sdk.concatBytes(nonce, gcm(key, nonce, aad).encrypt(plaintext));
}
function open(key: Uint8Array, sealed: Uint8Array, aad: Uint8Array): Uint8Array | null {
  try {
    return gcm(key, sealed.subarray(0, 12), aad).decrypt(sealed.subarray(12));
  } catch {
    return null;
  }
}
function rpcError(code: number, message: string, data?: unknown) {
  return Object.assign(new Error(message), { code, message, data });
}

export interface PqPoolOptions {
  root?: string;
  /** address → registered reception key (hex), or null for a holder without one. */
  holders: Map<string, string | null>;
  maxRecipients?: number;
}

export async function fakePqPool(options: PqPoolOptions) {
  const root = options.root ?? '&PQTEST';
  const signer = await sdk.createSoftwareIdentity({ addressType: 'pq', pqSeed: '11'.repeat(32), network: 'test' });
  const transport = await sdk.deriveDepinReceiveKeys({
    address: signer.address,
    network: 'test',
    bip39Seed: new Uint8Array(64).fill(0x42),
  });
  const url = `https://pq.test.invalid/${++count}`;
  const stream = '44'.repeat(32);
  const state = {
    instance: '22'.repeat(32),
    revision: '33'.repeat(32),
    seq: 0n,
    messages: [] as Array<Record<string, unknown> & { sequence: bigint; token: string }>,
    challenges: new Map<string, string>(),
    requests: [] as Array<{ method: string; sealed: boolean; address?: string }>,
  };
  const transportKeyId = sdk.mlKemKeyId(transport.publicKey);

  async function respond(method: string, body: unknown, ctx: { requestHash: string; outer?: string; responseKey?: Uint8Array | null }) {
    const outer = ctx.outer ?? Z32;
    const r: Record<string, unknown> = {
      protocol: 7,
      network: TESTNET_GENESIS_HASH,
      pool_address: signer.address,
      pool_root: root,
      instance_id: state.instance,
      transport_key_id: transportKeyId,
      outer_hash: outer,
      membership_revision: state.revision,
      membership_height: 100,
      membership_blockhash: '55'.repeat(32),
      request_hash: ctx.requestHash,
      body_kind: ctx.responseKey ? 1 : 0,
      poolsig: '',
    };
    const plain = new TextEncoder().encode(stringifyRpcJson(body));
    if (ctx.responseKey)
      r.encrypted = sdk.bytesToHex(seal(ctx.responseKey, plain, sdk.concatBytes(sdk.hexToBytes(outer), sdk.hexToBytes(ctx.requestHash))));
    else r.body = sdk.bytesToHex(plain);
    r.poolsig = await signer.signMessage(sdk.buildDepinRpcResponsePreimagePQ({ method, reply: r as never }));
    return r;
  }

  const kemKey = (address: string) => {
    const ek = options.holders.get(address);
    return ek
      ? { suite: 'ML-KEM-768', pubkey: ek, key_id: sdk.mlKemKeyId(ek), height: 50, blockhash: '66'.repeat(32), txid: '77'.repeat(32) }
      : null;
  };
  const issue = (address: string, token: string) => {
    const challenge = sdk.bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
    state.challenges.set(challenge, `${address}|${token}`);
    return challenge;
  };

  async function answer(method: string, r: any): Promise<unknown> {
    switch (method) {
      case 'depingetmsginfo':
        return {
          enabled: true,
          token: root,
          maxrecipients: options.maxRecipients ?? 20,
          maxmessagesize: 1024,
          protocol: 7,
          mode: 'pq',
          accepted_protocols: [7],
          network: TESTNET_GENESIS_HASH,
          instance_id: state.instance,
          server_time_ms: Date.now(),
          membership_revision: state.revision,
          membership_height: 100,
          membership_blockhash: '55'.repeat(32),
          pool_root: root,
          pool_address: signer.address,
          transport_kem_suite: 'ML-KEM-768',
          transport_kem_pubkey: transport.publicKey,
          transport_key_id: transportKeyId,
          address_types: ['legacy', 'ecdsa', 'pq'],
          content_formats: [4],
          state_format: 4,
          max_message_wire_bytes: 81920,
          max_signature_bytes: 4000,
          depinpooladdress: signer.address,
          depinpoolslot: 0,
          stream_id: stream,
          admission_sequence: state.seq,
          messages: state.messages.length,
        };
      case 'depingetancestorrecipients': {
        const listed = [...options.holders.keys()]
          .filter(a => options.holders.get(a))
          .map(address => ({ address, key_id: kemKey(address)!.key_id }));
        return {
          token: r.token,
          stop_at: r.args.stop_at ?? root,
          ancestors: r.token === root ? [root] : [r.token, root],
          recipients: listed,
          returned: listed.length,
          max_results: r.args.max_results,
          truncated: false,
          skipped_no_pubkey: [...options.holders.values()].filter(v => !v).length,
          skipped_no_pubkey_complete: true,
          skipped_restricted: 0,
          skipped_restricted_complete: true,
        };
      }
      case 'depingetkemkeys':
        return { keys: r.args.addresses.map((address: string) => ({ address, kem_key: kemKey(address) })) };
      case 'depinchallenge':
        return { challenge: issue(r.address, r.token), expires_in: 300, type: r.args.type ?? 'receive' };
      case 'depinsubmitmsg': {
        const parsed = await sdk.parseDepinMessage(r.args.message, { expectedNetworkHash: TESTNET_GENESIS_HASH });
        const served = {
          hash: parsed.hash,
          token: parsed.token,
          sender: parsed.senderAddress,
          timestamp: parsed.timestamp,
          message_type: parsed.messageType,
          encrypted_payload_hex: parsed.encryptedPayloadHex,
          signature_hex: parsed.signatureHex,
        };
        const check = await sdk.verifyDepinReceivedMessage(served, { network: 'test', expectedNetworkHash: TESTNET_GENESIS_HASH });
        if (!check.signatureValid || parsed.senderAddress !== r.address)
          return { error: { code: -25, message: 'Invalid message signature' } };
        state.messages.push({ ...served, sequence: ++state.seq });
        return { result: 'success', hash: parsed.hash, timestamp: parsed.timestamp };
      }
      case 'depinreceiveseq': {
        if (state.challenges.get(r.challenge) !== `${r.address}|${r.token}`)
          return { error: { code: -32600, message: 'Challenge unknown', data: { depin_error: 'challenge_invalid' } } };
        state.challenges.delete(r.challenge);
        const cursor = r.args.cursor as { after_seq: string | number | bigint; stream_id: string } | null;
        const found = state.messages.filter(
          m => m.sequence > BigInt(cursor?.after_seq ?? 0) && (m.token === r.token || m.token.startsWith(r.token + '/')),
        );
        const page = found.slice(0, Number(r.args.limit));
        return {
          messages: page,
          has_more: found.length > page.length,
          cursor: {
            version: 1,
            stream_id: stream,
            after_seq: page.slice(-1)[0]?.sequence ?? state.seq,
            scope: r.token,
            address: r.address,
            from_timestamp: r.args.from_timestamp,
          },
          next_challenge: issue(r.address, r.token),
          next_expires_in: 300,
        };
      }
      case 'depinpoolstats':
        return { enabled: true, token: root, total_messages: state.messages.length };
      default:
        return { error: { code: -8, message: 'unknown method' } };
    }
  }

  const call = jest.fn(async (method: string, params: unknown[]) => {
    const param = params[0] as any;
    if (param?.protocol !== 7)
      throw rpcError(-8, 'DePIN unsupported_protocol: this pool serves protocol 7 (pq mode)', {
        depin_error: 'unsupported_protocol',
        expected_protocol: 7,
        mode: 'pq',
      });
    if (!('sealed' in param)) {
      const requestHash = sdk.depinRequestHashPQ(method, param);
      if (method !== 'depingetmsginfo' && sdk.depinRequestKindPQ(method, param) !== 0)
        throw rpcError(-8, 'DePIN v7: authenticated requests travel sealed to the transport key of the pool');
      state.requests.push({ method, sealed: false });
      return respond(method, await answer(method, param), { requestHash });
    }
    if (param.pool_address !== signer.address || param.instance_id !== state.instance || param.transport_key_id !== transportKeyId)
      throw rpcError(-32600, 'DePIN transport error');
    const kemCiphertext = sdk.hexToBytes(param.kem_ct);
    const outer = sdk.depinOuterHash(method, param, kemCiphertext);
    const keys = sdk.depinTransportKeys(sdk.mlKemDecapsulate(kemCiphertext, transport.secretKey), outer);
    const inner = open(keys.requestKey, sdk.hexToBytes(param.sealed), outer);
    if (!inner) throw rpcError(-32600, 'DePIN transport error');
    const outerHex = sdk.bytesToHex(outer);
    const r = parseRpcJson(new TextDecoder().decode(inner)) as any;
    const requestHash = sdk.depinRequestHashPQ(method, r);
    state.requests.push({ method, sealed: true, address: r.address });
    const valid = await sdk.verifyDepinAddressMessage('DEPIN-RPC-REQUEST-v7|' + requestHash, r.signature, r.address);
    const body = valid
      ? await answer(method, r)
      : { error: { code: -32600, message: 'signature_invalid', data: { depin_error: 'signature_invalid' } } };
    return respond(method, body, { requestHash, outer: outerHex, responseKey: keys.responseKey });
  });

  const verified = async (): Promise<VerifiedPoolPQ> => (await getVerifiedPool({ call, network: 'testnet', url })) as VerifiedPoolPQ;
  return { call, url, root, signer, state, verified };
}
