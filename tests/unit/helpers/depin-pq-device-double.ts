/**
 * A NeuraiHW device double for the DePIN PQ mode (RPC 7, envelope format 4),
 * following the firmware contract (the depin_pq_* verbs of Protocol.cpp) with
 * the SDK's reference crypto: it rebuilds every preimage from structured fields,
 * signs only for its address, channel and pinned pool, and opens envelopes with
 * a reception key the host never sees. Test-only keys; nothing touches a network.
 */
import * as bitcoin from 'bitcoinjs-lib';
import { NeuraiESP32, type INeuraiTransport } from '@neuraiproject/neurai-sign-esp32/react-native';
import { sign as signNeuraiTransaction } from '@neuraiproject/neurai-sign-transaction';
import { encodeDestinationScript } from '@neuraiproject/neurai-create-transaction';

import { RPC6_PING, TESTNET_GENESIS } from './depin-device-double';

const sdk: any = require('@neuraiproject/neurai-depin-msg');

export const PQ_PING = {
  ...RPC6_PING,
  firmware_version: '0.2.5',
  capabilities: [...RPC6_PING.capabilities, 'depin_pq_v1'],
  depin_pq_rpc_version: 7,
  depin_pq_message_format: 4,
  depin_kem_suite: 'ML-KEM-768',
};

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const unb64 = (s: string) => Uint8Array.from(Buffer.from(s, 'base64'));

