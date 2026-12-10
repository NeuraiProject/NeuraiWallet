/** Typed access to the DePIN SDK: the classic mode (RPC 6, ECIES format 3) and
 * the PQ mode (RPC 7, ML-KEM-768 envelope format 4). The IIFE remains portable
 * on Hermes without Node globals.
 */
import '@neuraiproject/neurai-depin-msg/dist/neurai-depin-msg.js';
import type * as Contract from '@neuraiproject/neurai-depin-msg';

type Library = typeof Contract;
function api(): Library {
  const sdk = (globalThis as { neuraiDepinMsg?: Library }).neuraiDepinMsg;
  if (!sdk || sdk.DEPIN_RPC_PROTOCOL !== 6 || sdk.DEPIN_RPC_PROTOCOL_PQ !== 7) throw new Error('DePIN SDK with RPC 6 and 7 is not loaded');
  return sdk;
}
/** The SDK namespace, for libraries that take it whole (the NeuraiHW DePIN client). */
export function depinSdk(): Library {
  return api();
}
export function normalizeDepinToken(token: string): string {
  const value = String(token ?? '').trim();
  if (!value) throw new Error('DePIN token is required');
  return value.startsWith('&') ? value : `&${value}`;
}
export function depinNetwork(network: string): Contract.Network {
  if (['mainnet', 'xna', 'xna-ecdsa', 'xna-pq'].includes(network)) return 'mainnet';
  if (['test', 'testnet', 'xna-test', 'xna-ecdsa-test', 'xna-pq-test'].includes(network)) return 'test';
  if (network === 'regtest') return 'regtest';
  throw new Error('Unsupported DePIN network');
}

/** Classic signer (RPC 6): signs requests and digests, opens bound replies. */
export type DepinIdentity = Contract.SenderIdentity;
/**
 * PQ-mode member (RPC 7): signs with its address and opens format 4 with its
 * reception key, or, on a NeuraiHW device, has the device open it (`openPayload`).
 */
export type DepinPqReader = Contract.PqModeIdentity &
  Pick<Contract.ReceiveCapability, 'kemPublicKey' | 'kemKeyId'> &
  (Pick<Contract.ReceiveCapability, 'decapsulate'> | { openPayload: Contract.OpenPayload });
export type DepinPoolPin = Contract.PoolPin | Contract.PoolPinPQ;
export type DepinPoolPinClassic = Contract.PoolPin;
export type DepinPoolPinPQ = Contract.PoolPinPQ;
export type DepinTrust = Contract.PoolTrust;
export type DepinPoolInfoClassic = Contract.DepinPoolInfoResult;
export type DepinPoolInfoPQ = Contract.DepinPoolInfoResultPQ;
export type DepinPoolInfoResult = DepinPoolInfoClassic | DepinPoolInfoPQ;
export type VerifiedDepinReply = Contract.VerifiedDepinReply;
export type DepinRpcContext = Contract.DepinRpcContext;
export type DepinRpcContextPQ = Contract.DepinRpcContextPQ;
export type DepinAnyContext = Contract.AnyDepinRpcContext;
export type DepinSequenceCursor = Contract.DepinSequenceCursor;
export type DepinChallenge = Contract.ChallengeResult;
export type DepinReceiveResult = Contract.ReceiveMessagesResult;
export type DepinRecipients = Contract.DepinRecipientsResolution;
export type DepinRecipientsPQ = Contract.DepinRecipientsResolutionPQ;
export type DepinBuildResult = Contract.BuildDepinMessageResult;
export type DepinPreimageResult = Contract.BuildDepinPreimageResult;
export type DepinAssembleParams = Contract.AssembleDepinMessageParams;
export type DepinReceiveKeys = Contract.DepinReceiveKeys;
export type DepinPoolBuildResult = Contract.BuildDepinMessageResult & {
  resolution: Contract.DepinRecipientsResolution;
  context: Contract.DepinRpcContext;
};
export type DepinPoolBuildResultPQ = Contract.BuildDepinMessagePQResult & {
  resolution: Contract.DepinRecipientsResolutionPQ;
  context: Contract.DepinRpcContextPQ;
};
/** Format 3 binds every envelope to its chain, so the network is mandatory. */
export type DepinBuildInput = Omit<Contract.BuildDepinMessageParams, 'network'> & { network: string };
export type DepinPoolInfoParams = Omit<Contract.DepinPoolInfoParams, 'network'> & { network?: string };
export type DepinChallengeParams = Parameters<Library['requestDepinChallenge']>[0];
export interface DepinServerWrapResult {
  sender: string;
  encrypted: string;
}

