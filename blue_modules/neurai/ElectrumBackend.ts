import { computeTxid } from '@neuraiproject/neurai-create-transaction';
import { MAINNET_GENESIS_HASH, TESTNET_GENESIS_HASH } from '@neuraiproject/neurai-rpc';
import { Buffer } from 'buffer';
import type { AddressChangedListener, BackendConfig, NeuraiBackend } from './NeuraiBackend';
import { parseMoneySats, parseRawSats, satsToXna } from './amounts';
import { ElectrumSession } from './electrum/session';
import { destination, ElectrumTransactions, inBatches, type Destination } from './electrum/transactions';
import { parseElectrumEndpoint } from './electrum/transport';
import { LOCAL_FEE_RATE_RPC, LOCAL_FEE_RATE_XNA_PER_KB } from './feePolicy';
import { isTestnetChain, type NeuraiChainType } from './networkConfig';

type Balance = { confirmed: number | string; unconfirmed: number | string };
type Tip = { height: number };

function checkedHeight(tip: Tip) {
  if (!Number.isSafeInteger(tip?.height) || tip.height < 0) throw new Error('Invalid Electrum tip');
  return tip.height;
}

/** Electrum protocol as implemented by electrs-neurai. Never forwards node RPCs or wallet-service credentials. */
export class ElectrumBackend implements NeuraiBackend {
  readonly kind = 'electrum' as const;
  readonly chain: NeuraiChainType;
  private readonly testnet: boolean;
  private readonly genesis: string;
  private readonly url: string;
  private session?: ElectrumSession;
  private transactions?: ElectrumTransactions;
  private closed = false;
  private watching = new Map<string, Destination>();
  private subscribed = new Set<string>();
  private syncing = new Set<string>();
  private syncListeners = new Set<() => void>();
  private statuses = new Map<string, string>();
  private listeners = new Set<AddressChangedListener>();
  private tipListeners = new Set<(height: number) => void>();

  constructor(config: Omit<BackendConfig, 'kind'>) {
    parseElectrumEndpoint(config.url);
    this.url = config.url;
    this.chain = config.chain;
    this.testnet = isTestnetChain(this.chain);
    this.genesis = config.expectedGenesisHash ?? (this.testnet ? TESTNET_GENESIS_HASH : MAINNET_GENESIS_HASH);
  }

  private connection(restoreSubscriptions = true) {
    if (this.closed) throw new Error('Electrum backend disconnected');
    if (!this.session) {
      this.session = new ElectrumSession(
        this.url,
        this.genesis,
        (method, params) => {
          if (method === 'blockchain.scripthash.subscribe' && typeof params[0] === 'string') this.status(params[0], params[1]);
          if (method === 'blockchain.headers.subscribe') {
            const height = checkedHeight(params[0] as Tip);
            this.tipListeners.forEach(listener => listener(height));
          }
        },
        () => {
          this.session = undefined;
          this.transactions = undefined;
          this.subscribed.clear();
          this.syncing.clear();
          this.syncListeners.forEach(listener => listener());
        },
      );
      this.transactions = new ElectrumTransactions(this.session);
      if (restoreSubscriptions && this.watching.size) this.subscribe(this.session).catch(() => {});
    }
    return this.session;
  }

  private ledger() {
    this.connection();
    return this.transactions!;
  }

  private destinations(addresses: string[]) {
    return [...new Set(addresses)].map(address => destination(address, this.testnet));
  }

  private status(hash: string, value: unknown) {
    const dest = this.watching.get(hash);
    if (!dest) return;
    if (value !== null && typeof value !== 'string') throw new Error('Invalid Electrum script status');
    const status = value ?? '';
    const previous = this.statuses.get(dest.address);
    this.statuses.set(dest.address, status);
    if (status !== (previous ?? '')) this.listeners.forEach(listener => listener({ address: dest.address, status }));
  }

  private async subscribe(session: ElectrumSession) {
    const targets = [...this.watching.keys()].filter(hash => !this.subscribed.has(hash) && !this.syncing.has(hash));
    if (!targets.length) return;
    targets.forEach(hash => this.syncing.add(hash));
    try {
      await inBatches(targets, async hash => {
        if (!this.watching.has(hash)) return;
        const status = await session.call('blockchain.scripthash.subscribe', [hash]);
        if (this.session !== session || !this.watching.has(hash)) return;
        this.status(hash, status);
        this.subscribed.add(hash);
      });
    } finally {
      if (this.session === session) {
        targets.forEach(hash => this.syncing.delete(hash));
        this.syncListeners.forEach(listener => listener());
      }
    }
  }

  getServiceStatus(): 'stale' | 'exact' {
    return this.session && this.watching.size === this.subscribed.size ? 'exact' : 'stale';
  }

  onSyncStatus(listener: () => void) {
    this.syncListeners.add(listener);
    return () => this.syncListeners.delete(listener);
  }

  async setSubscribedAddresses(addresses: string[]) {
    const next = new Map(this.destinations(addresses).map(dest => [dest.hash, dest]));
    if (!next.size && !this.session) {
      this.watching = next;
      this.statuses.clear();
      return;
    }
    const session = this.connection(false);
    for (const [hash, dest] of this.watching) {
      if (next.has(hash)) continue;
      this.statuses.delete(dest.address);
      if (this.subscribed.delete(hash) || this.syncing.has(hash)) session.call('blockchain.scripthash.unsubscribe', [hash]).catch(() => {});
    }
    this.watching = next;
    await this.subscribe(session);
  }

  getKnownStatuses() {
    // A balance query may finish before the last subscription batch. Keep
    // the entire address window so the next startup still watches it.
    return Object.fromEntries([...this.watching.values()].map(({ address }) => [address, this.statuses.get(address) ?? '']));
  }

