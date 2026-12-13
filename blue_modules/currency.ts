import { parseRawSats, xnaToSats, satsToXna, type SatsInput } from './neurai/amounts';
import BigNumber from 'bignumber.js';
import DefaultPreference from 'react-native-default-preference';
import * as RNLocalize from 'react-native-localize';

import { FiatUnit, FiatUnitType, getFiatRate } from '../models/fiatUnit';

const PREFERRED_CURRENCY_STORAGE_KEY = 'preferredCurrency';
const PREFERRED_CURRENCY_LOCALE_STORAGE_KEY = 'preferredCurrencyLocale';
const EXCHANGE_RATES_STORAGE_KEY = 'exchangeRates';
const LAST_UPDATED = 'LAST_UPDATED';
export const GROUP_IO_BLUEWALLET = 'group.io.bluewallet.bluewallet';
const XNA_PREFIX = 'XNA_';

export interface CurrencyRate {
  LastUpdated: Date | null;
  Rate: number | string | null;
}

interface ExchangeRates {
  [key: string]: number | boolean | undefined;
  LAST_UPDATED_ERROR: boolean;
}

let preferredFiatCurrency: FiatUnitType = FiatUnit.USD;
let exchangeRates: ExchangeRates = { LAST_UPDATED_ERROR: false };
let lastTimeUpdateExchangeRateWasCalled: number = 0;
let skipUpdateExchangeRate: boolean = false;

let currencyFormatter: Intl.NumberFormat | null = null;

function getCurrencyFormatter(): Intl.NumberFormat {
  if (
    !currencyFormatter ||
    currencyFormatter.resolvedOptions().locale !== preferredFiatCurrency.locale ||
    currencyFormatter.resolvedOptions().currency !== preferredFiatCurrency.endPointKey
  ) {
    currencyFormatter = new Intl.NumberFormat(preferredFiatCurrency.locale, {
      style: 'currency',
      currency: preferredFiatCurrency.endPointKey,
      minimumFractionDigits: 2,
      maximumFractionDigits: 8,
    });
    console.debug('Created new currency formatter for: ', preferredFiatCurrency);
  }
  return currencyFormatter;
}

async function storeRate(ticker: string, rate: number): Promise<void> {
  exchangeRates[LAST_UPDATED] = Date.now();
  exchangeRates[XNA_PREFIX + ticker] = rate;
  exchangeRates.LAST_UPDATED_ERROR = false;
  await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
  await DefaultPreference.set(EXCHANGE_RATES_STORAGE_KEY, JSON.stringify(exchangeRates));
}

async function setPreferredCurrency(item: FiatUnitType): Promise<void> {
  // Check availability before switching. Reuse this quote for the first display.
  const rate = await getFiatRate(item.endPointKey);
  await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
  await DefaultPreference.set(PREFERRED_CURRENCY_STORAGE_KEY, item.endPointKey);
  await DefaultPreference.set(PREFERRED_CURRENCY_LOCALE_STORAGE_KEY, item.locale.replace('-', '_'));
  preferredFiatCurrency = item;
  currencyFormatter = null;
  await storeRate(item.endPointKey, rate);
}

async function updateExchangeRate(): Promise<void> {
  if (skipUpdateExchangeRate) return;
  if (Date.now() - lastTimeUpdateExchangeRateWasCalled <= 10000) {
    // simple debounce so there's no race conditions
    return;
  }
  lastTimeUpdateExchangeRateWasCalled = Date.now();

  const ticker = preferredFiatCurrency.endPointKey;
  const lastUpdated = exchangeRates[LAST_UPDATED] as number | undefined;
  if (exchangeRates[XNA_PREFIX + ticker] && lastUpdated && Date.now() - lastUpdated <= 30 * 60 * 1000) return;

  try {
    const rate = await getFiatRate(ticker);
    if (preferredFiatCurrency.endPointKey !== ticker) return;
    await storeRate(ticker, rate);
  } catch (error) {
    if (preferredFiatCurrency.endPointKey !== ticker) return;
    try {
      await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
      const ratesValue = await DefaultPreference.get(EXCHANGE_RATES_STORAGE_KEY);
      let ratesString: string | null = null;

      if (typeof ratesValue === 'string') {
        ratesString = ratesValue;
      }

      let rate;
      if (ratesString) {
        try {
          rate = JSON.parse(ratesString);
        } catch (parseError) {
          await DefaultPreference.clear(EXCHANGE_RATES_STORAGE_KEY);
          rate = {};
        }
      } else {
        rate = {};
      }
      rate.LAST_UPDATED_ERROR = true;
      exchangeRates.LAST_UPDATED_ERROR = true;
      await DefaultPreference.set(EXCHANGE_RATES_STORAGE_KEY, JSON.stringify(rate));
    } catch (storageError) {
      exchangeRates = { LAST_UPDATED_ERROR: true };
      throw storageError;
    }
  }
}