export async function pqDeviceDouble(options: {
  /** WIF of the device's Legacy DePIN key (account 100'). */
  wif: string;
  /** Words the device derives its receive/v1 reception key from. */
  mnemonic: string;
  path?: string;
  /** Return a registration whose change output was moved: a device that does not sign what it was asked. */
  tamperRegistration?: boolean;
}) {
  const me = await sdk.createSoftwareIdentity({ privateKey: options.wif, network: 'test', receive: { mnemonic: options.mnemonic } });
  const destId: Uint8Array = await sdk.depinDestinationId(me.address, 'test');
  const ownScript = Buffer.from(encodeDestinationScript(me.address));
  let session: { key: string; token: string; root: string; poolAddress: string } | null = null;
  let sessions = 0;
  const commands: Record<string, any>[] = [];
  const ok = (body: Record<string, unknown>) => ({ status: 'success', ...body }) as any;
  const fail = (message: string) => ({ status: 'error', message }) as any;
  const contextOf = (c: Record<string, any>) =>
    sdk.depinMessageContextPQ(
      { token: c.token, senderAddress: c.sender, timestamp: c.timestamp, messageTypeByte: c.message_type },
      TESTNET_GENESIS,
    );
  const kemKey = () =>
    ok({
      address: me.address,
      address_type: 'legacy',
      suite: 'ML-KEM-768',
      kem_pubkey: me.kemPublicKey,
      kem_key_id: me.kemKeyId,
      dest_id: hex(destId),
      genesis: TESTNET_GENESIS,
      network: 'xna-test',
      mnemonic_words: 24,
    });

  async function handle(c: Record<string, any>): Promise<any> {
    commands.push(c);
    if (c.action === 'ping') return PQ_PING;
    if (c.action === 'get_depin_identity') {
      return ok({
        address: me.address,
        pubkey: me.publicKey,
        genesis: TESTNET_GENESIS,
        path: options.path ?? "m/44'/1'/100'/0/0",
        network: 'xna-test',
        address_type: 'legacy',
        protocol_version: 2,
      });
    }
    if (c.action === 'depin_session_begin') {
      if (c.mode !== 'pq' || c.pool_pubkey || !c.pool_address || !String(c.token).startsWith(c.pool_root)) return fail('bad_pool_pin');
      session = { key: (++sessions).toString(16).padStart(32, '0'), token: c.token, root: c.pool_root, poolAddress: c.pool_address };
      return ok({
        session: true,
        token: c.token,
        session_key: session.key,
        expires_in_s: 900,
        max_session_s: 3600,
        rate_per_min: c.rate_per_min ?? 100,
        protocol_version: 2,
        mode: 'pq',
        address: me.address,
        address_type: 'legacy',
      });
    }
    if (c.action === 'depin_session_end') {
      session = null;
      return ok({});
    }
    // Outside a session these two ask the owner (approved here) and use address_type.
    if (c.action === 'get_depin_kem_key') return kemKey();
    if (c.action === 'depin_kem_register') {
      const tx = bitcoin.Transaction.fromHex(c.tx);
      const prev = bitcoin.Transaction.fromHex(c.prev_tx);
      const input = tx.ins[0];
      const spent = prev.outs[input?.index ?? -1];
      const nkem = Buffer.from(sdk.buildNkemScript(me.kemPublicKey), 'hex');
      const template =
        tx.ins.length === 1 &&
        tx.outs.length === 2 &&
        Buffer.from(input.hash).equals(Buffer.from(prev.getHash())) &&
        !!spent &&
        Buffer.from(spent.script).equals(ownScript) &&
        Buffer.from(tx.outs[0].script).equals(ownScript) &&
        tx.outs[1].value === 0n &&
        Buffer.from(tx.outs[1].script).equals(nkem);
      if (!template) return fail('not_a_kem_registration');
      const utxo = {
        txid: prev.getId(),
        outputIndex: input.index,
        satoshis: Number(spent.value),
        address: me.address,
        script: hex(ownScript),
      };
      let signed = signNeuraiTransaction('xna-legacy-test', c.tx, [utxo] as never, { [me.address]: options.wif } as never);
      if (options.tamperRegistration) {
        const moved = bitcoin.Transaction.fromHex(signed);
        moved.outs[0].value -= 1n;
        signed = moved.toHex();
      }
      return ok({ tx: signed, txid: bitcoin.Transaction.fromHex(signed).getId() });
    }
    if (!session || c.session_key !== session.key) return fail('session_required');
    if (c.action === 'depin_pq_sign_request') {
      let request = c.request as Record<string, any>;
      if (typeof c.message_b64 === 'string') {
        if (Object.keys(request.args ?? {}).length) return fail('bad_request');
        request = { ...request, args: { message: hex(unb64(c.message_b64)) } };
      }
      if (request.address !== me.address) return fail('wrong_sender');
      if (request.pool_address !== session.poolAddress || request.pool_root !== session.root) return fail('wrong_pool');
      if (request.network !== TESTNET_GENESIS) return fail('wrong_network');
      if (c.method !== 'depinsubmitmsg' && request.token !== session.token) return fail('wrong_token');
      const hash = sdk.depinRequestHashPQ(c.method, request);
      return ok({ signature: await me.signMessage(`DEPIN-RPC-REQUEST-v7|${hash}`), request_hash: hash, op_count: 1 });
    }
    if (c.action === 'depin_pq_sign_message') {
      if (c.token !== session.token) return fail('wrong_token');
      if (c.sender !== me.address) return fail('wrong_sender');
      const digest: Uint8Array = sdk.depinMessageDigestPQ(contextOf(c), unb64(c.encrypted_payload_b64));
      return ok({
        signature: await me.signMessage(`DEPIN-MSG-v4|${hex(digest)}`),
        message_hash: hex(Uint8Array.from(digest).reverse()),
        op_count: 1,
      });
    }
    if (c.action === 'depin_pq_open') {
      if (c.token !== session.token) return fail('wrong_token');
      const payload = unb64(c.encrypted_payload_b64);
      try {
        const plain = await sdk.openDepinEnvelopePQ(
          payload,
          { destId, publicKey: me.kemPublicKey, decapsulate: me.decapsulate },
          contextOf(c),
        );
        if (!plain) return fail('not_for_us');
        return ok({ plaintext_b64: Buffer.from(plain).toString('base64'), op_count: 1 });
      } catch {
        return fail('not_authentic');
      }
    }
    return fail('Unknown action');
  }

  const transport: INeuraiTransport = {
    connected: true,
    async open() {},
    async close() {},
    // The real transport sends JSON: a bigint would not survive it.
    sendCommand: command => handle(JSON.parse(JSON.stringify(command))),
    sendCommandFinal: command => handle(JSON.parse(JSON.stringify(command))),
    sendCommandHeartbeat: command => handle(JSON.parse(JSON.stringify(command))),
  };
  return {
    device: new NeuraiESP32({ transport }),
    me,
    destId: hex(destId),
    commands,
    /** Sessions the owner approved so far. */
    sessions: () => sessions,
    /** The device forgets its session, as after an idle timeout or a reboot. */
    dropSession: () => {
      session = null;
    },
  };
}
