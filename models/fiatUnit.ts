import { fetch } from '../util/fetch';
import units from './fiatUnits.json';

export type FiatUnitType = (typeof units)[keyof typeof units];
export const FiatUnit: Record<string, FiatUnitType> = units;

async function fetchRate(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response;
}

function positiveRate(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error('Invalid exchange rate');
  return value;
}

async function coinGeckoRate(ticker: string): Promise<number> {
  const currency = ticker.toLowerCase();
  const response = await fetchRate(
    `https://api.coingecko.com/api/v3/simple/price?ids=neurai&vs_currencies=${encodeURIComponent(currency)}`,
  );
  const data = await response.json();
  return positiveRate(data?.neurai?.[currency]);
}

/** One XNA in the selected currency. For RON, BNR publishes the USD conversion. */
export async function getFiatRate(ticker: string): Promise<number> {
  const source = FiatUnit[ticker.toUpperCase()]?.source ?? 'CoinGecko';
  try {
    if (source !== 'BNR') return await coinGeckoRate(ticker);
    const response = await fetchRate('https://www.bnr.ro/nbrfxrates.xml');
    const usd = (await response.text()).match(/<Rate currency="USD">([\d.]+)<\/Rate>/);
    const usdToRon = positiveRate(Number(usd?.[1]));
    return positiveRate((await coinGeckoRate('USD')) * usdToRon);
  } catch (error) {
    throw new Error(`Could not update ${ticker} from ${source}. ${error instanceof Error ? error.message : String(error)}`);
  }
}