export const buildDepinMessage = (input: DepinBuildInput) =>
  api().buildDepinMessage({
    ...input,
    token: normalizeDepinToken(input.token),
    network: depinNetwork(input.network),
  });
export const buildDepinPreimage = (input: Omit<DepinBuildInput, 'privateKey'>) =>
  api().buildDepinPreimage({
    ...input,
    token: normalizeDepinToken(input.token),
    network: depinNetwork(input.network),
  });
export const assembleDepinMessage: Library['assembleDepinMessage'] = (params, signature) => api().assembleDepinMessage(params, signature);
/** Format 3 opens only under the context the envelope was sealed for: `messageContext` for content, `transportContext` for pool traffic. */
export const decryptDepinReceiveEncryptedPayload: Library['decryptDepinReceiveEncryptedPayload'] = (hex, key, context) =>
  api().decryptDepinReceiveEncryptedPayload(hex, key, context);
export const messageContext: Library['messageContext'] = (fields, genesis) => api().messageContext(fields, genesis);
export const transportContext: Library['transportContext'] = (use, genesis) => api().transportContext(use, genesis);
export const wrapMessageForServer: Library['wrapMessageForServer'] = (hex, key, address, genesis) =>
  api().wrapMessageForServer(hex, key, address, genesis);
export const unwrapMessageFromServer = (hex: string, key: string, options: Contract.EnvelopeNetwork): Promise<string | null> =>
  api().unwrapMessageFromServer(hex, key, options) as Promise<string | null>;
export const wifToHex: Library['wifToHex'] = (key) => api().wifToHex(key);
export const isWIF: Library['isWIF'] = (value) => api().isWIF(value);
/**
 * Discovers the pool. Without a pin the SDK asks protocol 6 first and follows
 * the pool's hint to 7; a pin keeps its own mode, and a pool that changed mode
 * fails with PoolPinMismatchError.
 */
export const getDepinPoolInfo = (params: DepinPoolInfoParams): Promise<DepinPoolInfoResult> =>
  api().getDepinPoolInfo({ ...params, network: params.network ? depinNetwork(params.network) : undefined });
export const createSoftwareIdentity = (params: {
  privateKey: string;
  network: string;
  address?: string;
  addressType?: 'legacy' | 'ecdsa';
}): Promise<DepinIdentity> => api().createSoftwareIdentity({ ...params, network: depinNetwork(params.network) });

/**
 * A member of a PQ pool: a Legacy or strict ECDSA key (`privateKey`) or a
 * strict PQ one (`pqSeed`, the 32-byte ML-DSA-44 seed), plus the receive/v1
 * reception key derived from the BIP39 seed of the wallet words.
 */
