/**
 * Sending a DePIN message, in either pool mode.
 *
 * Replaces the hand-rolled assembly the app used to do — fetch each recipient's
 * key with `getpubkey`, build, wrap, submit — with the library calls that carry
 * the protocol's checks:
 *
 *   `buildDepinMessageForPool` resolves the recipient set through the pool. In
 *   the classic mode (RPC 6) it REFUSES any entry whose public key does not
 *   hash to its address; in the PQ mode (RPC 7) it encrypts to the reception
 *   keys registered on chain (NKEM), each checked against its key id. The old
 *   `getpubkey` path accepted whatever the server answered, so a hostile
 *   endpoint could hand back its own key for a real holder's address and read
 *   the message. That check is the reason this path exists.
 *
 *   `submitDepinMessage` hands the message to the pool (wrapped for its key in
 *   the classic mode, sealed to its transport key in the PQ mode) and verifies
 *   the confirmation's `poolsig` before opening it.
 *
 * What remains outside the library's reach is whether a listed address really
 * holds the token: that is on-chain data, checked separately and independently
 * by `depinRecipientAudit`.
 */
import {
  buildDepinMessageForPool,
  buildDepinMessageForPoolPQ,
  createSoftwareIdentity,
  decodeDepinRecipientDirectory,
  decodeDepinRecipientDirectoryPQ,
  callDepinRpc,
  depinNetwork,
  normalizeDepinToken,
  submitDepinMessage,
  isVerifiedDepinRpcError,
  type DepinAnyContext,
  type DepinIdentity,
} from './depinMsg';
import { createDepinRpc, type RawRpcCall } from './depinRpcAdapter';
import { adoptContext, isPqPool, poolRootOf, type VerifiedPool } from './depinPoolView';
import { requireClassicSigner, type DepinChatSigner } from './depinChatSigner';

export interface DepinSendResult {
  /** Hash the pool assigned to the message, for deduplication and receipts. */
  messageHash: string;
  /** How many recipients the message was encrypted to, sender included. */
  recipientCount: number;
  /** True when the pool reported more eligible recipients than it returned. */
  truncated: boolean;
}

/**
 * Builds a classic signer backed by the wallet key.
 *
 * The return type is the shared {@link DepinIdentity}, not a software-specific
 * one: a hardware signer implements the same three capabilities, so the send
 * path below never learns which kind it holds.
 *
 * @param privateKey - WIF or 64-hex private key of the DePIN identity address
 * @param network - Chain, needed to derive the address the same way the node does
 */
export function softwareIdentity(privateKey: string, network: string, address?: string): Promise<DepinIdentity> {
  return createSoftwareIdentity({ privateKey, network, address });
}

interface BuiltForPool {
  hex: string;
  recipientCount?: number;
  context: DepinAnyContext;
}

/** Rebuild at most once after an authenticated rejection before admission.
 * A timeout, malformed reply, signature failure or unknown outcome is never retried.
 */
