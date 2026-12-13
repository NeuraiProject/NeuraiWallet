import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import ReceiveCustomAmountSheet from '../../screen/receive/ReceiveCustomAmountSheet';
import ReceiveDetails from '../../screen/receive/ReceiveDetails';
import type { ReceiveRequest } from '../../navigation/ReceiveDetailsStackParamList';
import { _setExchangeRate } from '../../blue_modules/currency';
import presentAlert from '../../components/Alert';
import { XnaUnit } from '../../models/xnaUnits';

const mockParams: { address: string; request?: ReceiveRequest } = { address: 'NX7s' };
const mockNavigation = { setOptions: jest.fn(), popTo: jest.fn() };

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('@react-navigation/native', () => ({
  useLocale: () => ({ direction: 'ltr' }),
  useRoute: () => ({ params: mockParams }),
  useNavigation: () => mockNavigation,
  useFocusEffect: jest.fn(),
}));
jest.mock('../../hooks/useExtendedNavigation', () => ({ useExtendedNavigation: () => mockNavigation }));
jest.mock('../../hooks/context/useStorage', () => ({ useStorage: () => ({ wallets: [] }) }));
jest.mock('../../hooks/context/useSettings', () => ({ useSettings: () => ({}) }));
jest.mock('../../components/themes', () => ({ useTheme: () => ({ colors: {} }) }));
jest.mock('../../components/Alert', () => jest.fn());
jest.mock('../../components/HandOffComponent', () => () => null);
jest.mock('../../components/CopyTextToClipboard', () => () => null);
jest.mock(
  '../../components/QrStaggerReveal',
  () =>
    ({ children }: React.PropsWithChildren) =>
      children,
);
jest.mock('../../components/QRCode', () => {
  const { Text } = require('react-native');
  return ({ value }: { value: string }) => <Text testID="qr">{value}</Text>;
});
jest.mock('../../components/home/HomeActions', () => () => null);
jest.mock('../../blue_modules/currency', () => ({
  ...jest.requireActual('../../blue_modules/currency'),
  isRateOutdated: async () => false,
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockParams.request = undefined;
  _setExchangeRate('XNA_USD', 3);
});

function returnToReceive() {
  expect(mockNavigation.popTo).toHaveBeenCalledWith('ReceiveDetails', expect.any(Object), { merge: true });
  Object.assign(mockParams, mockNavigation.popTo.mock.calls[0][1]);
  return render(<ReceiveDetails />);
}

it('keeps the exact XNA and label in the QR after changing units and editing a request', () => {
  const view = render(<ReceiveCustomAmountSheet />);
  fireEvent.changeText(view.getByTestId('XnaAmountInput'), '100000000,00000001');
  fireEvent.changeText(view.getByTestId('CustomAmountDescription'), ' Café & té ');
  fireEvent.press(view.getByTestId('changeAmountUnitButton'));
  expect(view.getByTestId('XnaAmountInput').props.value).toBe('10000000000000001');
  fireEvent.press(view.getByTestId('changeAmountUnitButton'));
  fireEvent.press(view.getByTestId('CustomAmountSaveButton'));
  const details = returnToReceive();
  expect(details.getByText('100000000.00000001 XNA')).toBeTruthy();
  expect(details.getByText('Café & té')).toBeTruthy();
  expect(details.getByTestId('qr').props.children).toBe('xna:NX7s?amount=100000000.00000001&label=Caf%C3%A9%20%26%20t%C3%A9');
});

it('only adds the label if the amount is empty', () => {
  const view = render(<ReceiveCustomAmountSheet />);
  fireEvent.changeText(view.getByTestId('CustomAmountDescription'), 'Test');
  fireEvent.press(view.getByTestId('CustomAmountSaveButton'));
  const details = returnToReceive();
  expect(details.queryByTestId('XnaAmountText')).toBeNull();
  expect(details.getByTestId('qr').props.children).toBe('xna:NX7s?label=Test');
});

it('resets the amount and the label without losing the address', () => {
  mockParams.request = { amount: '1', unit: XnaUnit.SATS, xna: '0.00000001', label: 'Test' };
  const view = render(<ReceiveCustomAmountSheet />);
  fireEvent.press(view.getByTestId('CustomAmountResetButton'));
  const details = returnToReceive();
  expect(details.queryByTestId('CustomAmountDescriptionText')).toBeNull();
  expect(details.getByTestId('qr').props.children).toBe('xna:NX7s');
});

it('rejects fractional satoshis instead of rounding the payment', () => {
  const view = render(<ReceiveCustomAmountSheet />);
  fireEvent.changeText(view.getByTestId('XnaAmountInput'), '0.000000009');
  fireEvent.press(view.getByTestId('CustomAmountSaveButton'));
  expect(presentAlert).toHaveBeenCalled();
  expect(mockNavigation.popTo).not.toHaveBeenCalled();
});
