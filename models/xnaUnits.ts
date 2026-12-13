/**
 * Display units for the wallet UI.
 *
 * Neurai uses 100 million base units per XNA. The official
 * libraries (`neurai-jswallet`, `neurai-create-transaction`) name the
 * smallest unit **sat** / **satoshis** internally (e.g. `IUTXO.satoshis`,
 * `SATS_PER_XNA`), so we mirror that here.
 *
 *   1 XNA = 100_000_000 sats
 */
export const XnaUnit = {
  XNA: 'XNA',
  SATS: 'sats',
  LOCAL_CURRENCY: 'local_currency',
} as const;
export type XnaUnit = (typeof XnaUnit)[keyof typeof XnaUnit];

/** Stored chain discriminator, also used by the wallet picker. */
export const Chain = {
  ONCHAIN: 'ONCHAIN',
} as const;
export type Chain = (typeof Chain)[keyof typeof Chain];
