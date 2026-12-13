import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import SendNeurai from '../../screen/send/SendNeurai';
import presentAlert from '../../components/Alert';

const mockNavigate = jest.fn();
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: { walletID: 'test' } }),
  useLocale: () => ({ direction: 'ltr' }),
}));
jest.mock('../../hooks/useExtendedNavigation', () => ({ useExtendedNavigation: () => ({ navigate: mockNavigate }) }));
jest.mock('../../hooks/context/useStorage', () => ({
  useStorage: () => ({ wallets: [{ type: 'NeuraiHD', getID: () => 'test', getBalance: () => 1000000000n }] }),
}));
jest.mock('../../hooks/context/useSettings', () => ({
  useSettings: () => ({ selectedBlockExplorer: {}, selectedTestnetBlockExplorer: {} }),
}));
jest.mock('../../components/themes', () => ({ useTheme: () => ({ colors: {} }) }));
jest.mock('../../components/Alert', () => jest.fn());
jest.mock('../../blue_modules/neurai-hw/useNeuraiHwDevice', () => ({ useNeuraiHwDevice: () => ({}) }));

it('replaces Max with the scanned amount and clears a stale recipient on malformed input', () => {
  const view = render(<SendNeurai />);
  const max = view.getByTestId('SendNeuraiMax');
  fireEvent.press(max);
  expect(max.props.accessibilityState.selected).toBe(true);
  fireEvent.press(view.getByTestId('SendNeuraiScan'));
  const scan = mockNavigate.mock.calls[0][1].onBarScanned;
  act(() => scan('xna:NX7s?amount=0.1'));
  expect(view.getByTestId('SendNeuraiAddress').props.value).toBe('NX7s');
  expect(view.getByTestId('SendNeuraiAmount').props.value).toBe('0.1');
  expect(max.props.accessibilityState.selected).toBe(false);
  act(() => scan('xna:NX7s?label=%ZZ'));
  expect(view.getByTestId('SendNeuraiAddress').props.value).toBe('');
  expect(presentAlert).toHaveBeenCalled();
});
