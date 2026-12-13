import { Buffer } from 'buffer';
import type { NeuraiNetwork } from '../networkConfig';

// Mainnet WSS endpoints announced by server.features on the TLS servers in
// NeuraiProject/electrum-neurai. Testnet has only a published TLS endpoint.
export const ELECTRUM_SERVERS: Record<NeuraiNetwork, string[]> = {
  mainnet: ['wss://electrumx1.neurai.top:50004', 'wss://electrumx2.neurai.top:40004', 'wss://electrumx3.neurai.top:30004'],
  testnet: ['ssl://electrumx-testnet1.neurai.top:60002'],
};

export function parseElectrumEndpoint(url: string) {
  const match = /^(?:ssl|tls):\/\/([a-z0-9.-]+|\[[a-f0-9:]+\]):(\d{1,5})\/?$/i.exec(url);
  if (match && +match[2] > 0 && +match[2] <= 65535) {
    return { type: 'tls' as const, host: match[1].replace(/^\[|\]$/g, ''), port: +match[2] };
  }
  // The React Native URL implementation only parses hostnames for HTTP(S).
  const wss = /^wss:\/\/([a-z0-9.-]+|\[[a-f0-9:]+\])(?::(\d{1,5}))?(?:[/?][^#\s]*)?$/i.exec(url);
  if (wss && (!wss[2] || (+wss[2] > 0 && +wss[2] <= 65535))) return { type: 'wss' as const, url };
  throw new Error('Expected ssl://host:port or wss://host/path');
}

interface Handlers {
  open(): void;
  message(text: string): void;
  fail(error: Error): void;
}

export interface ElectrumSocket {
  send(text: string): void;
  close(): void;
}

// Bound memory even if a peer never sends the terminating newline.
const MAX_FRAME = 8 * 1024 * 1024;

export function openElectrumSocket(url: string, handlers: Handlers): ElectrumSocket {
  const endpoint = parseElectrumEndpoint(url);
  const closed = () => handlers.fail(new Error('Electrum connection closed'));
  if (endpoint.type === 'wss') {
    const ws = new WebSocket(endpoint.url);
    ws.onopen = handlers.open;
    ws.onclose = closed;
    ws.onerror = () => handlers.fail(new Error('Electrum WebSocket error'));
    ws.onmessage = ({ data }) => {
      if (typeof data !== 'string' || data.length > MAX_FRAME) return handlers.fail(new Error('Invalid Electrum frame'));
      for (const line of data.split('\n')) if (line.trim()) handlers.message(line);
    };
    return ws;
  }

  // Load the native module only for an explicitly selected TLS connection.
  const tcp: typeof import('react-native-tcp-socket').default = require('react-native-tcp-socket');
  const socket = tcp.connectTLS({ host: endpoint.host, port: endpoint.port, connectTimeout: 10000 }, handlers.open);
  const chunks: Buffer[] = [];
  let length = 0;
  socket.on('error', error => handlers.fail(new Error(String(error))));
  socket.on('close', closed);
  socket.on('data', data => {
    const bytes = typeof data === 'string' ? Buffer.from(data) : data;
    let offset = 0;
    while (offset < bytes.length) {
      const newline = bytes.indexOf(10, offset);
      const part = bytes.subarray(offset, newline < 0 ? bytes.length : newline);
      length += part.length;
      if (length > MAX_FRAME) return handlers.fail(new Error('Electrum frame too large'));
      chunks.push(part);
      if (newline < 0) return;
      const line = Buffer.concat(chunks, length).toString('utf8');
      chunks.length = 0;
      length = 0;
      if (line.trim()) handlers.message(line);
      offset = newline + 1;
    }
  });
  return { send: text => socket.write(text + '\n'), close: () => socket.destroy() };
}