async function getPreferredCurrency(): Promise<FiatUnitType> {
  await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
  const preferredCurrencyValue = await DefaultPreference.get(PREFERRED_CURRENCY_STORAGE_KEY);
  let preferredCurrency: string | null = null;

  if (typeof preferredCurrencyValue === 'string') {
    preferredCurrency = preferredCurrencyValue;
  }

  if (preferredCurrency) {
    try {
      if (!FiatUnit[preferredCurrency]) {
        throw new Error('Invalid Fiat Unit');
      }
      preferredFiatCurrency = FiatUnit[preferredCurrency];
    } catch (error) {
      await DefaultPreference.clear(PREFERRED_CURRENCY_STORAGE_KEY);
    }
  }

  if (!preferredFiatCurrency) {
    const deviceCurrencies = RNLocalize.getCurrencies();
    if (deviceCurrencies[0] && FiatUnit[deviceCurrencies[0]]) {
      preferredFiatCurrency = FiatUnit[deviceCurrencies[0]];
    } else {
      preferredFiatCurrency = FiatUnit.USD;
    }
  }

  await DefaultPreference.set(PREFERRED_CURRENCY_LOCALE_STORAGE_KEY, preferredFiatCurrency.locale.replace('-', '_'));
  return preferredFiatCurrency;
}

async function _restoreSavedExchangeRatesFromStorage(): Promise<void> {
  try {
    await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
    const ratesValue = await DefaultPreference.get(EXCHANGE_RATES_STORAGE_KEY);
    let ratesString: string | null = null;

    if (typeof ratesValue === 'string') {
      ratesString = ratesValue;
    }

    if (ratesString) {
      try {
        const parsedRates = JSON.parse(ratesString);
        // Atomic update to prevent race conditions
        exchangeRates = parsedRates;
      } catch (error) {
        await DefaultPreference.clear(EXCHANGE_RATES_STORAGE_KEY);
        exchangeRates = { LAST_UPDATED_ERROR: false };
        // Add delay before update to prevent rapid consecutive calls
        await new Promise(resolve => setTimeout(resolve, 1000));
        await updateExchangeRate();
      }
    } else {
      exchangeRates = { LAST_UPDATED_ERROR: false };
    }
  } catch (error) {
    exchangeRates = { LAST_UPDATED_ERROR: false };
    await updateExchangeRate();
  }
}

async function _restoreSavedPreferredFiatCurrencyFromStorage(): Promise<void> {
  try {
    await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
    const storedCurrencyValue = await DefaultPreference.get(PREFERRED_CURRENCY_STORAGE_KEY);
    let storedCurrency: string | null = null;

    if (typeof storedCurrencyValue === 'string') {
      storedCurrency = storedCurrencyValue;
    }

    if (!storedCurrency) throw new Error('No Preferred Fiat selected');

    try {
      if (!FiatUnit[storedCurrency]) {
        throw new Error('Invalid Fiat Unit');
      }
      preferredFiatCurrency = FiatUnit[storedCurrency];
    } catch (error) {
      await DefaultPreference.clear(PREFERRED_CURRENCY_STORAGE_KEY);

      const deviceCurrencies = RNLocalize.getCurrencies();
      if (deviceCurrencies[0] && FiatUnit[deviceCurrencies[0]]) {
        preferredFiatCurrency = FiatUnit[deviceCurrencies[0]];
      } else {
        preferredFiatCurrency = FiatUnit.USD;
      }
    }
  } catch (error) {
    const deviceCurrencies = RNLocalize.getCurrencies();
    if (deviceCurrencies[0] && FiatUnit[deviceCurrencies[0]]) {
      preferredFiatCurrency = FiatUnit[deviceCurrencies[0]];
    } else {
      preferredFiatCurrency = FiatUnit.USD;
    }
  }
}

async function isRateOutdated(): Promise<boolean> {
  try {
    await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
    const rateValue = await DefaultPreference.get(EXCHANGE_RATES_STORAGE_KEY);
    let rateString: string | null = null;

    if (typeof rateValue === 'string') {
      rateString = rateValue;
    }

    let rate;
    if (rateString) {
      try {
        rate = JSON.parse(rateString);
      } catch (parseError) {
        await DefaultPreference.clear(EXCHANGE_RATES_STORAGE_KEY);
        rate = {};
        await updateExchangeRate();
      }
    } else {
      rate = {};
    }
    return rate.LAST_UPDATED_ERROR || Date.now() - (rate[LAST_UPDATED] || 0) >= 31 * 60 * 1000;
  } catch {
    return true;
  }
}

