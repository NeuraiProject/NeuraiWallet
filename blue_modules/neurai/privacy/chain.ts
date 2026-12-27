import { computeTxid } from '@neuraiproject/neurai-create-transaction';
import { createSeldonClient, type Rpc, type Tip, type State, type SeldonUpdates } from '@neuraiproject/neurai-privacy';
import { SeldonPages, type PageStorage } from './pages';
import type { PoolRpc, Payment } from './wallet';

type Block = {
  hash: string;
  height: number;
  previousblockhash: string;
  nextblockhash?: string;
  tx: { txid: string; hex: string }[];
};

type PublicCache = { blocks: Map<number, Block>; last?: Block; bytes: number };
const caches = new WeakMap<object, PublicCache>();

function missingTransaction(err: unknown) {
  const e = err as { code?: number; details?: { node_code?: number }; error?: { code?: number } };
  return (e?.details?.node_code ?? e?.error?.code ?? e?.code) === -5;
}

/** The SDK replays the whole branch on each sync. Keep only the public block
 * fields it consumes, keyed by height and hash. Recheck the cached anchor
 * against the active branch on every replay, including after a moving tip. */
export class SeldonChain {
  private readonly pages: SeldonPages;
  private compact = false;
  private rpcFailed = false;
  private readonly cache: PublicCache;
  private anchor = '';
  moved = false;
  private height = 0;
  private target = 0;
  private active = true;
  private readonly call: PoolRpc;

