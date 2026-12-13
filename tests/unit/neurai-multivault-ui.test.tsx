import React from 'react';
import { DeviceEventEmitter, Platform, ScrollView, StyleSheet, TextInput } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@react-navigation/native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { getAddressPair, getPQAddress } from '@neuraiproject/neurai-key';
import type { TWallet } from '../../class/wallets/types';
import { NeuraiPQWallet } from '../../class/wallets/neurai-pq-wallet';
import { NeuraiHardwareWallet } from '../../class/wallets/neurai-hardware-wallet';
import { NeuraiECDSAWallet } from '../../class/wallets/neurai-ecdsa-wallet';
import { NeuraiHDWallet } from '../../class/wallets/neurai-hd-wallet';
import { BlueDefaultTheme } from '../../components/themes';
import { createVault, groupRoles, parseVault } from '../../blue_modules/neurai/multivault/policy';
import MultiVault from '../../screen/wallets/multivault/MultiVault';
import { Setup } from '../../screen/wallets/multivault/Setup';
import loc from '../../loc';

const mockNavigation = { navigate: jest.fn(), push: jest.fn() };
const mockRoute: { params?: { walletID: string } } = {};
const mockStorage: { wallets: TWallet[]; saveToDisk: jest.Mock } = { wallets: [], saveToDisk: jest.fn() };
const mockIndexed = jest.fn();
const mockDiscover = jest.fn();
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useRoute: () => mockRoute,
  useIsFocused: () => true,
  usePreventRemove: jest.fn(),
}));
jest.mock('../../hooks/context/useStorage', () => ({ useStorage: () => mockStorage }));
jest.mock('../../hooks/useExtendedNavigation', () => ({ useExtendedNavigation: () => mockNavigation }));
jest.mock('../../components/QRCode', () => () => null);
jest.mock('../../blue_modules/neurai/multivault/chain', () => ({
  connectVault: async () => ({
    indexed: mockIndexed,
    discover: mockDiscover,
    roles: async () => [{ address: 'tAlice' }, { address: 'tBob' }, { address: 'tCarl' }],
  }),
}));

const seed = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const labels = loc.multivault;
function account(label: string, kind: 'hd' | 'pq' = 'hd') {
  const Wallet = kind === 'pq' ? NeuraiPQWallet : NeuraiHDWallet;
  const w = Wallet.forNetwork('testnet', seed, label).setLabel(label);
  jest.spyOn(w, 'getBackend').mockImplementation(jest.fn());
  jest.spyOn(w, 'fetchBalance').mockResolvedValue(undefined);
  jest.spyOn(w, 'refreshHeldAssets').mockResolvedValue(undefined);
  jest.spyOn(w, 'getAddressesAsync').mockResolvedValue([label + '-address']);
  jest.spyOn(w, 'getBalance').mockReturnValue(1234567890n);
  jest.spyOn(w, 'getHeldAssetsCached').mockReturnValue([
    { name: 'ART#1', type: 'unique', amount: '1' },
    { name: 'ALICE!', type: 'owner', amount: '1' },
    { name: '&GROUP/R02!', type: 'owner', amount: '1' },
    { name: 'COINS', type: 'root', amount: '22.33333333' },
  ]);
  return w;
}
const showWithTheme = async (component: React.ReactElement) => {
  render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
      <ThemeProvider value={BlueDefaultTheme as never}>{component}</ThemeProvider>
    </SafeAreaProvider>,
  );
  await act(async () => {});
};
const show = async () => {
  const accept = jest.fn();
  await showWithTheme(<Setup wallet={account('Alice')} run={fn => fn()} accept={accept} />);
  return accept;
};
const press = (label: string) => fireEvent.press(screen.getByText(label));
const change = (label: string, value: string) => fireEvent.changeText(screen.getByLabelText(label), value);