async function submitWithFreshRecipients(
  params: {
    call: RawRpcCall;
    pool: VerifiedPool;
    identity: DepinChatSigner;
  },
  build: () => Promise<BuiltForPool>,
): Promise<DepinSendResult> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const built = await build();
      const receipt = await submitDepinMessage({
        rpc: createDepinRpc(params.call),
        identity: params.identity,
        messageHex: built.hex,
        context: built.context,
      });
      adoptContext(params.pool, receipt.context);
      return { messageHash: receipt.hash, recipientCount: built.recipientCount ?? 0, truncated: false };
    } catch (error) {
      if (attempt || !isVerifiedDepinRpcError(error) || !(error.depinError === 'membership_stale' || error.code === -26)) throw error;
      adoptContext(params.pool, error.context);
      await new Promise<void>((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error('DePIN recipients changed repeatedly');
}

/** Builds for the pool's mode: classic format 3 or PQ format 4. */
function buildForPool(
  params: { call: RawRpcCall; pool: VerifiedPool; identity: DepinChatSigner; network: string },
  fields: { token: string; message: string; timestamp: number; messageType: 'group' | 'private'; selectedAddresses?: string[] },
) {
  const pool = params.pool;
  const common = {
    rpc: createDepinRpc(params.call),
    token: fields.token,
    poolRoot: normalizeDepinToken(poolRootOf(pool)),
    maxRecipients: pool.info.maxrecipients,
    network: depinNetwork(params.network),
    maxMessageBytes: pool.info.maxmessagesize,
    message: fields.message,
    timestamp: fields.timestamp,
    messageType: fields.messageType,
    ...(fields.selectedAddresses ? { selectedAddresses: fields.selectedAddresses } : {}),
  };
  if (isPqPool(pool)) {
    return buildDepinMessageForPoolPQ({ ...common, context: pool.context, identity: params.identity }).then(built => ({
      built: built as BuiltForPool,
      skipped: built.resolution?.skipped
        ? { keysComplete: built.resolution.skipped.noKeyComplete, restrictedComplete: built.resolution.skipped.restrictedComplete }
        : null,
    }));
  }
  return buildDepinMessageForPool({ ...common, context: pool.context, identity: requireClassicSigner(params.identity) }).then(built => ({
    built: built as BuiltForPool,
    skipped: built.resolution?.skipped
      ? { keysComplete: built.resolution.skipped.noPubKeyComplete, restrictedComplete: built.resolution.skipped.restrictedComplete }
      : null,
  }));
}

/**
 * Sends a group message to every holder of a token.
 *
 * @throws If the pool reports a truncated recipient set. A truncated list is
 *   not a smaller group — it is an unknown one, and encrypting to it would
 *   silently exclude holders who should have received the message.
 */
export async function sendDepinGroupMessage(params: {
  call: RawRpcCall;
  pool: VerifiedPool;
  identity: DepinChatSigner;
  token: string;
  message: string;
  timestamp: number;
  network: string;
}): Promise<DepinSendResult> {
  const token = normalizeDepinToken(params.token);

  return submitWithFreshRecipients(params, async () => {
    const { built, skipped } = await buildForPool(params, {
      token,
      message: params.message,
      timestamp: params.timestamp,
      messageType: 'group',
    });

    // `null` is not permission either: it means the pool did not say whether the
    // skip accounting was complete, which is the same unknown group as `false`.
    const truncated = skipped ? skipped.keysComplete !== true || skipped.restrictedComplete !== true : false;
    if (truncated) {
      throw new Error(
        'The pool returned a truncated recipient list, so some holders of this token would silently ' +
          'miss the message. Nothing was sent.',
      );
    }

    return built;
  });
}

/** One holder of the token, with the key the pool bound to it and the library checked. */
export interface VerifiedRecipient {
  address: string;
  /** Revealed public key (classic mode); null in the PQ mode. */
  pubkey: string | null;
  /** Id of the registered reception key (PQ mode); null in the classic mode. */
  keyId: string | null;
}

/**
 * The pool's complete directory, with every exact address/key binding checked.
 * Its signature authenticates the pool statement; independent asset-ownership
 * verification remains an application policy in depinRecipientAudit.
 */
export async function verifiedRecipients(params: {
  call: RawRpcCall;
  pool: VerifiedPool;
  token: string;
  senderPubKey: string;
  senderAddress: string;
  network: string;
}): Promise<VerifiedRecipient[]> {
  const rpc = createDepinRpc(params.call);
  const token = normalizeDepinToken(params.token);
  const poolRoot = normalizeDepinToken(poolRootOf(params.pool));
  const network = depinNetwork(params.network);

  const result = await callDepinRpc({
    rpc,
    context: params.pool.context,
    method: 'depingetancestorrecipients',
    token,
    args: { max_results: 10000, stop_at: poolRoot },
  });

  if (isPqPool(params.pool)) {
    const entries = await decodeDepinRecipientDirectoryPQ(result.body, { token, poolRoot, network });
    adoptContext(params.pool, result.context);
    return entries.map(entry => ({ address: entry.address, pubkey: null, keyId: entry.keyId }));
  }

  const body = result.body as { recipients?: Array<{ address?: unknown; pubkey?: unknown }> };
  await decodeDepinRecipientDirectory(body, { token, poolRoot, network });
  adoptContext(params.pool, result.context);

  const pairs: VerifiedRecipient[] = [];
  for (const entry of body.recipients ?? []) {
    if (typeof entry?.address === 'string' && typeof entry?.pubkey === 'string') {
      pairs.push({ address: entry.address, pubkey: entry.pubkey, keyId: null });
    }
  }
  return pairs;
}

/**
 * Sends a message to one holder only.
 *
 * Encrypted to exactly two keys, the recipient's and the sender's — the library
 * adds the sender's itself, so only the recipient is named. Leaving the sender
 * out would mean the sender could never read their own message back from the
 * pool on another device. (In the PQ mode the sender's entry exists once its
 * reception key is registered.)
 *
 * The recipient's key is resolved HERE from the pool's verified list rather than
 * accepted from the caller: a caller-supplied key is exactly the substitution
 * the binding checks exist to prevent.
 *
 * The plaintext carries a `@<address> ` tag so the sender can place the message
 * in the right conversation from any device. The envelope names the sender only,
 * never the recipient, so without the tag a sender's own messages are
 * unplaceable anywhere their local bookkeeping is missing.
 */
export async function sendDepinPrivateMessage(params: {
  call: RawRpcCall;
  pool: VerifiedPool;
  identity: DepinChatSigner;
  token: string;
  toAddress: string;
  message: string;
  timestamp: number;
  network: string;
  senderPubKey?: string;
  /** Unused: the identity signs. Kept for callers of the RPC 6 version. */
  privateKey?: string;
}): Promise<DepinSendResult> {
  const token = normalizeDepinToken(params.token);

  return submitWithFreshRecipients(params, async () => {
    const { built } = await buildForPool(params, {
      token,
      selectedAddresses: [params.toAddress],
      timestamp: params.timestamp,
      message: `@${params.toAddress} ${params.message}`,
      messageType: 'private',
    });
    return built;
  });
}