  constructor(
    backend: PoolRpc,
    private readonly progress: (height: number, target: number) => void,
    backendIdentity: object = backend,
    storage?: PageStorage,
  ) {
    this.pages = new SeldonPages(storage);
    this.cache = caches.get(backendIdentity) ?? { blocks: new Map(), bytes: 0 };
    caches.set(backendIdentity, this.cache);
    this.call = async <T>(method: string, params: unknown[]) => {
      if (!this.active) throw new Error('Closed session');
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([
          backend<T>(method, params),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error('Seldon RPC timeout')), 45000);
          }),
        ]);
        if (!this.active) throw new Error('Closed session');
        return result;
      } catch (error) {
        this.rpcFailed = true;
        throw error;
      } finally {
        clearTimeout(timer);
      }
    };
  }

  close() {
    this.active = false;
  }

  get closed() {
    return !this.active;
  }

  private reset() {
    this.cache.last = undefined;
    this.cache.bytes = 0;
    this.cache.blocks.clear();
  }

  readonly read: Rpc = async (method, params) => {
    if (!this.active) throw new Error('Closed session');
    if (method === 'getblockchaininfo') {
      // Each SDK sync starts here, including a retry after a moving tip.
      this.moved = false;
      this.rpcFailed = false;
    }
    if (method === 'getbestblockhash') {
      const current = await this.call<string>(method, params);
      this.moved = current !== this.anchor;
      if (this.compact) await this.pages.save();
      if (!this.moved) this.progress(this.target, this.target);
      return current;
    }
    if (method === 'getseldonstate') {
      const state = await this.call<State>(method, params);
      this.target = state.height;
      this.anchor = state.blockhash;
      this.compact = state.updates_max_blocks !== undefined && state.leaves !== 0;
      if (this.compact) {
        await this.pages.begin(state, height => this.call<string>('getblockhash', [height]));
        return state;
      }
      if (
        this.cache.last &&
        (this.cache.last.height > state.height || this.cache.last.hash !== (await this.call('getblockhash', [this.cache.last.height])))
      )
        this.reset();
      return state;
    }
    if (method === 'getseldonupdates') {
      const [start, end] = params.map(Number);
      if (!this.compact || end > this.target) throw new Error('Unexpected Seldon range');
      const page = await this.pages.read(start, end, () => this.call<SeldonUpdates>(method, params));
      if (!this.active) throw new Error('Closed session');
      this.progress(page.endheight, this.target);
      return page;
    }
    if (method === 'getblockhash' && !this.compact) {
      this.height = Number(params[0]);
      const cached = this.cache.blocks.get(this.height);
      if (cached) return cached.hash;
    }
    if (method !== 'getblock') return this.call(method, params);
    // The SDK may follow nextblockhash directly on older nodes.
    const height = this.height++;
    if (height === this.target || height % 20 === 0) this.progress(height, this.target);
    const cached = this.cache.blocks.get(height);
    if (cached && params[0] === cached.hash) return cached;
    const block = await this.call<Block>(method, params);
    if (block.hash !== params[0] || block.height !== height) throw new Error('Unexpected Seldon block');
    if (this.cache.last?.height === height - 1 && this.cache.last.hash !== block.previousblockhash) {
      // The node switched branches between requests. Do not anchor a mixed
      // prefix to a block that might still be on the new active chain.
      this.reset();
      this.moved = true;
      throw new Error('Seldon branch changed during replay');
    }
    // Match the worker's fast path for non-carriers. Never silently skip a
    // transaction when a service omitted its hex at verbosity 2.
    const tx = block.tx
      .filter(t => {
        if (typeof t.hex !== 'string' || !t.hex) throw new Error('Missing transaction hex');
        return t.hex.includes('534c4431');
      })
      .map(t => ({ txid: t.txid, hex: t.hex }));
    const compact = { hash: block.hash, height, previousblockhash: block.previousblockhash, tx };
    const size = tx.reduce((n, t) => n + t.hex.length, 224);
    if (this.cache.bytes + size <= 16000000 && (!this.cache.last || this.cache.last.height + 1 === height)) {
      this.cache.blocks.set(height, compact);
      this.cache.last = compact;
      this.cache.bytes += size;
    }
    // Only relay a live successor. The cached prefix ends at its verified
    // anchor, whose former successor may have been reorganized away.
    return { ...compact, nextblockhash: block.nextblockhash };
  };

  async discardPages() {
    // A disconnected RPC is not evidence that the disk prefix is invalid.
    // New pages stay in memory until the worker has checked their counters.
    if (this.compact && !this.rpcFailed) await this.pages.clear();
  }

  get rpc() {
    return this.call;
  }

  async checkNetwork() {
    const { activation } = await createSeldonClient(this.call).status();
    if (activation.activation_height !== 10 || !activation.active_for_next_block) throw new Error('Seldon inactive');
  }

  async checkBranch(tip: Tip) {
    if ((await this.call('getblockhash', [tip.height])) !== tip.blockhash) throw new Error('Seldon branch changed');
  }

  /** Without a synchronized tip this is only a wake-up signal. Before
   * advancing a payment, verify its inclusion against the worker's branch. */
  async paymentStatus(txid: string, tip?: Tip): Promise<'missing' | 'waiting' | 'mined'> {
    let info: { hex: string; confirmations?: number; blockhash?: string };
    try {
      info = await this.call('getrawtransaction', [txid, true]);
    } catch (error) {
      if (missingTransaction(error)) return 'missing';
      throw error;
    }
    if (computeTxid(info.hex) !== txid) throw new Error('Unexpected transaction');
    const confirmations = info.confirmations ?? 0;
    if (!Number.isSafeInteger(confirmations) || confirmations < 1) return 'waiting';
    if (!tip) return 'mined';
    const height = tip.height - confirmations + 1;
    if (
      height < 0 ||
      info.blockhash !== (await this.call('getblockhash', [height])) ||
      tip.blockhash !== (await this.call('getbestblockhash', []))
    )
      return 'waiting';
    return 'mined';
  }

  async requireAbsent(txid: string) {
    await this.checkNetwork();
    try {
      await this.call('getrawtransaction', [txid, true]);
    } catch (err) {
      if (missingTransaction(err)) return;
      throw err;
    }
    throw new Error('Payment already known');
  }

  async admit(payment: Payment) {
    if (computeTxid(payment.raw) !== payment.txid) throw new Error('Unexpected Seldon transaction');
    await this.checkNetwork();
    const [result] = await this.call<{ allowed: boolean | number; txid: string }[]>('testmempoolaccept', [[payment.raw]]);
    if (result?.txid !== payment.txid || (result.allowed !== true && result.allowed !== 1)) throw new Error('Transaction rejected');
  }

  async broadcast(payment: Payment) {
    if (computeTxid(payment.raw) !== payment.txid || (await this.call('sendrawtransaction', [payment.raw])) !== payment.txid)
      throw new Error('Unexpected broadcast response');
  }
}
