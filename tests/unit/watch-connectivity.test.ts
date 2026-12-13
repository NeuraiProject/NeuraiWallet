import { renderHook, waitFor } from '@testing-library/react-native';
import { updateApplicationContext } from 'react-native-watch-connectivity';
import useWatchConnectivity from '../../hooks/useWatchConnectivity.ios';

const mockWallet = {
  type: 'NeuraiPQ',
  chain: 'ONCHAIN',
  getLabel: () => 'Wallet',
  getPreferredBalanceUnit: () => 'XNA',
  getAddressAsync: async () => 'NX7s',
  getBalance: () => 10000000000000001n,
  getTransactions: () => [{ timestamp: 1700000000, value: -1n, confirmations: 5 }],
  getXpub: () => false,
  getSecret: jest.fn(() => 'private'),
};

jest.mock('react-native-watch-connectivity', () => ({
  useInstalled: () => true,
  usePaired: () => true,
  useReachability: () => true,
  updateApplicationContext: jest.fn(),
  watchEvents: { addListener: jest.fn(() => jest.fn()) },
}));
jest.mock('../../hooks/context/useStorage', () => ({
  useStorage: () => ({ walletsInitialized: true, wallets: [mockWallet], txMetadata: {} }),
}));
jest.mock('../../hooks/context/useSettings', () => ({ useSettings: () => ({}) }));

it('only sends display fields to the watch, even when there is no extended public key', async () => {
  renderHook(useWatchConnectivity);
  await waitFor(() =>
    expect(updateApplicationContext).toHaveBeenCalledWith({
      randomID: expect.any(String),
      wallets: [
        {
          label: 'Wallet',
          balance: '10000000000000001',
          preferredBalanceUnit: 'XNA',
          chain: 'ONCHAIN',
          hideBalance: false,
          receiveAddress: 'NX7s',
          transactions: [{ amount: '-1', memo: '', time: '2023-11-14T22:13:20Z', type: 'sent' }],
        },
      ],
    }),
  );
  expect(mockWallet.getSecret).not.toHaveBeenCalled();
});
