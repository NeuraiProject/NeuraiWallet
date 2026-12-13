import { useCallback, useEffect, useRef } from 'react';
import {
  transferCurrentComplicationUserInfo,
  updateApplicationContext,
  useInstalled,
  usePaired,
  useReachability,
  watchEvents,
  type WatchPayload,
} from 'react-native-watch-connectivity';
import { FiatUnit } from '../models/fiatUnit';
import { useSettings } from '../hooks/context/useSettings';
import { useStorage } from '../hooks/context/useStorage';

const createContextPayload = () => ({ randomID: `${Date.now()}${Math.floor(Math.random() * 1000)}` });

export function useWatchConnectivity() {
  const { walletsInitialized, wallets, fetchWalletTransactions, saveToDisk, txMetadata } = useStorage();
  const { preferredFiatCurrency } = useSettings();
  const isReachable = useReachability();
  const isInstalled = useInstalled();
  const isPaired = usePaired();

  const lastPreferredCurrency = useRef(FiatUnit.USD.endPointKey);

  useEffect(() => {
    if (!isInstalled || !isPaired || !walletsInitialized || !isReachable || !preferredFiatCurrency) return;

    if (lastPreferredCurrency.current !== preferredFiatCurrency.endPointKey) {
      try {
        const currencyPayload = { preferredFiatCurrency: preferredFiatCurrency.endPointKey };
        transferCurrentComplicationUserInfo(currencyPayload);
        lastPreferredCurrency.current = preferredFiatCurrency.endPointKey;
      } catch (error) {
        console.error('Error updating preferredFiatCurrency on watch:', error);
      }
    }
  }, [preferredFiatCurrency, walletsInitialized, isReachable, isInstalled, isPaired]);

  // The watch only receives display data. Never forward a wallet object or a key.
  const sendWalletData = useCallback(async () => {
    if (!walletsInitialized) return;
    const displayWallets = await Promise.all(
      wallets.map(async wallet => ({
        label: wallet.getLabel(),
        balance: wallet.getBalance().toString(),
        preferredBalanceUnit: wallet.getPreferredBalanceUnit(),
        receiveAddress: (await wallet.getAddressAsync().catch(() => '')) || '',
        chain: wallet.chain,
        hideBalance: !!wallet.hideBalance,
        transactions: wallet
          .getTransactions()
          .slice(0, 10)
          .map(transaction => ({
            type: (transaction.confirmations ?? 0) < 3 ? 'pending' : (transaction.value ?? 0n) < 0n ? 'sent' : 'received',
            amount: (transaction.value ?? 0n).toString(),
            memo: txMetadata[transaction.hash]?.memo || '',
            time: new Date((transaction.timestamp ?? transaction.time) * 1000).toISOString().replace('.000Z', 'Z'),
          })),
      })),
    );
    updateApplicationContext({ wallets: displayWallets, ...createContextPayload() });
  }, [wallets, walletsInitialized, txMetadata]);

  const handleMessages = useCallback(
    async (message: WatchPayload) => {
      try {
        if (message.message === 'sendApplicationContext') {
          await sendWalletData();
        } else if (message.message === 'fetchTransactions') {
          await fetchWalletTransactions();
          await saveToDisk();
        } else if (
          message.message === 'hideBalance' &&
          typeof message.walletIndex === 'number' &&
          typeof message.hideBalance === 'boolean' &&
          message.walletIndex >= 0 &&
          message.walletIndex < wallets.length
        ) {
          wallets[message.walletIndex].hideBalance = message.hideBalance;
          await saveToDisk();
        }
      } catch (error) {
        console.error('Error handling message:', error);
      }
    },
    [fetchWalletTransactions, saveToDisk, wallets, sendWalletData],
  );

  useEffect(() => {
    if (!isInstalled || !isPaired || !walletsInitialized) return;

    sendWalletData().catch(error => console.error('Failed to send wallets to watch:', error));
  }, [walletsInitialized, isInstalled, isPaired, sendWalletData]);

  useEffect(() => {
    if (!isInstalled) return;

    return watchEvents.addListener('message', (message, reply) => {
      handleMessages(message).then(() => reply?.({}));
    });
  }, [isInstalled, handleMessages]);
}

export default useWatchConnectivity;
