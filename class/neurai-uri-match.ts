/**
 * Recognition of the URIs the wallet accepts, from the QR scanner, a deep link
 * or the clipboard.
 *
 * Neurai owns three of them:
 *
 * - `nc:<topic>@1?relay=…&symKey=…` — a Neurai Connect pairing: a web site asking
 *   to log in or to open a session (spec/uri.md). `wc:<topic>@2?…` is accepted
 *   too, because the reference WalletConnect client produces it.
 * - `neuraiwallet://connect?uri=<nc:…>` — the same pairing arriving as a deep
 *   link, when the site and the wallet are on the same phone.
 * - `xna:<address>?amount=…` — a BIP21 payment request.
 */

import { isPairingUri, parsePairingUri } from '@neuraiproject/neurai-connect-core';

/** A navigation target: the screen name and, when it needs them, its params. */
export type NeuraiUriRoute =
  | ['ConnectPair', { uri: string }]
  | ['DetailViewStackScreensStack', { screen: 'ReceiveDetails'; params: { walletID: string } }];

export interface NeuraiPaymentUri {
  address: string;
  amount?: string;
  label?: string;
  message?: string;
}

/**
 * Actions the caller supplies for URIs a `[screen, params]` route cannot express.
 */
export interface NeuraiUriHandlers {
  /** The iOS widget opens Receive on the first wallet. */
  receiveWalletID?: string;
  /**
   * Opens an `xna:` payment request. Sending needs a wallet to spend from, and
   * choosing one takes a callback that a route cannot carry, so the navigation
   * itself belongs to the caller (see `helpers/open-neurai-payment`).
   */
  onPayment?: (payment: NeuraiPaymentUri) => void;
}

const CONNECT_DEEP_LINK = 'neuraiwallet://connect';

/** True when the string is a Neurai Connect pairing, in either of its two forms. */
export function isConnectUri(value: string): boolean {
  const trimmed = (value ?? '').trim();
  if (trimmed.toLowerCase().startsWith(CONNECT_DEEP_LINK)) return true;
  return isPairingUri(trimmed);
}

/** Normalises a Connect pairing to its `nc:`/`wc:` form, or undefined when it is not one. */
export function connectUriFrom(value: string): string | undefined {
  const trimmed = (value ?? '').trim();
  if (!isConnectUri(trimmed)) return undefined;
  if (!trimmed.toLowerCase().startsWith(CONNECT_DEEP_LINK)) return trimmed;
  try {
    const inner = new URL(trimmed).searchParams.get('uri');
    return inner && isPairingUri(inner) ? inner : undefined;
  } catch {
    return undefined;
  }
}

// Keep the decimal string intact, including amounts beyond Number's exact range.
export function encodeNeuraiPaymentUri({ address, amount, label, message }: NeuraiPaymentUri): string {
  const params: string[] = [];
  if (amount && /[1-9]/.test(amount)) params.push(`amount=${encodeURIComponent(amount)}`);
  if (label?.trim()) params.push(`label=${encodeURIComponent(label)}`);
  if (message?.trim()) params.push(`message=${encodeURIComponent(message)}`);
  return `xna:${address}${params.length ? '?' + params.join('&') : ''}`;
}

/** Parses `xna:<address>?amount=…`, or returns undefined when it is not a Neurai payment URI. */
export function parseNeuraiPaymentUri(value: string): NeuraiPaymentUri | undefined {
  const trimmed = (value ?? '').trim();
  if (!trimmed.toLowerCase().startsWith('xna:')) return undefined;
  const withoutScheme = trimmed.slice(4).replace(/^\/\//, '');
  const separator = withoutScheme.indexOf('?');
  const address = separator < 0 ? withoutScheme : withoutScheme.slice(0, separator);
  if (!address) return undefined;
  const result: NeuraiPaymentUri = { address };
  if (separator < 0) return result;
  for (const pair of withoutScheme.slice(separator + 1).split('&')) {
    const equals = pair.indexOf('=');
    if (equals < 1) continue;
    const key = pair.slice(0, equals);
    if (key !== 'amount' && key !== 'label' && key !== 'message') continue;
    try {
      result[key] = decodeURIComponent(pair.slice(equals + 1));
    } catch {
      return undefined;
    }
  }
  return result;
}

const NeuraiUriMatch = {
  isConnectUri,
  connectUriFrom,
  parseNeuraiPaymentUri,

  navigationRouteFor(event: { url: string }, completionHandler: (route: NeuraiUriRoute) => void, handlers?: NeuraiUriHandlers): void {
    const url = event?.url;
    if (typeof url !== 'string' || url.trim().length === 0) return;

    const connectUri = connectUriFrom(url);
    if (connectUri) {
      completionHandler(['ConnectPair', { uri: connectUri }]);
      return;
    }

    // It announces itself as ours but does not parse: say so at the scanner
    // instead of falling through and leaving the user staring at nothing.
    const trimmed = url.trim();
    if (trimmed.toLowerCase().startsWith('nc:') || trimmed.toLowerCase().startsWith(CONNECT_DEEP_LINK)) {
      // parsePairingUri carries the precise reason (bad version, bad key, no relay).
      parsePairingUri(
        trimmed.toLowerCase().startsWith(CONNECT_DEEP_LINK) ? (new URL(trimmed).searchParams.get('uri') ?? trimmed) : trimmed,
      );
      throw new Error('this Neurai Connect code is not valid');
    }

    // `xna:` is ours and the app registers the scheme, so it is answered here.
    // The send screen needs a wallet, which the `[screen, params]` completion
    // handler cannot choose, so the caller passes the action as `onPayment`.
    const payment = parseNeuraiPaymentUri(url);
    if (payment) {
      if (!handlers?.onPayment) throw new Error('this Neurai payment link cannot be opened from here');
      handlers.onPayment(payment);
      return;
    }
    if (trimmed.toLowerCase().startsWith('xna:')) throw new Error('this Neurai payment link is not valid');

    // Installed widgets from older versions may still send the original scheme.
    const widget = /^(?:neuraiwallet|bluewallet):\/\/widget\?action=open(Receive|Send)$/i.exec(trimmed);
    if (!widget) return;
    if (widget[1].toLowerCase() === 'send') {
      // The widget has no recipient. Reuse the normal spending-wallet chooser.
      handlers?.onPayment?.({ address: '' });
    } else if (handlers?.receiveWalletID) {
      completionHandler(['DetailViewStackScreensStack', { screen: 'ReceiveDetails', params: { walletID: handlers.receiveWalletID } }]);
    }
  },
};

export default NeuraiUriMatch;
