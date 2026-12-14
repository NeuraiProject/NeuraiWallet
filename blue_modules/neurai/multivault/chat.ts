import { Buffer } from 'buffer';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@neuraiproject/neurai-scripts';
import { type Vault, check } from './policy';
import { encodeProposal, MAX_PROPOSAL_CHARS, parseProposal, type Proposal } from './proposals';

// The normal DePIN group transport authenticates/decrypts each message. Its
// sender is a chat identity, never a proof that a role approved a proposal.
const frame = /^MV-D1:([a-f0-9]{64}):([1-9][0-9]{0,2}):([1-9][0-9]{0,2}):([ -~]+)$/;
const digest = (s: string) => bytesToHex(sha256(Buffer.from(s)));
const MAX_PARTS = 256;
const MAX_MESSAGE = 10240;
export function chatParts(v: Vault, p: Proposal, limit: number) {
  const text = encodeProposal(parseProposal(v, encodeProposal(p)));
  const size = Math.min(limit, MAX_MESSAGE) - 80;
  check(Number.isSafeInteger(size) && size > 0 && /^[ -~]+$/.test(text), 'Invalid DePIN message limit');
  const count = Math.ceil(text.length / size);
  check(count <= MAX_PARTS, 'Proposal too large for this DePIN group');
  const id = digest(text);
  return Array.from({ length: count }, (_, i) => `MV-D1:${id}:${i + 1}:${count}:${text.slice(i * size, (i + 1) * size)}`);
}

/** Only resume this exact delivery. A new signature or a changed frame
 * size starts a new batch. Checkpoint only after a verified pool receipt. */
export type ChatProgress = { first: string; next: number };
export async function sendChatParts(
  parts: string[],
  progress: ChatProgress,
  send: (message: string) => Promise<unknown>,
  update: (part: number) => void,
) {
  if (progress.first !== parts[0]) {
    progress.first = parts[0];
    progress.next = 0;
  }
  while (progress.next < parts.length) {
    update(progress.next + 1);
    await send(parts[progress.next]);
    progress.next++;
  }
  progress.next = 0;
}

interface Message {
  sender: string;
  message: string;
  messageType?: string;
}
export function chatInbox(v: Vault, messages: Message[]) {
  const batches = new Map<string, { n: number; size: number; parts: Map<number, string> }>();
  const complete = new Map<string, { id: string; sender: string; p: Proposal }>();
  for (const { message, sender, messageType } of messages.slice(-2048)) {
    if (messageType === 'private' || !sender || message.length > MAX_MESSAGE) continue;
    const match = frame.exec(message);
    if (!match) continue;
    const [, id, index, total, chunk] = match;
    const n = Number(total),
      i = Number(index);
    if (i > n || n > MAX_PARTS || complete.has(id)) continue;
    const key = sender + ':' + id + ':' + total;
    const batch = batches.get(key) ?? { n, size: 0, parts: new Map<number, string>() };
    if (batch.parts.has(i)) continue;
    batch.size += chunk.length;
    if (batch.size > MAX_PROPOSAL_CHARS) continue;
    batch.parts.set(i, chunk);
    batches.set(key, batch);
    if (batch.parts.size !== n) continue;
    const text = Array.from({ length: n }, (_, j) => batch.parts.get(j + 1)).join('');
    if (digest(text) !== id) continue;
    try {
      const p = parseProposal(v, text);
      complete.set(id, { id, sender, p });
    } catch {
      /* Different vault or malformed message. */
    }
  }
  return [...complete.values()].reverse();
}
