import { Buffer } from 'buffer';
import { sha256 } from '@noble/hashes/sha256';
import { verifyMessage } from '@neuraiproject/neurai-message';
import { bytesToHex } from '@neuraiproject/neurai-scripts';
import type { TWallet } from '../../../class/wallets/types';
import { signConnectMessage } from '../connect/signer';
import { ref, type Ref, type Coin } from './chain';
import { check, type Rule } from './policy';
import type { Action } from './proposals';

// A response proves control of one current owner. It is an ordinary signed
// message, never a transaction signature, and cannot be used to spend funds.
export type Availability = ({ point: Ref; signature: string } | null)[];

export function requestId(vault: string, action: Action, points: Ref[]) {
  const data = JSON.stringify(['Neurai MultiVault testnet request v1', vault, action, points.map(ref)]);
  return bytesToHex(sha256(Buffer.from(data)));
}

const message = (id: string, c: Coin) =>
  [
    'Neurai MultiVault testnet availability v1',
    'I am available to review this proposal. This message does not authorize spending.',
    id,
    c.asset,
    c.txid,
    String(c.vout),
  ].join('\n');

export function parseAvailability(rule: Rule, responses: Availability): Availability {
  check(Array.isArray(responses) && responses.length === rule.roles.length, 'Unexpected availability responses');
  return responses.map(response => {
    if (response === null) return null;
    check(
      typeof response?.signature === 'string' && /^[A-Za-z0-9+/]{80,5400}={0,2}$/.test(response.signature),
      'Invalid availability signature',
    );
    return { point: ref(response.point), signature: response.signature };
  });
}

// Discard replies for transferred or unavailable roles. A response for
// another payment, role or signing address must never count.
export function verifyAvailability(id: string, rule: Rule, participants: Coin[], responses: Availability) {
  return responses.map((response, i) => {
    const coin = participants.find(c => c.asset === rule.roles[i]);
    if (!response || !coin || coin.txid !== response.point.txid || coin.vout !== response.point.vout) return null;
    check(verifyMessage(message(id, coin), coin.address, response.signature), 'Invalid availability signature');
    return response;
  });
}

export async function respond(wallet: TWallet, id: string, coin: Coin) {
  check(wallet.weOwnAddress(coin.address), 'Not your role');
  const { signature } = await signConnectMessage(wallet, coin.address, message(id, coin));
  return { point: ref(coin), signature };
}
