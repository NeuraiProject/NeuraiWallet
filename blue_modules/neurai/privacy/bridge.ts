import { PROFILE, type LocalWallet, type Rpc } from '@neuraiproject/neurai-privacy';
import type { AppMessage, HostMessage, Operation } from './protocol';

const hash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

/** Only the public queries needed by LocalWallet.sync can leave the worker. */
export function publicQuery(method: string, params: unknown[]): boolean {
  if (!Array.isArray(params)) return false;
  const [first, second] = params;
  switch (method) {
    case 'getblockchaininfo':
    case 'getbestblockhash':
      return params.length === 0;
    case 'getseldonstate':
      return params.length === 1 && first === PROFILE;
    case 'getseldonupdates':
      return (
        params.length === 2 &&
        Number.isSafeInteger(first) &&
        Number.isSafeInteger(second) &&
        Number(first) >= 10 &&
        Number(second) >= Number(first) &&
        Number(second) - Number(first) < 4096 &&
        Number(second) <= 0x7fffffff
      );
    case 'getblockhash':
      return params.length === 1 && Number.isSafeInteger(first) && Number(first) >= 0;
    case 'getblock':
      return params.length === 2 && hash(first) && second === 2;
    case 'getrawtransaction':
      return params.length === 2 && hash(first) && second === false;
    default:
      return false;
  }
}

/** One transport per WebView. A crash or reload invalidates the entire session. */
export class PrivacyHostBridge {
  private ready = false;
  private disposed = false;
  private queued: string[] = [];
  private rpc?: Rpc;
  private nextId = 0;
  private readonly pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();

  private readonly transport: { send(text: string): void };

  constructor(transport: { send(text: string): void }) {
    this.transport = transport;
  }

  open(seed: Uint8Array, accounts: number, rpc: Rpc) {
    this.rpc = rpc;
    return this.invoke('open', [Array.from(seed), accounts]);
  }

  call<K extends keyof LocalWallet>(method: K, ...args: K extends 'sync' ? [] : Parameters<LocalWallet[K]>) {
    return this.invoke(method, args) as Promise<Awaited<ReturnType<LocalWallet[K]>>>;
  }

  private invoke(method: Operation, args: unknown[]) {
    return new Promise<unknown>((resolve, reject) => {
      if (this.disposed) throw new Error('Seldon session closed');
      const id = ++this.nextId;
      this.pending.set(id, { resolve, reject });
      this.post({ id, method, args });
    });
  }

  private post(message: AppMessage) {
    if (this.disposed) return;
    const text = JSON.stringify(message);
    if (this.ready) this.transport.send(text);
    else this.queued.push(text);
  }

  receive(text: string) {
    if (this.disposed) return;
    let message: HostMessage;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (!message || typeof message !== 'object') return;
    if ('ready' in message) {
      if (this.ready) return this.crashed();
      this.ready = true;
      for (const queued of this.queued.splice(0)) this.transport.send(queued);
    } else if ('stopped' in message) {
      this.crashed();
    } else if ('request' in message) {
      this.serve(message);
    } else {
      const task = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) task?.reject(new Error('Seldon worker operation failed'));
      else task?.resolve(message.result);
    }
  }

  private async serve({ request, method, params }: Extract<HostMessage, { request: number }>) {
    try {
      if (!this.rpc || !publicQuery(method, params)) throw new Error('Unsupported chain query');
      this.post({ request, result: await this.rpc(method, params) });
    } catch {
      this.post({ request, error: true });
    }
  }

  crashed(reason = 'Seldon worker stopped') {
    this.disposed = true;
    this.rpc = undefined;
    this.queued = [];
    for (const call of this.pending.values()) call.reject(new Error(reason));
    this.pending.clear();
  }

  dispose() {
    if (this.ready) this.post({ id: ++this.nextId, method: 'close', args: [] });
    this.crashed('Seldon session closed');
  }
}
