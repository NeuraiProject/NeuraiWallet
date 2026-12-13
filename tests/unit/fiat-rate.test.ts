import { fetch } from '../../util/fetch';
import { FiatUnit, getFiatRate } from '../../models/fiatUnit';
import { fiatToXNA, getPreferredCurrency, setPreferredCurrency, updateExchangeRate } from '../../blue_modules/currency';

jest.mock('../../util/fetch', () => ({ fetch: jest.fn() }));

const request = jest.mocked(fetch);
const quote = (data: unknown) => ({ ok: true, json: async () => data }) as Response;

beforeEach(() => request.mockReset());

it('uses the Neurai quote for every direct fiat pair', async () => {
  for (const currency of Object.values(FiatUnit)) {
    const ticker = currency.endPointKey.toLowerCase();
    if (ticker === 'ron') continue;
    expect(currency.source).toBe('CoinGecko');
    request.mockResolvedValueOnce(quote({ neurai: { [ticker]: 0.000123 } }));
    await expect(getFiatRate(currency.endPointKey)).resolves.toBe(0.000123);
    expect(request).toHaveBeenLastCalledWith(`https://api.coingecko.com/api/v3/simple/price?ids=neurai&vs_currencies=${ticker}`);
  }
});

it('converts the XNA/USD quote with the USD/RON reference rate', async () => {
  request.mockResolvedValueOnce({ ok: true, text: async () => '<Rate currency="USD">4.5</Rate>' } as Response);
  request.mockResolvedValueOnce(quote({ neurai: { usd: 0.002 } }));
  await expect(getFiatRate('RON')).resolves.toBeCloseTo(0.009, 8);
  expect(request).toHaveBeenCalledWith('https://www.bnr.ro/nbrfxrates.xml');
});

it.each([null, 0, -1, Infinity, NaN, undefined])('rejects unusable rates (%s)', async usd => {
  request.mockResolvedValueOnce(quote({ neurai: { usd }, bitcoin: { usd: 10000 } }));
  await expect(getFiatRate('USD')).rejects.toThrow(/Invalid exchange rate/);
});

it('uses a single quote on selection and ignores a late refresh in the previous currency', async () => {
  let finish!: (response: Response) => void;
  request.mockReturnValueOnce(
    new Promise(resolve => {
      finish = resolve;
    }),
  );
  const refresh = updateExchangeRate();
  request.mockResolvedValueOnce(quote({ neurai: { eur: 0.25 } }));
  await setPreferredCurrency(FiatUnit.EUR);
  finish(quote({ neurai: { usd: 2 } }));
  await refresh;
  expect(request).toHaveBeenCalledTimes(2);
  expect(fiatToXNA('1')).toBe('4.00000000');
  request.mockResolvedValueOnce(quote({}));
  await expect(setPreferredCurrency(FiatUnit.USD)).rejects.toThrow();
  expect(await getPreferredCurrency()).toBe(FiatUnit.EUR);
});
