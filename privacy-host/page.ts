/** The WebView owns exactly one Seldon worker. Its CSP forbids network requests. */
import type { AppMessage, HostMessage } from '../blue_modules/neurai/privacy/protocol';

declare const __PRIVACY_WORKER_SOURCE__: string;
declare const __SELDON_WASM__: string;

const host = window as unknown as {
  ReactNativeWebView: { postMessage(text: string): void };
  __neuraiPrivacyHost: { receive(text: string): void };
};
const url = URL.createObjectURL(new Blob([__PRIVACY_WORKER_SOURCE__], { type: 'text/javascript' }));
const worker = new Worker(url);
const post = (message: HostMessage) => host.ReactNativeWebView.postMessage(JSON.stringify(message));
worker.onmessage = event => post(event.data);
worker.onerror = worker.onmessageerror = () => post({ stopped: true });
host.__neuraiPrivacyHost = {
  receive(text: string) {
    const message = JSON.parse(text) as AppMessage;
    if ('method' in message && message.method === 'open') {
      const [bytes, accounts] = message.args as [number[], number];
      const seed = new Uint8Array(bytes);
      bytes.fill(0);
      const wasm = Uint8Array.from(atob(__SELDON_WASM__), c => c.charCodeAt(0));
      message.args = [{ seed, wasm, accounts }];
      worker.postMessage(message, [seed.buffer, wasm.buffer]);
    } else {
      worker.postMessage(message);
    }
  },
};
post({ ready: true });