export function createPqModeIdentity(params: {
  network: string;
  address: string;
  bip39Seed: Uint8Array;
  privateKey?: string;
  addressType?: 'legacy' | 'ecdsa';
  pqSeed?: string;
}): Promise<DepinPqReader> {
  const network = depinNetwork(params.network);
  const receive = { bip39Seed: params.bip39Seed };
  if (params.pqSeed) {
    return api().createSoftwareIdentity({ addressType: 'pq', pqSeed: params.pqSeed, network, address: params.address, receive });
  }
  if (!params.privateKey) throw new Error('DePIN identity needs a private key');
  return api().createSoftwareIdentity({
    privateKey: params.privateKey,
    network,
    address: params.address,
    addressType: params.addressType,
    receive,
  });
}
export const requestDepinChallenge: Library['requestDepinChallenge'] = (params) => api().requestDepinChallenge(params);
export const receiveDepinMessages: Library['receiveDepinMessages'] = (params) => api().receiveDepinMessages(params);
/** Classic mode: resolves holders, encrypts format 3 and signs the digest with the identity. */
export const buildDepinMessageForPool = (
  params: Omit<Contract.ResolveDepinRecipientsParams, 'senderPubKey' | 'senderAddress'> &
    Omit<Contract.BuildDepinMessageParams, 'recipientPubKeys' | 'privateKey' | 'senderAddress' | 'senderPubKey'> & {
      identity: Contract.SenderIdentity;
      network: Contract.Network;
    },
): Promise<DepinPoolBuildResult> => api().buildDepinMessageForPool(params);
/** PQ mode: resolves the registered reception keys, builds format 4 and signs it with the identity. */
export const buildDepinMessageForPoolPQ = (
  params: Omit<Contract.ResolveDepinRecipientsPQParams, 'senderAddress'> & {
    identity: Contract.PqModeIdentity;
    timestamp: number;
    messageType: Contract.MessageType;
    message: string;
    maxMessageBytes?: number;
    network: Contract.Network;
  },
): Promise<DepinPoolBuildResultPQ> => api().buildDepinMessageForPool(params);
export const submitDepinMessage: Library['submitDepinMessage'] = (params) => api().submitDepinMessage(params);
export const verifyDepinReply: Library['verifyDepinReply'] = (params) => api().verifyDepinReply(params);
export const decodePlainReply: Library['decodePlainReply'] = (verified) => api().decodePlainReply(verified);
export const decodeDepinRecipientDirectory: Library['decodeDepinRecipientDirectory'] = (body, params) =>
  api().decodeDepinRecipientDirectory(body, params);
export const decodeDepinRecipientDirectoryPQ: Library['decodeDepinRecipientDirectoryPQ'] = (body, params) =>
  api().decodeDepinRecipientDirectoryPQ(body, params);
export const decodeDepinRecipients: Library['decodeDepinRecipients'] = (body, params) => api().decodeDepinRecipients(body, params);
export const poolKeyFingerprint: Library['poolKeyFingerprint'] = (key) => api().poolKeyFingerprint(key);
export const poolAddressFingerprint: Library['poolAddressFingerprint'] = address => api().poolAddressFingerprint(address);
export const callDepinRpc: Library['callDepinRpc'] = (params) => api().callDepinRpc(params);
export const createDepinRpcRequest: Library['createDepinRpcRequest'] = (params) => api().createDepinRpcRequest(params);
export const pubKeyMatchesAddress: Library['pubKeyMatchesAddress'] = (key, address, network) =>
  api().pubKeyMatchesAddress(key, address, network);

/** BIP39 seed of the wallet words: the root of the receive/v1 reception keys. */
export const bip39Seed = (mnemonic: string, passphrase?: string): Uint8Array => api().bip39Seed(mnemonic, passphrase);
/** The receive/v1 ML-KEM-768 key of an address (dk stays in memory). */
export const deriveDepinReceiveKeys = (params: { address: string; network: string; bip39Seed: Uint8Array }): Promise<DepinReceiveKeys> =>
  api().deriveDepinReceiveKeys({ address: params.address, network: depinNetwork(params.network), bip39Seed: params.bip39Seed });
/** Hex `NKEM` output script that registers a reception key. */
export const buildNkemScript = (publicKey: string): string => api().buildNkemScript(publicKey);
export const parseNkemScript: Library['parseNkemScript'] = script => api().parseNkemScript(script);
export const mlKemKeyId = (publicKey: string): string => api().mlKemKeyId(publicKey);

/** Only the SDK's authenticated, decrypted operation errors allow a safe retry. */
export function isVerifiedDepinRpcError(error: unknown): error is Contract.DepinRpcError {
  return error instanceof api().DepinRpcError;
}
/** The pool no longer matches its pin: another key or address, or another mode. */
export function isPoolPinMismatch(error: unknown): boolean {
  return error instanceof api().PoolPinMismatchError;
}
