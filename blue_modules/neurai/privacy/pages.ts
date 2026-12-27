import { PROFILE, TESTNET, type SeldonUpdates, type Tip } from '@neuraiproject/neurai-privacy';

// One bounded prefix of public data, independent of wallet and account. Never
// store an RPC envelope, a wallet result, a seed, or a read key here.
const storageKey = 'seldon_public_v1_' + TESTNET + '_' + PROFILE;
const maxBytes = 1_000_000;
export type PageStorage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

function publicFields(page: SeldonUpdates): SeldonUpdates {
  const { format, genesis, profile, activation_height, startheight, endheight, previousblockhash, blockhash, leaves, spent } = page;
  const blocks = page.blocks.map(({ height, hash, previousblockhash: prev, tx }) => ({
    height,
    hash,
    previousblockhash: prev,
    tx: tx.map(({ txid, hex }) => ({ txid, hex })),
  }));
  return {
    format,
    genesis,
    profile,
    activation_height,
    startheight,
    endheight,
    previousblockhash,
    blockhash,
    leaves,
    spent,
    blocks,
  };
}

/** The worker independently verifies cached transactions and counters just
 * like live pages. Only save the prefix after it has replayed successfully. */
export class SeldonPages {
  private pages = new Map<number, SeldonUpdates>();
  private bytes = 2;
  private dirty = false;
  private last?: SeldonUpdates;

  private readonly storage?: PageStorage;

  constructor(storage?: PageStorage) {
    this.storage = storage;
  }

  async begin(tip: Tip, hashAt: (height: number) => Promise<string>) {
    this.reset();
    if (!this.storage) return;
    const raw = await this.storage.getItem(storageKey).catch(() => null);
    if (!raw) return;
    try {
      if (raw.length > maxBytes) throw new Error('Oversized cache');
      const pages: SeldonUpdates[] = JSON.parse(raw);
      if (!Array.isArray(pages) || !pages.length) throw new Error('No pages');
      for (const page of pages) this.append(publicFields(page));
      this.dirty = false;
    } catch {
      return this.clear();
    }
    const last = this.last;
    if (
      !last ||
      last.endheight > tip.height ||
      last.blockhash !== (last.endheight === tip.height ? tip.blockhash : await hashAt(last.endheight))
    ) {
      await this.clear();
    }
  }

  private append(page: SeldonUpdates) {
    if (
      page.format !== 'seldon-updates-v1' ||
      page.genesis !== TESTNET ||
      page.profile !== PROFILE ||
      page.activation_height !== 10 ||
      page.startheight !== (this.last ? this.last.endheight + 1 : 10) ||
      !Number.isSafeInteger(page.endheight) ||
      page.endheight < page.startheight ||
      page.endheight - page.startheight >= 4096 ||
      (this.last && this.last.blockhash !== page.previousblockhash)
    )
      throw new Error('Invalid public Seldon prefix');
    const size = JSON.stringify(page).length + 1;
    if (size + this.bytes > maxBytes) return;
    this.bytes += size;
    // Merge consecutive short tails so each new tip does not add a page.
    if (this.last && page.endheight - this.last.startheight < 4096) {
      this.last.blocks.push(...page.blocks);
      this.last.endheight = page.endheight;
      this.last.blockhash = page.blockhash;
      this.last.leaves = page.leaves;
      this.last.spent = page.spent;
    } else {
      this.pages.set(page.startheight, page);
      this.last = page;
    }
    this.dirty = true;
  }

  async read(start: number, end: number, load: () => Promise<SeldonUpdates>) {
    const cached = this.pages.get(start);
    if (cached && cached.endheight <= end) return cached;
    const page = await load();
    if (this.storage && start === (this.last ? this.last.endheight + 1 : 10) && page.startheight === start && page.endheight <= end)
      this.append(publicFields(page));
    return page;
  }

  async save() {
    if (this.dirty && this.storage) {
      await this.storage.setItem(storageKey, JSON.stringify([...this.pages.values()])).catch(() => {});
      this.dirty = false;
    }
  }

  private reset() {
    this.last = undefined;
    this.pages.clear();
    this.bytes = 2;
    this.dirty = false;
  }

  async clear() {
    this.reset();
    await this.storage?.removeItem(storageKey).catch(() => {});
  }
}