describe('MultiVault setup', () => {
  it('creates an independent descriptor without an issuer or any burns', async () => {
    const accept = await show();
    press(labels.external);
    press(loc._.continue);
    ['ALICE!', 'BOB!', 'CARL!'].forEach((role, i) => change(labels.role + ' ' + (i + 1), role));
    press(loc._.continue);
    expect(screen.queryByText(labels.admin)).toBeNull();
    press(labels.review);
    expect(await screen.findByText('ALICE! → tAlice')).toBeTruthy();
    expect(screen.getByText(labels.keepCopy)).toBeTruthy();
    press(labels.save);
    expect(accept).not.toHaveBeenCalled();
    press(labels.agree);
    press(labels.save);
    const record = accept.mock.calls[0][0];
    expect(record.formation).toBeUndefined();
    expect(parseVault(record.code).pay).toMatchObject({ roles: ['ALICE!', 'BOB!', 'CARL!'], required: 2 });
  });
  it('keeps the spend quorum separate when administrators are a subset', async () => {
    const accept = await show();
    change(labels.name, 'equipo');
    press(loc._.continue);
    press('+');
    press('+');
    const dests = Array.from({ length: 5 }, (_, i) => getAddressPair('xna-legacy-test', seed, 0, i).external.address);
    dests[0] = getPQAddress('xna-pq-test', seed, 0, 0).address;
    dests.forEach((dest, i) => change('&EQUIPO/R0' + (i + 1) + '!', dest));
    press(loc._.continue);
    fireEvent.press(screen.getAllByText('&EQUIPO/R02!')[0]);
    fireEvent.press(screen.getAllByText('&EQUIPO/R04!')[0]);
    expect(screen.getByText(labels.badThreshold)).toBeTruthy();
    press(labels.review);
    expect(screen.queryByText(labels.agree)).toBeNull();
    fireEvent.press(screen.getAllByText('−')[1]);
    fireEvent.press(screen.getAllByText('−')[1]);
    press(labels.review);
    press(labels.agree);
    press(labels.draft);
    const record = accept.mock.calls[0][0];
    expect(record.formation).toEqual({ destinations: dests, existing: false, txids: [] });
    const v = parseVault(record.code);
    expect(v.pay.required).toBe(3);
    expect(v.admin).toMatchObject({ roles: ['&EQUIPO/R01!', '&EQUIPO/R03!', '&EQUIPO/R05!'], required: 2 });
  });
});

