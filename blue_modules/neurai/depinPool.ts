/** Pool bootstrap and persistent endpoint/genesis/identity/root pinning, in
 * both modes: the classic pool key (RPC 6) and the PQ pool address (RPC 7).
 * TOFU records an observed first contact; a later change of key, address or
 * mode requires explicit user action. A verified directory still needs
 * independent ownership checks.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  callDepinRpc,
  getDepinPoolInfo,
  isPoolPinMismatch,
  poolAddressFingerprint,
  poolKeyFingerprint,
  type DepinPoolInfoResult,
  type DepinPoolPin,
  type DepinTrust,
} from './depinMsg';
import { createDepinRpc, depinServiceId, type DepinRpc, type RawRpcCall } from './depinRpcAdapter';
import { adoptContext, poolRootOf, type DepinPoolMode, type VerifiedPool } from './depinPoolView';

export {
  adoptContext,
  isPqPool,
  poolModeOf,
  poolRootOf,
  type DepinPoolMode,
  type VerifiedPool,
  type VerifiedPoolClassic,
  type VerifiedPoolPQ,
} from './depinPoolView';

const KEY_PREFIX = 'depin_pool_pin_';

/** In-memory mirror so repeated calls in one session skip storage. */
const pins = new Map<string, DepinPoolPin>();

export function pinMode(pin: DepinPoolPin): DepinPoolMode {
  return pin.protocol === 7 ? 'pq' : 'classic';
}

/** What a pin trusts: the pool key in the classic mode, the pool address in the PQ mode. */
function pinIdentity(pin: DepinPoolPin): string {
  return pin.protocol === 7 ? `pq|${pin.poolAddress}` : `classic|${pin.poolPublicKey}`;
}

/**
 * Short, comparable form of a pool key, for showing the user.
 *
 * The digest is the library's, not a local abbreviation: the only thing a
 * fingerprint is good for is being read out and compared against what another
 * client shows for the same pool, and two tools that disagree on how to shorten
 * a key make that impossible.
 */
export function poolFingerprint(poolPublicKey: string): string {
  const key = String(poolPublicKey || '');
  if (!key) return key;
  try {
    return poolKeyFingerprint(key);
  } catch {
    // Not a parseable key (an unknown counterpart in a mismatch): show what we
    // have rather than hiding the difference the user is being asked about.
    return key.length < 16 ? key : `${key.slice(0, 8)}…${key.slice(-8)}`;
  }
}

/** Short, comparable form of what a pin trusts, as other clients show it. */
export function pinFingerprint(pin: DepinPoolPin): string {
  if (pin.protocol !== 7) return poolFingerprint(pin.poolPublicKey);
  try {
    return poolAddressFingerprint(pin.poolAddress);
  } catch {
    return pin.poolAddress;
  }
}

/** Raised when the endpoint no longer matches its pin: another key, address or mode. */
export class DepinPoolPinMismatchError extends Error {
  readonly serviceId: string;
  readonly expectedFingerprint: string;
  readonly seenFingerprint: string;
  readonly expectedMode: DepinPoolMode;
  /** Null when the endpoint's new identity could not be read. */
  readonly seenMode: DepinPoolMode | null;
  /**
   * The verified identity the endpoint presents now. Only an explicit user
   * decision may adopt it ({@link trustNewPool}), and it must be this exact
   * pin, the one whose fingerprint was shown.
   */
  readonly seenPin: DepinPoolPin | null;

  constructor(serviceId: string, expected: DepinPoolPin, seen: DepinPoolPin | null) {
    const expectedFingerprint = pinFingerprint(expected);
    const seenFingerprint = seen ? pinFingerprint(seen) : 'unknown';
    const expectedMode = pinMode(expected);
    const seenMode = seen ? pinMode(seen) : null;
    const modeChange = seenMode && seenMode !== expectedMode;
    super(
      (modeChange
        ? `The DePIN server ${serviceId} now runs the ${seenMode === 'pq' ? 'post-quantum' : 'classic'} mode, with a new identity. `
        : `The DePIN pool identity for ${serviceId} changed. `) +
        `This can mean the service was legitimately re-keyed, or that something is impersonating it. ` +
        `Nothing was read or sent. Pinned ${expectedFingerprint}, received ${seenFingerprint}.`,
    );
    this.name = 'DepinPoolPinMismatchError';
    this.serviceId = serviceId;
    this.expectedFingerprint = expectedFingerprint;
    this.seenFingerprint = seenFingerprint;
    this.expectedMode = expectedMode;
    this.seenMode = seenMode;
    this.seenPin = seen;
  }
}

function isUsablePin(pin: Partial<DepinPoolPin> | null | undefined): pin is DepinPoolPin {
  if (!pin?.serviceId) return false;
  return pin.protocol === 7 ? !!(pin as { poolAddress?: string }).poolAddress : !!(pin as { poolPublicKey?: string }).poolPublicKey;
}

