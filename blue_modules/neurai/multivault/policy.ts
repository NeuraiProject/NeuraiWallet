import { Buffer } from 'buffer';
import { validators } from '@neuraiproject/neurai-assets';
import { TESTNET_GENESIS_HASH } from '@neuraiproject/neurai-rpc';
import { getNoAuthAddress } from '@neuraiproject/neurai-key';
import { decodeAddress, getBurnAmountSats } from '@neuraiproject/neurai-create-transaction';
import { buildAssetAuthPolicyScript, encodeNullDataScript, bytesToHex } from '@neuraiproject/neurai-scripts';
import { sha256 } from '@noble/hashes/sha256';

export function check(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(reason);
}

export function isOwner(name: string) {
  const validator = validators.AssetNameValidator as { validateOwnerToken(asset: string): boolean };
  if (typeof name !== 'string' || !/^&?[A-Z0-9._/]+!$/.test(name) || name.length > 121) return false;
  try {
    return validator.validateOwnerToken(name);
  } catch {
    // The SDK throws for names that don't meet the chain rules.
    return false;
  }
}

export function owner(name: string) {
  check(isOwner(name), 'Invalid owner token. Use NAME! or &GROUP/ROLE!');
  return name;
}

export function address(value: string, signer = false) {
  check(typeof value === 'string' && value.length <= 100 && value === value.trim(), 'Invalid address');
  const dest = decodeAddress(value);
  check(dest.network.endsWith('-test') && (dest.type === 'p2pkh' || value === value.toLowerCase()), 'Use a Neurai testnet address');
  if (signer)
    check(
      dest.type === 'p2pkh' || dest.type === 'ecdsa' || dest.type === 'pq',
      'Signers must use Neurai HD, ECDSA or PQ testnet addresses',
    );
  return value;
}

export interface Rule {
  roles: string[];
  required: number;
  script: string;
  address: string;
}
export interface Vault {
  code: string;
  id: string;
  root?: string;
  pay: Rule;
  admin?: Rule;
}

export const isGroupRoot = (root: string) => typeof root === 'string' && /^&?[A-Z0-9._]{3,24}$/.test(root);
export const roleRoot = (name: string) => /^(&?[A-Z0-9._]{3,24})\/R(0[1-9]|1[0-6])!$/.exec(name)?.[1];

export function groupRoles(root: string, n: number) {
  check(isGroupRoot(root), 'Invalid root name (3–24 characters)');
  owner(root + '!');
  check(Number.isInteger(n) && n >= 2 && n <= 16, 'Choose 2–16 participants');
  return Array.from({ length: n }, (_, i) => root + '/R' + String(i + 1).padStart(2, '0') + '!');
}

function rule(names: string[], required: number): Rule {
  const roles = names.map(owner).sort();
  check(new Set(roles).size === roles.length, 'Duplicate owner');
  const script = buildAssetAuthPolicyScript({ roles, M: required, G: required });
  return {
    roles,
    required,
    script: bytesToHex(script),
    address: getNoAuthAddress('xna-authscript-test', { witnessScript: script }).address,
  };
}

// NWV1 fixes both the descriptor format and P2AH policy v1. The admin bit
// mask refers to canonical R01…R16 order, never to the order in a contact list.
const HEADER = Buffer.concat([Buffer.from('NWV1'), Buffer.from(TESTNET_GENESIS_HASH, 'hex')]);
const PREFIX = 'multivault:';
export function createVault(input: { root?: string; roles: string[]; payments: number; admins?: string[]; required?: number }): Vault {
  const { root, roles, payments, admins = [], required = 0 } = input;
  check(roles.length >= 2 && roles.length <= 16 && payments >= 2, 'At least two distinct roles and two approvals are required');
  const pay = rule(roles, payments);
  let admin: Rule | undefined;
  let mask = 0;
  if (root !== undefined) {
    check(
      groupRoles(root, roles.length).every((r, i) => pay.roles[i] === r),
      'Invalid group roles',
    );
    admin = rule(admins, required);
    for (const name of admin.roles) {
      const index = pay.roles.indexOf(name);
      check(index >= 0, 'Unknown administrator');
      mask += 2 ** index;
    }
  } else check(!admins.length && !required, 'External owners have no common root');
  const bytes = Buffer.concat([
    HEADER,
    Buffer.from([roles.length, payments, required, mask % 256, Math.floor(mask / 256)]),
    Buffer.from(root ?? pay.roles.join(',')),
  ]);
  const id = bytesToHex(sha256(bytes));
  return { root, pay, admin, id, code: PREFIX + bytes.toString('base64') + '.' + id.slice(0, 16) };
}

function fromBytes(bytes: Buffer): Vault {
  check(bytes.length > HEADER.length + 5 && bytes.subarray(0, HEADER.length).equals(HEADER), 'Wrong MultiVault version or network');
  const [n, payments, required, low, high] = bytes.subarray(HEADER.length);
  const mask = low + high * 256;
  const body = bytes.subarray(HEADER.length + 5).toString('utf8');
  const roles = required ? groupRoles(body, n) : body.split(',');
  const vault = createVault({
    root: required ? body : undefined,
    roles,
    payments,
    required,
    admins: roles.filter((_, i) => Math.floor(mask / 2 ** i) % 2),
  });
  check(payload(vault.code).equals(bytes), 'Noncanonical descriptor');
  return vault;
}
const payload = (code: string) => Buffer.from(code.slice(PREFIX.length).split('.')[0], 'base64');
export function parseVault(code: string): Vault {
  check(typeof code === 'string' && code.length <= 4096 && code.startsWith(PREFIX), 'Expected a testnet MultiVault descriptor');
  const vault = fromBytes(payload(code));
  check(code === vault.code, 'Descriptor checksum mismatch');
  return vault;
}

export function announcement(v: Vault) {
  check(v.root, 'Only groups publish descriptors');
  return { valueSats: 0n, scriptPubKeyHex: bytesToHex(encodeNullDataScript(payload(v.code))) };
}

export function readAnnouncement(outputs: { scriptPubKeyHex: string; valueSats: bigint }[]) {
  const data = outputs.filter(o => o.scriptPubKeyHex.startsWith('6a'));
  check(data.length === 1 && data[0].valueSats === 0n, 'Missing or ambiguous group announcement');
  const vault = fromBytes(Buffer.from(data[0].scriptPubKeyHex.slice(4), 'hex'));
  check(announcement(vault).scriptPubKeyHex === data[0].scriptPubKeyHex, 'Invalid group announcement');
  return vault;
}

export const issueKind = (name: string) => (name.startsWith('&') ? 'ISSUE_DEPIN' : name.includes('/') ? 'ISSUE_SUB' : 'ISSUE_ROOT');
export const burn = (name: string) => getBurnAmountSats(issueKind(name));

export function emissionCost(vault: Vault, existing: boolean) {
  if (!vault.root) return 0n;
  return (existing ? 0n : burn(vault.root)) + BigInt(vault.pay.roles.length) * burn(vault.pay.roles[0]);
}
