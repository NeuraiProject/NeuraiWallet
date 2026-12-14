import { remaining, type Formation } from './transactions';
import type { Proposal } from './proposals';
import { parseVault, check, roleRoot, type Vault } from './policy';
import { type VaultChain, type Coin } from './chain';
import { sumSats } from '../amounts';

export interface VaultRecord {
  label: string;
  code: string;
  formation?: Formation;
  proposals: Proposal[];
  watchVotes?: boolean;
  chatToken?: string;
  dismissedChat?: string[];
  lastTx?: string;
}
export interface Snapshot {
  roles: Coin[];
  unavailable: string[];
  funds: bigint;
  reserve?: bigint;
  assets: Record<string, bigint>;
  rootMatches: boolean;
}
export async function snapshot(chain: VaultChain, v: Vault): Promise<Snapshot> {
  const { roles, unavailable } = await chain.lookupRoles(v);
  const funds = sumSats((await chain.indexed([v.pay.address])).map(c => c.amount));
  const assets: Record<string, bigint> = Object.create(null);
  for (const coin of await chain.indexed([v.pay.address], '*')) {
    if (coin.asset !== 'XNA') assets[coin.asset] = (assets[coin.asset] ?? 0n) + coin.amount;
  }
  const reserve =
    v.admin && v.admin.address !== v.pay.address ? sumSats((await chain.indexed([v.admin.address])).map(c => c.amount)) : undefined;
  let rootMatches = true;
  if (v.root) {
    try {
      rootMatches = (await chain.discover(v.root)).code === v.code;
    } catch {
      rootMatches = false;
    }
  }
  return { roles, unavailable, funds, assets, reserve, rootMatches };
}

export async function discoverGroups(chain: VaultChain, addresses: string[], role?: string) {
  const results: Vault[] = [];
  // A tapped role comes from the wallet cache. Recheck that exact token
  // against the confirmed outputs of this wallet and the published policy.
  const names = new Set((await chain.indexed(addresses, '*')).map(c => c.asset).filter(name => role === undefined || name === role));
  const roots = new Set(Array.from(names, roleRoot).filter((root): root is string => !!root));
  for (const root of roots) {
    try {
      const v = await chain.discover(root);
      if (v.pay.roles.some(r => names.has(r))) results.push(v);
    } catch (error) {
      if (role) throw error;
      // A matching prefix alone is not proof of a group. Allow lookup
      // by root for the exact diagnostic of a missing announcement.
    }
  }
  return results;
}
export function parseRecord(record: VaultRecord): Vault {
  const v = parseVault(record.code);
  check(typeof record.label === 'string' && Array.isArray(record.proposals), 'Invalid vault record');
  // Formation renders the remaining steps as soon as its card is opened.
  if (record.formation) remaining(v, record.formation);
  return v;
}

// One unreadable descriptor must not block access to the rest of the wallet.
export function savedVaults(records: VaultRecord[]) {
  return records.flatMap(record => {
    try {
      return [{ record, vault: parseRecord(record) }];
    } catch {
      return [];
    }
  });
}

// The drawer displays payment balances only. A separate admin reserve belongs
// in the detailed snapshot, and two policies may share a payment address.
export async function paymentBalances(chain: VaultChain, addresses: string[]) {
  const balances = new Map(addresses.map(address => [address, 0n]));
  for (const coin of await chain.indexed([...balances.keys()])) {
    balances.set(coin.address, balances.get(coin.address)! + coin.amount);
  }
  return balances;
}