export async function loadPin(serviceId: string): Promise<DepinPoolPin | null> {
  const cached = pins.get(serviceId);
  if (cached) return cached;
  try {
    const raw = await AsyncStorage.getItem(KEY_PREFIX + serviceId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DepinPoolPin;
    if (!isUsablePin(parsed)) return null;
    pins.set(serviceId, parsed);
    return parsed;
  } catch {
    return null;
  }
}

export async function savePin(pin: DepinPoolPin): Promise<void> {
  pins.set(pin.serviceId, pin);
  try {
    await AsyncStorage.setItem(KEY_PREFIX + pin.serviceId, JSON.stringify(pin));
  } catch {
    // A pin that cannot be persisted still guards this session; losing it only
    // means the next launch re-does TOFU.
  }
}

/** Drops a pin so the next contact re-pins. Only for an explicit user action. */
export async function forgetPin(serviceId: string): Promise<void> {
  pins.delete(serviceId);
  try {
    await AsyncStorage.removeItem(KEY_PREFIX + serviceId);
  } catch {
    /* nothing to undo */
  }
}

/**
 * Adopts the identity a mismatch showed the user, after they accepted it.
 * Exactly that pin is stored: a server that changes again before the next
 * contact is refused again.
 */
export async function trustNewPool(pin: DepinPoolPin): Promise<void> {
  if (!isUsablePin(pin)) throw new Error('Not a DePIN pool pin');
  await savePin(pin);
}

/** The mode of the pool pinned for this endpoint, or null before the first contact. */
export async function pinnedPoolMode(network: string, url: string): Promise<DepinPoolMode | null> {
  const pin = await loadPin(depinServiceId(network, url));
  return pin ? pinMode(pin) : null;
}

/** The identity the endpoint presents now, on trust, for the user to judge. Never stored here. */
async function observePool(rpc: DepinRpc, serviceId: string, network: string): Promise<DepinPoolPin | null> {
  try {
    return (await getDepinPoolInfo({ rpc, serviceId, trust: { mode: 'tofu' }, network })).pin ?? null;
  } catch {
    return null;
  }
}

/**
 * Fetches `depingetmsginfo`, verifies its `poolsig` and enforces the pin.
 *
 * @param params.call - RPC function bound to the node
 * @param params.network - Chain the wallet is on
 * @param params.url - Endpoint URL, used with the network as the pin's identity
 * @returns The verified pool info plus whether this was a first contact
 * @throws {DepinPoolPinMismatchError} If the endpoint answers with another identity or mode
 */
export async function getVerifiedPool(params: {
  call: RawRpcCall;
  network: string;
  url: string;
  persistPin?: boolean;
}): Promise<VerifiedPool> {
  const serviceId = depinServiceId(params.network, params.url);
  const stored = await loadPin(serviceId);
  const rpc = createDepinRpc(params.call);

  const trust: DepinTrust = stored ? { mode: 'pinned', pin: stored } : { mode: 'tofu' };

  let result: DepinPoolInfoResult;
  try {
    result = await getDepinPoolInfo({ rpc, serviceId, trust, network: params.network });
  } catch (err) {
    // The library refuses a pool that no longer matches its pin (another key,
    // address or mode). Read what it presents now, so the user can compare the
    // two fingerprints and decide; nothing of it is trusted or stored here.
    if (stored && (isPoolPinMismatch(err) || /pin|mismatch|poolPublicKey|pool_address/i.test(String((err as Error)?.message ?? '')))) {
      throw new DepinPoolPinMismatchError(serviceId, stored, await observePool(rpc, serviceId, params.network));
    }
    throw err;
  }

  const seen: DepinPoolPin | null =
    result.pin ?? (result.info?.depinpoolpkey ? { serviceId, poolRoot: '', poolPublicKey: String(result.info.depinpoolpkey) } : null);
  if (stored && seen && pinIdentity(seen) !== pinIdentity(stored)) {
    throw new DepinPoolPinMismatchError(serviceId, stored, seen);
  }

  if (!stored && result.pin && params.persistPin !== false) await savePin(result.pin);

  return {
    ...result,
    firstContact: !stored,
    fingerprint: seen ? pinFingerprint(seen) : '',
  } as VerifiedPool;
}

/** What `depinpoolstats` reports once its envelope has been verified. */
export interface DepinPoolStats {
  enabled?: boolean;
  token?: string;
  total_messages?: number;
  newest_message?: string;
  oldest_message?: string;
  [key: string]: unknown;
}

/** Authenticate live stats and adopt their signed membership context. */
export async function getVerifiedPoolStats(params: { call: RawRpcCall; pool: VerifiedPool }): Promise<DepinPoolStats> {
  const result = await callDepinRpc({ rpc: createDepinRpc(params.call), context: params.pool.context, method: 'depinpoolstats' });
  adoptContext(params.pool, result.context);
  return {
    ...result.body,
    stream_id: params.pool.info.stream_id,
    admission_sequence: params.pool.info.admission_sequence,
    membership_revision: result.context.membership_revision,
    instance_id: result.context.instance_id,
  };
}

/** Bootstrap already contains the admission high water; no second request is needed for activity. */
export function summarizeVerifiedPool(pool: VerifiedPool): DepinPoolStats {
  return {
    enabled: pool.info.enabled,
    token: poolRootOf(pool),
    total_messages: typeof pool.info.messages === 'number' ? pool.info.messages : undefined,
    newest_message: typeof pool.info.newestmessage === 'string' ? pool.info.newestmessage : '',
    stream_id: pool.info.stream_id,
    admission_sequence: pool.info.admission_sequence,
    membership_revision: pool.context.membership_revision,
    instance_id: pool.context.instance_id,
  };
}