async function restoreSavedPreferredFiatCurrencyAndExchangeFromStorage(): Promise<void> {
  await _restoreSavedExchangeRatesFromStorage();
  await _restoreSavedPreferredFiatCurrencyFromStorage();
}

async function initCurrencyDaemon(): Promise<void> {
  await restoreSavedPreferredFiatCurrencyAndExchangeFromStorage();
  await updateExchangeRate();
}

function satoshiToLocalCurrency(satoshi: SatsInput, format: boolean = true): string {
  const exchangeRateKey = XNA_PREFIX + preferredFiatCurrency.endPointKey;
  const exchangeRate = exchangeRates[exchangeRateKey];

  if (typeof exchangeRate !== 'number' || !Number.isFinite(exchangeRate) || exchangeRate <= 0) {
    updateExchangeRate();
    return '...';
  }

  const xnaAmount = new BigNumber(parseRawSats(satoshi).toString()).dividedBy(100000000);
  const convertedAmount = xnaAmount.multipliedBy(exchangeRate);
  let formattedAmount: string;

  if (convertedAmount.isGreaterThanOrEqualTo(0.005) || convertedAmount.isLessThanOrEqualTo(-0.005)) {
    formattedAmount = convertedAmount.toFixed(2);
  } else {
    formattedAmount = convertedAmount.toPrecision(2);
  }

  if (format === false) return formattedAmount;

  try {
    return getCurrencyFormatter().format(Number(formattedAmount));
  } catch (error) {
    console.error(error);
    return formattedAmount;
  }
}

function XNAToLocalCurrency(xna: BigNumber.Value): string {
  const sat = xnaToSats(new BigNumber(xna).toFixed());
  return satoshiToLocalCurrency(sat);
}

async function mostRecentFetchedRate(): Promise<CurrencyRate> {
  try {
    await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
    const currencyInfoValue = await DefaultPreference.get(EXCHANGE_RATES_STORAGE_KEY);
    let currencyInformationString: string | null = null;

    if (typeof currencyInfoValue === 'string') {
      currencyInformationString = currencyInfoValue;
    }

    let currencyInformation;
    if (currencyInformationString) {
      try {
        currencyInformation = JSON.parse(currencyInformationString);
      } catch (parseError) {
        await DefaultPreference.clear(EXCHANGE_RATES_STORAGE_KEY);
        currencyInformation = {};
        await updateExchangeRate();
      }
    } else {
      currencyInformation = {};
    }

    const rate = currencyInformation[XNA_PREFIX + preferredFiatCurrency.endPointKey];
    return {
      LastUpdated: currencyInformation[LAST_UPDATED] ? new Date(currencyInformation[LAST_UPDATED]) : null,
      Rate: rate ? getCurrencyFormatter().format(rate) : '...',
    };
  } catch {
    return {
      LastUpdated: null,
      Rate: null,
    };
  }
}

function satoshiToXNA(satoshi: SatsInput): string {
  return satsToXna(parseRawSats(satoshi));
}

function fiatToXNA(fiatFloat: string | number): string {
  const exchangeRateKey = XNA_PREFIX + preferredFiatCurrency.endPointKey;
  const exchangeRate = exchangeRates[exchangeRateKey];

  if (typeof exchangeRate !== 'number' || !Number.isFinite(exchangeRate) || exchangeRate <= 0) {
    throw new Error('Exchange rate not available');
  }

  const xnaAmount = new BigNumber(fiatFloat).dividedBy(exchangeRate);
  return xnaAmount.toFixed(8, BigNumber.ROUND_DOWN);
}

function getCurrencySymbol(): string {
  return preferredFiatCurrency.symbol;
}

function _setPreferredFiatCurrency(currency: FiatUnitType): void {
  preferredFiatCurrency = currency;
}

function _setExchangeRate(pair: string, rate: number): void {
  exchangeRates[pair] = rate;
}

function _setSkipUpdateExchangeRate(): void {
  skipUpdateExchangeRate = true;
}

export {
  _setExchangeRate,
  _setPreferredFiatCurrency,
  _setSkipUpdateExchangeRate,
  XNAToLocalCurrency,
  EXCHANGE_RATES_STORAGE_KEY,
  fiatToXNA,
  getCurrencySymbol,
  getPreferredCurrency,
  initCurrencyDaemon,
  isRateOutdated,
  LAST_UPDATED,
  mostRecentFetchedRate,
  PREFERRED_CURRENCY_STORAGE_KEY,
  restoreSavedPreferredFiatCurrencyAndExchangeFromStorage,
  satoshiToXNA,
  satoshiToLocalCurrency,
  setPreferredCurrency,
  updateExchangeRate,
};
