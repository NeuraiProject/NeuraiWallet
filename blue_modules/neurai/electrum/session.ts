import { assertNoDuplicateJsonKeys, parseRpcJson } from '@neuraiproject/neurai-rpc';
import { openElectrumSocket, type ElectrumSocket } from './transport';

const TIMEOUT = 15000;
interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export class ElectrumRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

/** A session owns all in-flight calls. A disconnect never replays requests, including broadcasts. */
export class ElectrumSession {
  private socket?: ElectrumSocket;
  private sequence = 0;
  private pending = new Map<number, Pending>();
  private closed = false;
  private ready: Promise<void>;
  private verified = false;
  private rejectOpen?: (error: Error) => void;

  constructor(
    url: string,
    private readonly genesis: string,
    private readonly notify: (method: string, params: unknown[]) => void,
    private readonly onClose: () => void,
  ) {
    const connected = new Promise<void>((resolve, reject) => {
      this.rejectOpen = reject;
      this.socket = openElectrumSocket(url, {
        open: resolve,
        message: line => this.message(line),
        fail: error => this.close(error),
      });
    });
    const timer = setTimeout(() => this.close(new Error('Electrum connection timed out')), TIMEOUT);
    this.ready = connected
      .finally(() => clearTimeout(timer))
      .then(async () => {
        // Only public metadata may leave the device before network identification.
        const version = await this.send('server.version', ['NeuraiWallet', ['1.0', '1.4']]);
        if (!Array.isArray(version) || !/^1\.[0-4]$/.test(version[1])) throw new Error('Incompatible Electrum version');
        const features = await this.send('server.features', []);
        if (!features || typeof features !== 'object' || !('genesis_hash' in features) || features.genesis_hash !== this.genesis)
          throw new Error('Electrum server returned a different Neurai genesis hash');
        if ('hash_function' in features && features.hash_function !== 'sha256') throw new Error('Unsupported Electrum hash function');
        this.verified = true;
      })
      .catch(error => {
        this.close(error);
        throw error;
      });
    // The caller may fail validation before issuing its first request.
    this.ready.catch(() => {});
  }

  async call<T>(method: string, params: unknown[] = []): Promise<T> {
    await this.ready;
    return (await this.send(method, params)) as T;
  }

  private send(method: string, params: unknown[]): Promise<unknown> {
    const socket = this.socket;
    if (this.closed || !socket) return Promise.reject(new Error('Electrum session closed'));
    return new Promise((resolve, reject) => {
      const id = ++this.sequence;
      const timer = setTimeout(() => this.close(new Error('Electrum request timed out: ' + method)), TIMEOUT);
      this.pending.set(id, { resolve, reject, timer });
      try {
        socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
      } catch (error) {
        this.close(new Error(String(error)));
      }
    });
  }

  private message(line: string) {
    if (this.closed) return;
    try {
      assertNoDuplicateJsonKeys(line);
      const msg = parseRpcJson(line);
      if (msg.id == null && typeof msg.method === 'string' && Array.isArray(msg.params)) {
        if (this.verified) this.notify(msg.method, msg.params);
        return;
      }
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(msg.id);
      if (msg.error) pending.reject(new ElectrumRpcError(msg.error.code, String(msg.error.message ?? 'Electrum RPC failed')));
      else if ('result' in msg) pending.resolve(msg.result);
      else pending.reject(new Error('Missing Electrum result'));
    } catch {
      this.close(new Error('Malformed Electrum response'));
    }
  }

  close(error = new Error('Electrum session closed')) {
    if (this.closed) return;
    this.closed = true;
    this.rejectOpen?.(error);
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.onClose();
    this.socket?.close();
  }
}
