/**
 * Backend abstraction for Neurai network access.
 *
 *   - ElectrumBackend talks to Neurai Electrum servers over TLS or WSS.
 *   - WssBackend (default) talks to neurai-wallet-services over WebSocket.
 *   - RpcBackend (explicit configuration) talks to a Neurai full node via JSON-RPC,
 *     wrapped by `@neuraiproject/neurai-jswallet` and `@neuraiproject/neurai-rpc`.
 */

import type { NeuraiChainType } from './networkConfig';

export type BackendKind = 'wss' | 'rpc' | 'electrum';

export interface BackendConfig {
  kind: BackendKind;
  chain: NeuraiChainType;
  /** URL of the selected service, including its transport scheme. */
  url: string;
  /** Optional credentials for self-hosted RPC. Public endpoints accept anonymous. */
  username?: string;
  password?: string;
  /** Optional neurai-wallet-services auth token. Sent as `auth.<token>` subprotocol. */
  authToken?: string;
  /** Obsolete companion setting; ignored by WssBackend (WSS only). */
  rpcUrl?: string;
  /** Explicit chain identity for isolated regtest and pinned deployments. */
  expectedNetwork?: 'mainnet' | 'testnet' | 'regtest';
  expectedGenesisHash?: string;
}

// Electrum sends a status hash. Wallet Services can include the balance and transaction changes.
export type AddressChangedEvent = {
  address: string;
  status?: string;
  reason?: 'block' | 'mempool' | 'resync' | 'manual';
  height?: number;
  balance?: { confirmed?: bigint | string | number; unconfirmed?: bigint | string | number };
  delta?: {
    added_txids?: string[];
    confirmed_txids?: string[];
    removed_txids?: string[];
    touched_assets?: string[];
  };
};

export type AddressChangedListener = (event: AddressChangedEvent) => void;

/** Address-level activity item. Mirrors `IAddressDelta` from neurai-jswallet. */
export interface AddressDelta {
  address: string;
  assetName: string;
  blockindex: number;
  height: number;
  index: number;
  satoshis: bigint;
  txid: string;
  prevtxid?: string;
  /** Unix timestamp (seconds) of the block this delta was confirmed in.
   * Optional because the RPC backend doesn't include it per-delta; callers
   * fall back to `getBlockTimes()` when absent. */
  time?: number;
}

/** UTXO in canonical Neurai shape. Mirrors `IUTXO`. */
export interface NeuraiUtxo {
  address: string;
  assetName: string;
  height?: number;
  outputIndex: number;
  script: string;
  satoshis: bigint;
  txid: string;
  value?: string;
}

export interface MempoolEntry {
  address: string;
  assetName: string;
  txid: string;
  index: number;
  satoshis: bigint;
  timestamp: number;
  prevtxid: string;
  prevout: number;
}

/** Fee estimate in XNA per kilobyte for a target confirmation depth (blocks). */
export interface FeeEstimate {
  /** Target confirmation depth in blocks. */
  targetBlocks: number;
  /** Fee rate in XNA / kB as returned by `estimatesmartfee`. */
  feeRateXnaPerKb: number;
}

/**
 * Thin transport layer. Wallet-level concerns (key derivation, signing, address
 * scanning) stay in `class/wallets/neurai-*-wallet.ts`. The backend only owns
 * the network round-trip.
 */
export interface NeuraiBackend {
  readonly kind: BackendKind;
  readonly chain: NeuraiChainType;

  /** Release a retired backend. Foreground reconnects use resumeConnection instead. */
  disconnect?(): void;
  resumeConnection?(): Promise<void>;
  setSubscribedAddresses?(addresses: string[]): Promise<void>;
  getKnownStatuses?(): Record<string, string>;
  seedKnownStatuses?(known: Record<string, string>): void;
  onAddressChanged?(listener: AddressChangedListener): () => void;
  onChainTip?(listener: (height: number) => void): () => void;
  getServiceStatus?(): 'stale' | 'legacy' | 'exact';
  onSyncStatus?(listener: () => void): () => void;

  /** Wallet RPC methods supported by this service. */
  rpc<T = unknown>(method: string, params: unknown[]): Promise<T>;

  /** Latest block height. */
  getTipHeight(): Promise<number>;

  /** Aggregate balance in satoshis across the given addresses. */
  getBalance(addresses: string[]): Promise<bigint>;

  /** Optional fast path when the server omits the lifetime received total. */
  getAssetBalances?(addresses: string[]): Promise<{ assetName: string; balance: bigint }[]>;

  /** Address deltas — basis for the transaction history list. */
  getAddressHistory(addresses: string[]): Promise<AddressDelta[]>;

  /** Spendable UTXOs. */
  getUtxos(addresses: string[]): Promise<NeuraiUtxo[]>;

  /** Mempool entries that touch the given addresses. */
  getMempool(addresses: string[]): Promise<MempoolEntry[]>;

  /** Submit a signed transaction (hex). Returns the txid. */
  broadcast(rawTxHex: string): Promise<string>;

  /** Smart fee estimate for `targetBlocks` confirmation depth. */
  estimateFee(targetBlocks: number): Promise<FeeEstimate>;

  /**
   * Unix timestamps (seconds since epoch) for the given block heights.
   * Returns a mapping `{ height -> blocktime }`. Heights that fail to
   * resolve are simply omitted; callers should guard with `?? Date.now()/1e3`.
   */
  getBlockTimes(heights: number[]): Promise<Record<number, number>>;

  /** Verify the backend is reachable. Used by the Settings screen. */
  ping(): Promise<boolean>;
}
