import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import NeuraiBackendEdit from '../../screen/settings/NeuraiBackendEdit';
import presentAlert from '../../components/Alert';
import {
  ELECTRUM_SERVERS,
  ElectrumBackend,
  getElectrumUrlOverride,
  getWssUrlOverride,
  setElectrumUrlOverride,
  setWssUrlOverride,
} from '../../blue_modules/neurai';

const mockBack = jest.fn();
const mockWallet = { getNeuraiNetwork: () => 'mainnet', resetBackend: jest.fn(), ensureBackendConnected: jest.fn(async () => {}) };
const mockTestWallet = { getNeuraiNetwork: () => 'testnet', resetBackend: jest.fn() };
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: { network: 'mainnet' } }),
  useLocale: () => ({ direction: 'ltr' }),
}));
jest.mock('../../hooks/useExtendedNavigation', () => ({ useExtendedNavigation: () => ({ goBack: mockBack }) }));
jest.mock('../../hooks/context/useStorage', () => ({ useStorage: () => ({ wallets: [mockWallet, mockTestWallet] }) }));
jest.mock('../../components/themes', () => ({ useTheme: () => ({ colors: {} }) }));
jest.mock('../../components/Alert', () => jest.fn());

beforeEach(async () => {
  jest.clearAllMocks();
  await setWssUrlOverride('mainnet', 'wss://private.example/push');
  await setElectrumUrlOverride('mainnet', null);
});

afterEach(() => jest.restoreAllMocks());

it('verifies Electrum before saving, reconnects only mainnet and can restore the private service', async () => {
  const view = render(<NeuraiBackendEdit />);
  const input = () => view.getByTestId('NeuraiBackendUrlInput');
  await waitFor(() => expect(input().props.editable).toBe(true));
  fireEvent.press(view.getByTestId('NeuraiServiceElectrum'));
  expect(input().props.value).toBe(ELECTRUM_SERVERS.mainnet[0]);
  const tip = jest.spyOn(ElectrumBackend.prototype, 'getTipHeight').mockRejectedValueOnce(new Error('wrong chain')).mockResolvedValue(999);
  const ping = jest.spyOn(ElectrumBackend.prototype, 'ping').mockResolvedValue(true);
  fireEvent.press(view.getByTestId('NeuraiBackendSave'));
  await waitFor(() => expect(presentAlert).toHaveBeenCalledTimes(1));
  expect(getElectrumUrlOverride('mainnet')).toBeUndefined();
  expect(mockWallet.resetBackend).not.toHaveBeenCalled();
  expect(mockBack).not.toHaveBeenCalled();
  expect(ping).not.toHaveBeenCalled();
  fireEvent.changeText(input(), 'ssl://node.example:50002');
  fireEvent.press(view.getByTestId('NeuraiBackendSave'));
  await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
  expect(tip).toHaveBeenCalledTimes(2);
  expect(ping).toHaveBeenCalledTimes(1);
  expect(getElectrumUrlOverride('mainnet')).toBe('ssl://node.example:50002');
  expect(mockWallet.resetBackend).toHaveBeenCalledTimes(1);
  expect(mockWallet.ensureBackendConnected).toHaveBeenCalledTimes(1);
  expect(mockTestWallet.resetBackend).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId('NeuraiServiceWss'));
  expect(input().props.value).toBe('wss://private.example/push');
  fireEvent.press(view.getByTestId('NeuraiBackendSave'));
  await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(2));
  expect(getElectrumUrlOverride('mainnet')).toBeUndefined();
  expect(getWssUrlOverride('mainnet')).toBe('wss://private.example/push');
});
