/** Verified pool types and pure helpers shared by the send, receive and device
 * paths. Kept apart from depinPool (pins, storage) so those paths stay free of
 * persistence.
 */
import type { DepinAnyContext, DepinPoolInfoClassic, DepinPoolInfoPQ } from './depinMsg';

/** The two modes of a DePIN pool. A pin of 5.x carries no protocol: classic. */
export type DepinPoolMode = 'classic' | 'pq';

interface VerifiedPoolExtras {
  /** True when this contact created the pin, i.e. the identity was accepted on trust. */
  firstContact: boolean;
  /** Short form of the pool key or address, for the UI to show on first contact. */
  fingerprint: string;
}
export type VerifiedPoolClassic = DepinPoolInfoClassic & VerifiedPoolExtras;
export type VerifiedPoolPQ = DepinPoolInfoPQ & VerifiedPoolExtras;
/** A verified pool of either mode; narrow with `pool.protocol` (6 or 7). */
export type VerifiedPool = VerifiedPoolClassic | VerifiedPoolPQ;

/** The node serves the root and its slash-delimited sections. */
export function servesDepinToken(root: string | undefined, token: string) {
  const prefix = root?.replace(/^&/, '').toUpperCase();
  const name = token.replace(/^&/, '').toUpperCase();
  return !!prefix && !name.endsWith('!') && (name === prefix || name.startsWith(prefix + '/'));
}

export function isPqPool(pool: VerifiedPool): pool is VerifiedPoolPQ {
  return pool.protocol === 7;
}
export function poolModeOf(pool: VerifiedPool): DepinPoolMode {
  return isPqPool(pool) ? 'pq' : 'classic';
}
/** The pool root token (`&ROOT`): what the pool serves, in either mode. */
export function poolRootOf(pool: VerifiedPool): string {
  return typeof pool.info.token === 'string' && pool.info.token ? pool.info.token : pool.context.pool_root;
}
/** What identifies the pool in its signed context: the key (classic) or the address (PQ). */
export function poolIdOf(context: DepinAnyContext): string {
  return 'pool_address' in context ? context.pool_address : context.pool_pubkey;
}
/** A verified reply's context replaces the pool's: the flows are generic over the mode. */
export function adoptContext(pool: VerifiedPool, context: DepinAnyContext): void {
  (pool as { context: DepinAnyContext }).context = context;
}