describe('MultiVault entry and personal holdings', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRoute.params = undefined;
    mockStorage.wallets = [];
  });

  it('reveals the root field above the Android keyboard from a partially scrolled form', async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'android');
    const focused = jest.spyOn(TextInput.State, 'currentlyFocusedInput');
    try {
      mockStorage.wallets = [account('Creator')];
      await showWithTheme(<MultiVault />);
      await act(async () => press(labels.create));
      const form = screen.getByTestId('MultiVaultForm');
      const scroll = screen.UNSAFE_getByType(ScrollView).instance;
      const input = screen.UNSAFE_getAllByType(TextInput).find(field => field.props.accessibilityLabel === labels.name)!.instance;
      focused.mockReturnValue(input);
      let height = 750;
      scroll.getNativeScrollRef = () => scroll;
      scroll.measureInWindow = (measure: (x: number, y: number, w: number, h: number) => void) => measure(0, 94, 390, height);
      input.measureInWindow = (measure: (x: number, y: number, w: number, h: number) => void) => measure(16, 634, 358, 48);
      fireEvent.scroll(form, { nativeEvent: { contentOffset: { x: 0, y: 180 } } });
      fireEvent(screen.getByLabelText(labels.name), 'focus');
      act(() => DeviceEventEmitter.emit('keyboardDidShow', { endCoordinates: { screenY: 510, height: 334 } }));
      expect(StyleSheet.flatten(form.props.style).marginBottom).toBe(334);
      height -= 334;
      fireEvent(form, 'layout', { nativeEvent: { layout: { height } } });
      // The input ends at 682. Leave 16 points above the keyboard at 510.
      expect(scroll.scrollTo).toHaveBeenLastCalledWith({ y: 180 + 682 + 16 - 510, animated: true });
      act(() => DeviceEventEmitter.emit('keyboardDidHide'));
      expect(StyleSheet.flatten(form.props.style).marginBottom).toBe(0);
    } finally {
      focused.mockRestore();
      os.restore();
    }
  });

  it.each(['hd', 'pq'] as const)('pins the %s wallet that opened MultiVault and only queries its assets and addresses', async kind => {
    const first = account('First');
    const chosen = account('Second', kind);
    mockStorage.wallets = [first, chosen];
    mockRoute.params = { walletID: chosen.getID() };
    await showWithTheme(<MultiVault />);
    expect(screen.queryByText(labels.account)).toBeNull();
    expect(screen.queryByText('First')).toBeNull();
    expect(screen.getByText('Second')).toBeTruthy();
    expect(screen.getByText(kind === 'pq' ? /^PQ · / : /^HD · /)).toBeTruthy();
    expect(screen.getByText('12.3456789 XNA')).toBeTruthy();
    expect(screen.getByText('&GROUP/R02!')).toBeTruthy();
    press(labels.allAssets);
    expect(screen.getByText('22.33333333')).toBeTruthy();
    await act(async () => press(labels.discover));
    const roles = groupRoles('&GROUP', 3);
    const v = createVault({ root: '&GROUP', roles, payments: 2, admins: roles, required: 3 });
    mockIndexed.mockResolvedValue([{ asset: '&GROUP/R02!' }, { asset: 'OTHER/R01!' }]);
    mockDiscover.mockResolvedValue(v);
    await act(async () => press('&GROUP/R02!'));
    expect(mockIndexed).toHaveBeenCalledWith(['Second-address'], '*');
    expect(mockDiscover).toHaveBeenCalledTimes(1);
    expect(mockDiscover).toHaveBeenCalledWith('&GROUP');
    expect(screen.getByText(v.pay.address)).toBeTruthy();
    await act(async () => press(labels.save));
    expect(chosen.multiVaults?.[0].code).toBe(v.code);
    expect(first.multiVaults).toBeUndefined();
    expect(first.fetchBalance).not.toHaveBeenCalled();
    expect(first.refreshHeldAssets).not.toHaveBeenCalled();
    expect(first.getAddressesAsync).not.toHaveBeenCalled();
  });

  it('never falls back to another wallet when the source is missing or unsupported', async () => {
    const other = account('Other');
    mockStorage.wallets = [other];
    mockRoute.params = { walletID: 'gone' };
    await showWithTheme(<MultiVault />);
    expect(screen.getByText(labels.originMissing)).toBeTruthy();
    expect(screen.queryByText(labels.create)).toBeNull();
    expect(other.fetchBalance).not.toHaveBeenCalled();
    expect(NeuraiHDWallet.forNetwork('mainnet', seed).canUseMultiVault()).toBe(false);
    expect(NeuraiPQWallet.forNetwork('mainnet', seed).canUseMultiVault()).toBe(false);
    expect(NeuraiPQWallet.forNetwork('testnet', seed).canUseMultiVault()).toBe(true);
    expect(new NeuraiHardwareWallet().canUseMultiVault()).toBe(false);
    expect(NeuraiECDSAWallet.forNetwork('testnet', seed).canUseMultiVault()).toBe(true);
  });

  it('only asks when Add wallet has multiple eligible accounts', async () => {
    const first = account('First');
    const second = account('Second');
    mockStorage.wallets = [first, second, NeuraiPQWallet.forNetwork('testnet', seed)];
    await showWithTheme(<MultiVault />);
    expect(screen.getByText(labels.account)).toBeTruthy();
    fireEvent.press(screen.getByText(/^Second · /));
    expect(mockNavigation.push).toHaveBeenCalledWith('MultiVault', { walletID: second.getID() });
    expect(first.fetchBalance).not.toHaveBeenCalled();
    expect(second.fetchBalance).not.toHaveBeenCalled();
  });

  it('keeps cached holdings labelled on failure and updates both on retry', async () => {
    const wallet = account('Retry');
    mockStorage.wallets = [wallet];
    jest.mocked(wallet.refreshHeldAssets).mockRejectedValueOnce(new Error('offline'));
    await showWithTheme(<MultiVault />);
    expect(screen.getByText(labels.lastKnown)).toBeTruthy();
    expect(screen.getByText('12.3456789 XNA')).toBeTruthy();
    jest.mocked(wallet.getBalance).mockReturnValue(200000000n);
    jest.mocked(wallet.getHeldAssetsCached).mockReturnValue([{ name: 'FRESH!', type: 'owner', amount: '1' }]);
    await act(async () => fireEvent.press(screen.getByLabelText(labels.updateBalance)));
    expect(screen.queryByText(labels.lastKnown)).toBeNull();
    expect(screen.getByText('2 XNA')).toBeTruthy();
    expect(screen.getByText('FRESH!')).toBeTruthy();
    expect(screen.queryByText('ALICE!')).toBeNull();
    expect(wallet.fetchBalance).toHaveBeenCalledTimes(2);
    expect(wallet.refreshHeldAssets).toHaveBeenCalledTimes(2);
  });

  it('uses the single eligible wallet directly and respects hidden balances', async () => {
    const wallet = account('Hidden');
    wallet.hideBalance = true;
    mockStorage.wallets = [wallet];
    await showWithTheme(<MultiVault />);
    expect(screen.queryByText(labels.account)).toBeNull();
    expect(screen.getByText('•••• XNA')).toBeTruthy();
    expect(screen.queryByText('12.3456789 XNA')).toBeNull();
    press(labels.allAssets);
    expect(screen.queryByText('22.33333333')).toBeNull();
  });

  it('selects a compatible root and fills only empty external roles with valid owners', async () => {
    await show();
    press('ART#1');
    expect(screen.getByLabelText(labels.name).props.value).toBe('');
    press('ALICE!');
    expect(screen.getByLabelText(labels.name).props.value).toBe('ALICE');
    expect(screen.getByText(labels.cede)).toBeTruthy();
    expect(screen.getByText('ALICE! · ALICE/R01!')).toBeTruthy();
    press(labels.external);
    press(loc._.continue);
    change(labels.role + ' 1', 'BOB!');
    press('ALICE!');
    press('ALICE!');
    expect(screen.getByLabelText(labels.role + ' 1').props.value).toBe('BOB!');
    expect(screen.getByLabelText(labels.role + ' 2').props.value).toBe('ALICE!');
    expect(screen.getByLabelText(labels.role + ' 3').props.value).toBe('');
  });
});
