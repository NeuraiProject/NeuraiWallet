import type { LocalWallet } from '@neuraiproject/neurai-privacy';

export type Operation = keyof LocalWallet | 'open';
export type AppMessage = { id: number; method: Operation; args: unknown[] } | { request: number; result?: unknown; error?: boolean };
export type HostMessage =
  | { ready: true }
  | { stopped: true }
  | { request: number; method: string; params: unknown[] }
  | { id: number; result?: unknown; error?: string };
