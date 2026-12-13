/**
 * Public surface of the Neurai network layer.
 *
 * Wallet Services is the default. Each network can select Electrum instead.
 */

import { AddressDelta, BackendConfig, FeeEstimate, MempoolEntry, NeuraiBackend, NeuraiUtxo } from './NeuraiBackend';
import { CHAIN_PARAMS, NeuraiChainType, NeuraiNetwork, WalletKind, chainFor } from './networkConfig';
import { ElectrumBackend } from './ElectrumBackend';
import { RpcBackend } from './RpcBackend';
import { WssBackend } from './WssBackend';
import { getElectrumUrlOverride, getWssUrlOverride } from './backendOverrides';
import { DepinServerSuspendedError, getDepinRpcConfig, getDepinSuspension, type DepinSuspension } from './depinRpcOverrides';

export * from './networkConfig';
export * from './NeuraiBackend';
export { WssBackend } from './WssBackend';
export { RpcBackend } from './RpcBackend';
export { ElectrumBackend };
export { ELECTRUM_SERVERS, parseElectrumEndpoint } from './electrum/transport';
export {
  getElectrumUrlOverride,
  setElectrumUrlOverride,
  loadOverrides,
  getWssUrlOverride,
  setWssUrlOverride,
  isOverridesLoaded,
} from './backendOverrides';
export {
  loadDepinRpcOverrides,
  getDepinRpcConfig,
  getDepinRpcOverride,
  getDepinWssOverride,
  getDepinSuspension,
  getIncompatibleDepinServer,
  DepinServerSuspendedError,
  type DepinSuspension,
  isAllowedDepinServerUrl,
  setDepinRpcConfig,
  setDepinWssOverride,
  isDepinRpcOverridesLoaded,
  DEFAULT_DEPIN_RPC_URL,
  type DepinRpcConfig,
} from './depinRpcOverrides';

export function createBackend(config: BackendConfig): NeuraiBackend {
  switch (config.kind) {
    case 'electrum':
      return new ElectrumBackend(config);
    case 'wss':
      return new WssBackend(config);
    case 'rpc':
      return new RpcBackend(config);
  }
}

export function createDefaultBackend(network: NeuraiNetwork, kind: WalletKind): NeuraiBackend {
  const chain: NeuraiChainType = chainFor(network, kind);
  const params = CHAIN_PARAMS[chain];
  const electrum = getElectrumUrlOverride(network);
  if (electrum) return createBackend({ kind: 'electrum', chain, url: electrum, expectedGenesisHash: params.expectedGenesisHash });
  return createBackend({
    kind: 'wss',
    chain,
    url: getWssUrlOverride(network) ?? params.defaultWssUrl,
    authToken: params.defaultWssAuthToken,
    // Testnet was reset: a service still on the old chain must be refused,
    // not read with addresses and assets that no longer exist there.
    expectedGenesisHash: params.expectedGenesisHash,
  });
}

/** A WSS backend on `url` for DePIN, with the network's chain checks. */
function createDepinWssBackend(network: NeuraiNetwork, url: string): NeuraiBackend {
  const chain: NeuraiChainType = chainFor(network, 'legacy');
  const params = CHAIN_PARAMS[chain];
  return createBackend({ kind: 'wss', chain, url, authToken: params.defaultWssAuthToken, expectedGenesisHash: params.expectedGenesisHash });
}

/**
 * Stands in for DePIN's backend while it must not talk to any server: every
 * call is refused, nothing is opened, so no other node receives the queries
 * (some carry addresses) meant for the server the user chose.
 */
class SuspendedDepinBackend implements NeuraiBackend {
  readonly kind = 'wss' as const;
  readonly chain: NeuraiChainType;
  readonly suspension: DepinSuspension;
  constructor(chain: NeuraiChainType, suspension: DepinSuspension) {
    this.chain = chain;
    this.suspension = suspension;
  }

  private refuse(): Promise<never> {
    return Promise.reject(new DepinServerSuspendedError(this.suspension));
  }

  rpc<T = unknown>(): Promise<T> {
    return this.refuse();
  }

  getTipHeight(): Promise<number> {
    return this.refuse();
  }

  getBalance(): Promise<bigint> {
    return this.refuse();
  }

  getAddressHistory(): Promise<AddressDelta[]> {
    return this.refuse();
  }

  getUtxos(): Promise<NeuraiUtxo[]> {
    return this.refuse();
  }

  getMempool(): Promise<MempoolEntry[]> {
    return this.refuse();
  }

  broadcast(): Promise<string> {
    return this.refuse();
  }

  estimateFee(): Promise<FeeEstimate> {
    return this.refuse();
  }

  getBlockTimes(): Promise<Record<number, number>> {
    return this.refuse();
  }

  async ping(): Promise<boolean> {
    return false;
  }
}

/**
 * DePIN's WSS service, with a reusable connection: the one set for DePIN alone
 * (getDepinWssOverride) or else the wallet's, checked against the same chain
 * as the wallet's. While `getDepinSuspension` gives a reason, a backend that
 * refuses every call.
 */
const depinBackends = new Map<NeuraiNetwork, { url: string; backend: NeuraiBackend }>();
export function getDepinRpcBackend(network: NeuraiNetwork): NeuraiBackend {
  const suspension = getDepinSuspension(network);
  const cached = depinBackends.get(network);
  if (suspension) {
    cached?.backend.disconnect?.();
    depinBackends.delete(network);
    return new SuspendedDepinBackend(chainFor(network, 'legacy'), suspension);
  }
  const url = getDepinRpcConfig(network).url;
  if (cached?.url === url) return cached.backend;
  cached?.backend.disconnect?.();
  const backend = createDepinWssBackend(network, url);
  depinBackends.set(network, { url, backend });
  return backend;
}