  seedKnownStatuses(known: Record<string, string>) {
    this.statuses = new Map(Object.entries(known));
  }

  onAddressChanged(listener: AddressChangedListener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onChainTip(listener: (height: number) => void) {
    this.tipListeners.add(listener);
    return () => this.tipListeners.delete(listener);
  }

  async resumeConnection() {
    this.session?.close();
    await this.getTipHeight();
  }

  disconnect() {
    this.closed = true;
    this.session?.close();
    this.syncListeners.clear();
    this.listeners.clear();
    this.tipListeners.clear();
  }

  async ping() {
    try {
      await this.connection().call('server.ping');
      return true;
    } catch {
      return false;
    }
  }

  async getTipHeight() {
    return checkedHeight(await this.connection().call<Tip>('blockchain.headers.subscribe'));
  }

  async getBalance(addresses: string[]) {
    const values = await inBatches(this.destinations(addresses), async ({ hash }) => {
      const balance = await this.connection().call<Balance>('blockchain.scripthash.get_balance', [hash]);
      return parseMoneySats(balance.confirmed);
    });
    return parseMoneySats(values.reduce((sum, value) => sum + value, 0n));
  }

  async getAddressHistory(addresses: string[]) {
    if (!addresses.length) return [];
    const targets = this.destinations(addresses);
    return this.ledger().history(targets, false);
  }

  async getUtxos(addresses: string[], assetName?: string) {
    if (!addresses.length) return [];
    const targets = this.destinations(addresses);
    return this.ledger().utxos(targets, assetName);
  }

  async getMempool(addresses: string[]) {
    if (!addresses.length) return [];
    const targets = this.destinations(addresses);
    return this.ledger().mempool(targets);
  }

  async getBlockTimes(heights: number[]) {
    const times: Record<number, number> = {};
    await inBatches([...new Set(heights)], async height => {
      try {
        const header = await this.connection().call<string>('blockchain.block.header', [height]);
        // Both legacy and KAWPOW headers have the timestamp at byte 68.
        if (typeof header === 'string' && /^[a-f0-9]{160,}$/i.test(header)) times[height] = Buffer.from(header, 'hex').readUInt32LE(68);
      } catch {
        // Missing timestamps do not invalidate transaction history.
      }
    });
    return times;
  }

  async broadcast(rawTxHex: string) {
    const expected = computeTxid(rawTxHex);
    const txid = await this.connection().call<string>('blockchain.transaction.broadcast', [rawTxHex]);
    if (txid !== expected) throw new Error('Electrum returned an unexpected transaction id');
    return txid;
  }

  async estimateFee(targetBlocks: number) {
    return { targetBlocks, feeRateXnaPerKb: LOCAL_FEE_RATE_XNA_PER_KB };
  }

  /** electrs-neurai returns the current balance of each asset in base units. */
  async getAssetBalances(addresses: string[]) {
    const totals = new Map<string, bigint>([['XNA', 0n]]);
    await inBatches(this.destinations(addresses), async ({ hash }) => {
      const balances = await this.connection().call<Record<string, Balance>>('blockchain.scripthash.get_balance', [hash, true]);
      for (const [key, balance] of Object.entries(balances)) {
        const assetName = key === 'rvn' ? 'XNA' : key;
        const amount = parseRawSats(balance.confirmed);
        if (amount < 0n) throw new Error('Invalid Electrum confirmed amount');
        totals.set(assetName, (totals.get(assetName) ?? 0n) + amount);
      }
    });
    return Array.from(totals, ([assetName, balance]) => ({ assetName, balance }));
  }

  /** jswallet also needs lifetime receipts to recognize used addresses with no remaining funds. */
  private async balances(addresses: string[], assets: boolean) {
    const balances = assets ? await this.getAssetBalances(addresses) : [{ assetName: 'XNA', balance: await this.getBalance(addresses) }];
    const totals = new Map(balances.map(row => [row.assetName, { ...row, received: 0n }]));
    for (const delta of await this.getAddressHistory(addresses)) {
      if (delta.satoshis <= 0n) continue;
      const row = totals.get(delta.assetName) ?? { assetName: delta.assetName, balance: 0n, received: 0n };
      row.received += delta.satoshis;
      totals.set(row.assetName, row);
    }
    return assets ? [...totals.values()].map(item => ({ ...item, value: satsToXna(item.balance) })) : totals.get('XNA');
  }

  async rpc<T = unknown>(method: string, params: unknown[]): Promise<T> {
    const query = params[0] as { addresses: string[]; assetName?: string };
    switch (method) {
      case 'getaddressbalance':
        return (await this.balances(query.addresses, params[1] === true)) as T;
      case 'getaddressutxos':
        return (await this.getUtxos(query.addresses, query.assetName)) as T;
      case 'getaddressmempool':
        return (await this.getMempool(query.addresses)) as T;
      case 'getaddressdeltas':
        return (await this.getAddressHistory(query.addresses)) as T;
      case 'getblockcount':
        return (await this.getTipHeight()) as T;
      case 'getblockhash':
        if (params[0] !== 0) throw new Error('Electrum can only report the genesis hash');
        await this.getTipHeight();
        return this.genesis as T;
      case 'gettxout':
        return (await this.ledger().getTxOut(String(params[0]), Number(params[1]), this.testnet)) as T;
      case 'getrawtransaction':
        if (params[1]) return this.connection().call<T>('blockchain.transaction.get', [params[0], true]);
        return (await this.ledger().raw(String(params[0]))) as T;
      case 'sendrawtransaction':
        return (await this.broadcast(String(params[0]))) as T;
      case 'estimatesmartfee':
        return { feerate: LOCAL_FEE_RATE_RPC } as T;
      default:
        throw new Error('Electrum does not support ' + method);
    }
  }
}
