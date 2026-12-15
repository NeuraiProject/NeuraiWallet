import React from 'react';
import Clipboard from '@react-native-clipboard/clipboard';
import { Alert, DeviceEventEmitter, Linking, Platform, ScrollView, StyleSheet, TextInput } from 'react-native';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react-native';
import dayjs from 'dayjs';
import { ThemeProvider } from '@react-navigation/native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { getAddressPair, getPQAddress } from '@neuraiproject/neurai-key';
import type { TWallet } from '../../class/wallets/types';
import { NeuraiPQWallet } from '../../class/wallets/neurai-pq-wallet';
import { NeuraiHardwareWallet } from '../../class/wallets/neurai-hardware-wallet';
import { NeuraiECDSAWallet } from '../../class/wallets/neurai-ecdsa-wallet';
import { NeuraiHDWallet } from '../../class/wallets/neurai-hd-wallet';
import QRCode from '../../components/QRCode';
import { BlueDarkTheme, BlueDefaultTheme } from '../../components/themes';
import { createVault, groupRoles, parseVault } from '../../blue_modules/neurai/multivault/policy';
import HomeWalletsPanel from '../../components/home/HomeWalletsPanel';
import VaultCards from '../../components/home/VaultCards';
import WalletsAdd from '../../screen/wallets/Add';
import MultiVault from '../../screen/wallets/multivault/MultiVault';
import { useVaultActivity } from '../../hooks/useVaultActivity';
import { Editor, ReviewPanel } from '../../screen/wallets/multivault/Proposals';
import { VaultChat } from '../../screen/wallets/multivault/VaultChat';
import * as ballots from '../../blue_modules/neurai/multivault/ballots';
import { chatParts } from '../../blue_modules/neurai/multivault/chat';
import * as proposals from '../../blue_modules/neurai/multivault/proposals';
import type { Proposal } from '../../blue_modules/neurai/multivault/proposals';
import { Setup } from '../../screen/wallets/multivault/Setup';
import loc from '../../loc';

const mockNavigation = { navigate: jest.fn(), push: jest.fn(), goBack: jest.fn(), closeDrawer: jest.fn() };
const mockRoute: { params?: { walletID: string; vaultID?: string } } = {};
const mockStorage: { wallets: TWallet[]; saveToDisk: jest.Mock } = { wallets: [], saveToDisk: jest.fn() };
const mockIndexed = jest.fn();
const mockDiscover = jest.fn();
const mockLookup = jest.fn();
const mockConfirmed = jest.fn();
const mockPublish = jest.fn();
const mockHeight = jest.fn(async () => 432);
const mockChatMessages: { sender: string; message: string }[] = [];
const mockSend = jest.fn();
const mockSetPolling = jest.fn();
jest.mock('../../hooks/useDePINChat', () => ({
  useDePINChat: () => ({ groupMessages: mockChatMessages, sendMessage: mockSend, setIsPolling: mockSetPolling }),
}));
jest.mock('../../hooks/useDepinChatIdentity', () => () => ({ address: 'my-chat-address' }));
jest.mock('../../hooks/useDepinChatSetup', () => () => ({
  rpc: jest.fn(),
  registered: true,
  serverInfo: { enabled: true, token: '&TEAM', maxmessagesize: 1024 },
  chatAssets: { '&TEAM/VAULT': 1, '&TEAM!': 1, '&TEAMX': 1, '&OTHER': 1 },
}));
jest.mock('../../hooks/useConnectApprovalGate', () => ({ useConnectApprovalGate: () => ({ requireUnlock: async () => true }) }));
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useRoute: () => mockRoute,
  useIsFocused: () => true,
  usePreventRemove: jest.fn(),
}));
jest.mock('../../blue_modules/currency', () => ({
  ...jest.requireActual('../../blue_modules/currency'),
  satoshiToLocalCurrency: () => '$0.00',
}));
jest.mock('@react-navigation/drawer', () => ({ useDrawerStatus: () => 'open' }));
jest.mock('../../hooks/useHomeWallet', () => ({
  useHomeWallet: () => ({ wallet: mockStorage.wallets[0], network: 'testnet', select: jest.fn() }),
}));
jest.mock('../../hooks/context/useSettings', () => ({
  useSettings: () => ({
    selectedBlockExplorer: { url: 'https://mainnet.example' },
    selectedTestnetBlockExplorer: { url: 'https://testnet.example/explorer/' },
  }),
}));
jest.mock('../../hooks/context/useStorage', () => ({ useStorage: () => mockStorage }));
jest.mock('../../hooks/useExtendedNavigation', () => ({ useExtendedNavigation: () => mockNavigation }));
// Native switch implementations are unavailable in the Jest renderer.
jest.mock('react-native/Libraries/Components/Switch/SwitchNativeComponent', () => 'RCTSwitch');
jest.mock('react-native/Libraries/Components/Switch/AndroidSwitchNativeComponent', () => 'AndroidSwitch');
jest.mock('../../hooks/useAppState', () => () => ({ currentAppState: 'active' }));
jest.mock('../../blue_modules/neurai/multivault/chain', () => ({
  ...jest.requireActual('../../blue_modules/neurai/multivault/chain'),
  connectVault: async () => ({
    height: mockHeight,
    confirmed: mockConfirmed,
    publish: mockPublish,
    indexed: mockIndexed,
    discover: mockDiscover,
    lookupRoles: mockLookup,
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
const showWithTheme = async (component: React.ReactElement, theme: typeof BlueDefaultTheme | typeof BlueDarkTheme = BlueDefaultTheme) => {
  render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
      <ThemeProvider value={theme as never}>{component}</ThemeProvider>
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

describe('MultiVault side menu', () => {
  const roles = groupRoles('&TEAM', 3);
  const group = createVault({ root: '&TEAM', roles, payments: 2, admins: roles, required: 3 });
  const external = createVault({ roles: ['ALICE!', 'BOB!', 'CARL!'], payments: 3 });
  const treasury = { code: group.code, label: 'Treasury', proposals: [] };
  const destinations = roles.map((_, i) => getAddressPair('xna-legacy-test', seed, 0, i).external.address);
  const shared = { code: external.code, label: 'MultiVault ' + external.id.slice(0, 6), proposals: [] };
  const drawer = { navigation: mockNavigation } as unknown as React.ComponentProps<typeof HomeWalletsPanel>;

  beforeEach(() => {
    jest.clearAllMocks();
    mockRoute.params = undefined;
    mockStorage.wallets = [];
    mockIndexed.mockResolvedValue([]);
    mockDiscover.mockResolvedValue(group);
    mockLookup.mockResolvedValue({ roles: roles.map((asset, index) => ({ asset, address: destinations[index] })), unavailable: [] });
  });

  it('exposes Add MultiVault alongside import even before changing the network in Add Wallet/Vault', async () => {
    await showWithTheme(<WalletsAdd />);
    expect(screen.getByText(loc.wallets.add_title)).toBeTruthy();
    expect(screen.getByTestId('ImportWallet')).toBeTruthy();
    press(labels.add);
    expect(mockNavigation.navigate).toHaveBeenCalledWith('MultiVault');
  });

  it.each([BlueDefaultTheme, BlueDarkTheme])('separates active wallets, inactive wallets and their vaults (dark = $dark)', async theme => {
    const first = account('First');
    const second = account('Second', 'pq');
    second.multiVaults = [treasury];
    mockStorage.wallets = [first, second];
    await showWithTheme(<HomeWalletsPanel {...drawer} />, theme);
    const style = (id: string) => StyleSheet.flatten(screen.getByTestId(id).props.style);
    const selected = style('HomePanelWallet-First');
    const inactive = style('HomePanelWallet-Second');
    const vault = style('VaultCard-' + group.id);
    expect(selected.borderWidth).toBeGreaterThan(inactive.borderWidth);
    expect(selected.borderColor).not.toBe(inactive.borderColor);
    expect(vault.backgroundColor).not.toBe(inactive.backgroundColor);
    for (const card of [inactive, vault]) {
      expect(card.borderWidth).toBeGreaterThanOrEqual(1);
      expect(card.borderColor).not.toBe(card.backgroundColor);
      expect(card.borderColor).not.toBe(theme.colors.background);
    }
  });

  it('groups the cards under their wallet, queries only payment addresses and opens the exact vault', async () => {
    const first = account('First');
    const second = account('Second', 'pq');
    second.multiVaults = [shared, treasury];
    mockStorage.wallets = [first, second];
    mockIndexed.mockResolvedValue([
      { address: group.pay.address, amount: 125000000n },
      { address: group.pay.address, amount: 75000000n },
    ]);
    await showWithTheme(<HomeWalletsPanel {...drawer} />);
    expect(screen.queryByTestId('Vaults-' + first.getID())).toBeNull();
    const vaults = within(screen.getByTestId('Vaults-' + second.getID()));
    const card = vaults.getByTestId('VaultCard-' + group.id);
    expect(within(card).getByText('&TEAM')).toBeTruthy();
    expect(within(card).getByText('Treasury')).toBeTruthy();
    expect(within(card).getByText('2/3')).toBeTruthy();
    expect(within(card).getByText('2 XNA')).toBeTruthy();
    expect(vaults.getByText('ALICE! · BOB! · CARL!')).toBeTruthy();
    expect(vaults.getByText('3/3')).toBeTruthy();
    expect(vaults.getByText('0 XNA')).toBeTruthy();
    expect(mockIndexed).toHaveBeenCalledTimes(1);
    expect(mockIndexed).toHaveBeenCalledWith([external.pay.address, group.pay.address]);
    expect(second.getAddressesAsync).not.toHaveBeenCalled();
    fireEvent.press(card);
    expect(mockNavigation.navigate).toHaveBeenCalledWith('AddWalletRoot', {
      screen: 'MultiVault',
      params: { walletID: second.getID(), vaultID: group.id },
    });
    expect(screen.getByText(loc.home.add_wallet)).toBeTruthy();
    fireEvent.press(screen.getByTestId('HomePanelAddWallet'));
    expect(mockNavigation.navigate).toHaveBeenCalledWith('AddWalletRoot', { screen: 'AddWallet', params: { initialNetwork: 'testnet' } });
    fireEvent.press(screen.getByTestId('HomePanelNetwork-mainnet'));
    expect(screen.queryByTestId('VaultCard-' + group.id)).toBeNull();
  });

  it('opens the supplied wallet and descriptor directly, even if another wallet has the same descriptor', async () => {
    const first = account('First');
    const second = account('Second', 'pq');
    first.multiVaults = [{ ...treasury, label: 'Other copy' }];
    second.multiVaults = [shared, treasury];
    mockStorage.wallets = [first, second];
    mockRoute.params = { walletID: second.getID(), vaultID: group.id };
    await showWithTheme(<MultiVault />);
    expect(screen.getByText('Treasury')).toBeTruthy();
    expect(screen.getByText(labels.verify)).toBeTruthy();
    fireEvent.press(screen.getByTestId('VaultTab-settings'));
    expect(screen.getByText(labels.watch)).toBeTruthy();
    expect(screen.queryByText(labels.account)).toBeNull();
    expect(screen.queryByText(labels.create)).toBeNull();
    expect(screen.queryByText(labels.home)).toBeNull();
    expect(first.getAddressesAsync).not.toHaveBeenCalled();
    expect(second.getAddressesAsync).toHaveBeenCalled();
    await act(async () => fireEvent(screen.getByTestId('VaultWatchVotes'), 'valueChange', true));
    expect(second.multiVaults[1].watchVotes).toBe(true);
    expect(first.multiVaults[0].watchVotes).toBeUndefined();
    fireEvent.press(screen.getByTestId('SettingsBackButton'));
    expect(mockNavigation.goBack).toHaveBeenCalledTimes(1);
  });

  it('distinguishes payment and admin contracts and copies the original fingerprint', async () => {
    const wallet = account('Alice');
    wallet.multiVaults = [treasury];
    mockStorage.wallets = [wallet];
    mockRoute.params = { walletID: wallet.getID(), vaultID: group.id };
    await showWithTheme(<MultiVault />);
    const header = within(screen.getByTestId('VaultHeader'));
    const rules = within(screen.getByTestId('VaultRules'));
    expect(header.getByText('P2AH · ' + labels.depin)).toBeTruthy();
    expect(header.getByText('2/3')).toBeTruthy();
    expect(header.queryByText(labels.payments)).toBeNull();
    expect(header.getByLabelText(labels.payments + ' 2/3')).toBeTruthy();
    expect(header.queryByText('QR')).toBeNull();
    expect(header.getByLabelText(labels.contractQR)).toBeTruthy();
    expect(rules.getByText(labels.payments)).toBeTruthy();
    expect(screen.queryByTestId('VaultLastTransaction')).toBeNull();
    expect(header.getByText(group.pay.address)).toBeTruthy();
    expect(rules.getByText('3/3')).toBeTruthy();
    expect(rules.getByText(group.admin!.address)).toBeTruthy();
    expect(rules.getByText(labels.unanimous)).toBeTruthy();
    const fingerprint = group.id.slice(0, 24).toUpperCase();
    expect(rules.getByText(fingerprint.match(/.{4}/g)!.join(' '))).toBeTruthy();
    fireEvent.press(screen.getByLabelText(labels.copyFingerprint));
    expect(Clipboard.setString).toHaveBeenCalledWith(fingerprint);
    expect(screen.queryByText(labels.watch)).toBeNull();
    fireEvent.press(screen.getByTestId('VaultTab-proposals'));
    expect(screen.getByText(labels.importProposal)).toBeTruthy();
    expect(screen.getByText(labels.linkChat)).toBeTruthy();
    expect(screen.getByText(labels.refreshVotes)).toBeTruthy();
    expect(screen.queryByText(labels.remove)).toBeNull();
  });

  describe('last vault transaction', () => {
    const txid = '0123456789abcdef'.repeat(4);
    const raw = {
      txid,
      confirmations: 3,
      height: 62525,
      blocktime: 1795790851,
      vin: [{ valueSat: 200000000 }],
      vout: [{ valueSat: 100000000 }, { valueSat: 99727600 }],
    };
    function setup() {
      const wallet = account('Alice');
      wallet.multiVaults = [{ ...treasury, lastTx: txid }];
      mockStorage.wallets = [wallet];
      mockRoute.params = { walletID: wallet.getID(), vaultID: group.id };
      mockHeight.mockResolvedValue(432);
      const rpc = jest.fn();
      const onChainTip = jest.fn((_cb: (height: number) => void) => jest.fn());
      jest.mocked(wallet.getBackend).mockReturnValue({ rpc, onChainTip } as unknown as ReturnType<typeof wallet.getBackend>);
      return { wallet, rpc, onChainTip };
    }
    it('updates from pending to confirmed on a new block and copies the full id', async () => {
      const { rpc, onChainTip } = setup();
      rpc.mockResolvedValueOnce({ txid, confirmations: 0, vin: [{}], vout: [] }).mockResolvedValue(raw);
      await showWithTheme(<MultiVault />);
      const card = within(screen.getByTestId('VaultLastTransaction'));
      expect(card.getByText(loc.transactions.status_pending)).toBeTruthy();
      expect(card.queryByText(loc.transactions.details_fee)).toBeNull();
      expect(rpc).toHaveBeenCalledWith('getrawtransaction', [txid, true]);
      expect(onChainTip).toHaveBeenCalledTimes(1);
      await act(async () => onChainTip.mock.calls[0][0](62527));
      expect(card.getByText(String(loc.formatString(loc.transactions.status_confirmed, { count: '3' })))).toBeTruthy();
      expect(card.getByText(dayjs.unix(raw.blocktime).format('LLL'))).toBeTruthy();
      expect(card.getByText(raw.height.toLocaleString())).toBeTruthy();
      expect(card.getByText('0.002724 XNA')).toBeTruthy();
      fireEvent.press(card.getByTestId('VaultCopyTransaction'));
      expect(Clipboard.setString).toHaveBeenCalledWith(txid);
      expect(card.getByText(loc.transactions.txid_copied)).toBeTruthy();
    });
    it.each(['offline', 'different txid'])(
      'keeps the correct testnet link and voting inbox when details are unavailable (%s)',
      async failure => {
        const { rpc } = setup();
        if (failure === 'offline') rpc.mockRejectedValue(new Error('offline'));
        else rpc.mockResolvedValue({ ...raw, txid: 'f'.repeat(64) });
        const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
        try {
          await showWithTheme(<MultiVault />, BlueDarkTheme);
          expect(screen.getByText(loc.transactions.details_unavailable)).toBeTruthy();
          expect(screen.queryByText('0.002724 XNA')).toBeNull();
          expect(screen.getByText(txid)).toBeTruthy();
          expect(open).not.toHaveBeenCalled();
          fireEvent.press(screen.getByTestId('VaultOpenExplorer'));
          expect(open).toHaveBeenCalledWith('https://testnet.example/explorer/tx/' + txid);
          fireEvent.press(screen.getByTestId('VaultTab-proposals'));
          expect(screen.getByText(labels.height + ' · 432')).toBeTruthy();
          expect(screen.queryByText(labels.scanFailed)).toBeNull();
        } finally {
          open.mockRestore();
        }
      },
    );
    it('shows the last completed issuance while keeping hidden values private', async () => {
      const { wallet, rpc } = setup();
      wallet.hideBalance = true;
      wallet.multiVaults = [{ ...treasury, formation: { existing: false, txids: [txid], destinations } }];
      rpc.mockResolvedValue({ ...raw, confirmations: 1 });
      await showWithTheme(<MultiVault />, BlueDarkTheme);
      const card = within(screen.getByTestId('VaultLastTransaction'));
      expect(card.getByText(loc.transactions.status_confirmed_one)).toBeTruthy();
      expect(card.getByText('•••• XNA')).toBeTruthy();
      expect(card.queryByText('0.002724 XNA')).toBeNull();
      expect(wallet.getAddressesAsync).not.toHaveBeenCalled();
    });
  });

  it('identifies a shared administration address and keeps confirmed balances private', async () => {
    const wallet = account('Private');
    const members = groupRoles('TEAM', 3);
    const v = createVault({ root: 'TEAM', roles: members, payments: 2, admins: members, required: 2 });
    wallet.hideBalance = true;
    wallet.multiVaults = [{ ...treasury, code: v.code }];
    mockStorage.wallets = [wallet];
    mockRoute.params = { walletID: wallet.getID(), vaultID: v.id };
    mockDiscover.mockResolvedValue(v);
    mockLookup.mockResolvedValue({ roles: members.map((asset, index) => ({ asset, address: destinations[index] })), unavailable: [] });
    mockIndexed.mockResolvedValueOnce([{ amount: 500000000n }]);
    await showWithTheme(<MultiVault />);
    expect(screen.getByText('P2AH · ' + labels.standard)).toBeTruthy();
    expect(screen.getByText(labels.sameAddress)).toBeTruthy();
    expect(screen.queryByText(labels.adminAddress)).toBeNull();
    await act(async () => press(labels.verify));
    expect(screen.getByText('•••• XNA')).toBeTruthy();
    expect(screen.queryByText('5 XNA')).toBeNull();
    press(labels.agree);
    expect(screen.getByText(labels.receive)).toBeTruthy();
    expect(screen.queryByText(labels.fundReserve)).toBeNull();
  });

  it('omits administration for independent owners', async () => {
    const wallet = account('Independent');
    wallet.multiVaults = [shared];
    mockStorage.wallets = [wallet];
    mockRoute.params = { walletID: wallet.getID(), vaultID: external.id };
    await showWithTheme(<MultiVault />);
    expect(screen.getByText('P2AH · ' + labels.external)).toBeTruthy();
    expect(screen.getByText(external.pay.roles.join(' · '))).toBeTruthy();
    expect(screen.queryByText(labels.admin)).toBeNull();
    expect(screen.queryByText(labels.adminAddress)).toBeNull();
  });

  it.each(['overview', 'proposals', 'settings'])('opens a real address QR on the first tap from %s without a network lookup', async tab => {
    const wallet = account('Alice');
    wallet.multiVaults = [treasury];
    mockStorage.wallets = [wallet];
    mockRoute.params = { walletID: wallet.getID(), vaultID: group.id };
    await showWithTheme(<MultiVault />);
    fireEvent.press(screen.getByTestId('VaultTab-' + tab));
    jest
      .mocked(wallet.getBackend)
      .mockClear()
      .mockImplementation(() => {
        throw new Error('offline');
      });
    fireEvent.press(screen.getByTestId('VaultPaymentQR'));
    expect(screen.getByText(labels.addressOnly)).toBeTruthy();
    expect(screen.UNSAFE_getByType(QRCode).props.value).toBe(group.pay.address);
    expect(screen.getByTestId('qr-logo-image', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByTestId('qr-modules', { includeHiddenElements: true }).props.d).toBeTruthy();
    expect(wallet.getBackend).not.toHaveBeenCalled();
    expect(mockLookup).not.toHaveBeenCalled();
    expect(mockIndexed).not.toHaveBeenCalled();
    fireEvent.press(screen.getByTestId('VaultCopyAddress'));
    expect(Clipboard.setString).toHaveBeenCalledWith(group.pay.address);
    fireEvent.press(screen.getByTestId('VaultAddressClose'));
    expect(screen.queryByTestId('VaultAddressModal')).toBeNull();
    expect(screen.getByTestId('VaultTab-' + tab).props.accessibilityState.selected).toBe(true);
    fireEvent.press(screen.getByTestId('VaultPaymentQR'));
    fireEvent(screen.getByTestId('VaultAddressModal'), 'requestClose');
    expect(screen.queryByTestId('VaultAddressModal')).toBeNull();
    expect(mockNavigation.goBack).not.toHaveBeenCalled();
  });

  describe('payment request from the vault overview', () => {
    afterEach(() => jest.restoreAllMocks());

    it.each(['approve', 'announce'] as const)('reviews and publishes a single %s transaction, then explains the next step', async kind => {
      const wallet = account('Alice');
      wallet.multiVaults = [treasury];
      mockStorage.wallets = [wallet];
      mockRoute.params = { walletID: wallet.getID(), vaultID: group.id };
      jest.spyOn(wallet, 'weOwnAddress').mockImplementation(address => address === destinations[0]);
      const plan: ballots.Ballot = {
        vault: group.id,
        hash: 'd'.repeat(64),
        roles,
        open: true,
        T: 576,
        points: [],
        action: { kind: 'payment', to: destinations[2], amount: '100000000' },
      };
      const review = {
        plan,
        rule: group.pay,
        voters: roles.map((asset, i) => ({ coin: { asset }, holder: destinations[i] })),
        unavailable: [],
        nextHolders: [],
        assetInput: 0n,
        burn: 0n,
        tx: { fee: 100n, change: 10000n },
      } as unknown as ballots.BallotReview;
      const create = jest.spyOn(ballots, 'createBallot').mockResolvedValue(review);
      const inspect = jest.spyOn(ballots, 'inspectBallot').mockResolvedValue(review);
      const prepare = jest.spyOn(ballots, 'prepareVote').mockImplementation(
        async (_chain, _v, _wallet, intent) =>
          ({
            intent,
            holder: destinations[0],
            destination: intent.kind === 'announce' ? destinations[0] : 'lock-address',
            nextHolders: [],
            change: destinations[0],
            tx: { fee: 125n, change: 1000n },
          }) as unknown as ballots.VoteReview,
      );
      const sign = jest
        .spyOn(ballots, 'signVote')
        .mockResolvedValue({ hex: 'signed', txid: 'c'.repeat(64) } as Awaited<ReturnType<typeof ballots.signVote>>);
      mockPublish.mockResolvedValue('c'.repeat(64));
      await showWithTheme(<MultiVault />);
      await act(async () => press(labels.pay));
      expect(mockLookup).toHaveBeenCalledWith(group);
      change(labels.to, destinations[2]);
      change(labels.amount + ' · XNA', '1');
      press(labels.onChain);
      await act(async () => press(kind === 'approve' ? labels.reviewVote : labels.reviewOnly));
      expect(create).toHaveBeenCalledWith(expect.anything(), group, plan.action, 144);
      expect(prepare).toHaveBeenCalledWith(expect.anything(), group, wallet, { kind, role: roles[0], plan });
      const submit = () => fireEvent.press(screen.getByTestId('VaultPublicSubmit'));
      submit();
      expect(sign).not.toHaveBeenCalled();
      expect(mockPublish).not.toHaveBeenCalled();
      expect(screen.getByText(kind === 'approve' ? labels.lockWarning : labels.noVoteYet)).toBeTruthy();
      press(labels.confirmPublic);
      await act(async () => {
        submit();
      });
      expect(sign).toHaveBeenCalledTimes(1);
      expect(mockPublish).toHaveBeenCalledWith('signed');
      expect(screen.getByText(kind === 'approve' ? labels.voteIncluded : labels.announceSent)).toBeTruthy();
      if (kind === 'announce') {
        expect(screen.getByText(labels.askLater)).toBeTruthy();
        mockConfirmed.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        await act(async () => press(labels.reviewMine));
        expect(mockConfirmed).toHaveBeenCalledWith('c'.repeat(64));
        expect(screen.getByText(labels.waitingAnnouncement)).toBeTruthy();
        expect(prepare).toHaveBeenCalledTimes(1);
        await act(async () => press(labels.reviewMine));
        expect(inspect).toHaveBeenCalledWith(expect.anything(), group, plan);
        expect(prepare).toHaveBeenLastCalledWith(expect.anything(), group, wallet, { kind: 'approve', role: roles[0], plan });
        expect(within(screen.getByTestId('VaultPublicSubmit')).getByText(labels.approveVote)).toBeTruthy();
        submit();
        expect(sign).toHaveBeenCalledTimes(1);
      } else {
        expect(screen.queryByText(labels.reviewMine)).toBeNull();
        expect(screen.getByText(labels.votePending)).toBeTruthy();
        const quorum = roles.slice(0, 2).map((role, i) => ({ role, plan, back: destinations[i] }));
        jest.spyOn(ballots, 'scanBallots').mockResolvedValue({
          height: 434,
          pending: [plan],
          votes: quorum,
          index: true,
          partial: false,
        } as ballots.BallotInbox);
        await act(async () => press(labels.refreshVotes));
        expect(screen.getByText(labels.voteRecorded)).toBeTruthy();
        expect(screen.getByText(labels.reviewExecution)).toBeTruthy();
        expect(screen.queryByText(labels.reviewMine)).toBeNull();
        press(labels.later);
        expect(screen.queryByText(labels.voteRecorded)).toBeNull();
      }
      expect(mockPublish).toHaveBeenCalledTimes(1);
    });
  });

  it('checks roles before displaying a payment QR and separates reserve and descriptor QR payloads', async () => {
    const wallet = account('Alice');
    wallet.multiVaults = [treasury];
    mockStorage.wallets = [wallet];
    mockRoute.params = { walletID: wallet.getID(), vaultID: group.id };
    await showWithTheme(<MultiVault />);
    await act(async () => press(labels.verify));
    expect(mockLookup).toHaveBeenCalledWith(group);
    expect(screen.queryByText(labels.receive)).toBeNull();
    press(labels.agree);
    press(labels.receive);
    expect(screen.UNSAFE_getByType(QRCode).props.value).toBe('xna:' + group.pay.address);
    expect(screen.getByTestId('qr-logo-image', { includeHiddenElements: true })).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('SettingsBackButton')));
    expect(mockNavigation.goBack).not.toHaveBeenCalled();
    press(labels.fundReserve);
    expect(screen.UNSAFE_getByType(QRCode).props.value).toBe('xna:' + group.admin!.address);
    expect(screen.getByTestId('qr-logo-image', { includeHiddenElements: true })).toBeTruthy();
    await act(async () => press(labels.returnVault));
    fireEvent.press(screen.getByTestId('VaultTab-settings'));
    press(labels.shareVault);
    expect(screen.UNSAFE_getByType(QRCode).props.value).toBe(group.code);
    expect(screen.queryByTestId('qr-logo-image', { includeHiddenElements: true })).toBeNull();
    await act(async () => press(labels.returnVault));
    expect(screen.getByText(labels.watch)).toBeTruthy();
  });

  it.each(['missing', 'moved'])('withholds the QR when the check reports %s roles or root', async problem => {
    const wallet = account('Alice');
    wallet.multiVaults = [treasury];
    mockStorage.wallets = [wallet];
    mockRoute.params = { walletID: wallet.getID(), vaultID: group.id };
    if (problem === 'moved') mockDiscover.mockResolvedValueOnce(external);
    else mockLookup.mockResolvedValueOnce({ roles: [], unavailable: [roles[0]] });
    await showWithTheme(<MultiVault />);
    await act(async () => press(labels.verify));
    fireEvent.press(screen.getByTestId('VaultPaymentQR'));
    const modal = within(screen.getByTestId('VaultAddressModal'));
    expect(modal.getByText(problem === 'moved' ? labels.moved : labels.unavailable)).toBeTruthy();
    expect(screen.queryByTestId('XnaAddressQRCode', { includeHiddenElements: true })).toBeNull();
    fireEvent.press(screen.getByTestId('VaultAddressClose'));
    press(labels.agree);
    expect(screen.queryByText(labels.receive)).toBeNull();
    await act(async () => press(labels.refresh));
    expect(screen.queryByText(labels.receive)).toBeNull();
    fireEvent.press(screen.getByTestId('VaultPaymentQR'));
    expect(screen.getByText(labels.addressOnly)).toBeTruthy();
  });

  it('removes just this copy and returns to the side menu once the change is saved', async () => {
    const wallet = account('First');
    wallet.multiVaults = [shared, treasury];
    mockStorage.wallets = [wallet];
    mockRoute.params = { walletID: wallet.getID(), vaultID: group.id };
    const dialog = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      await showWithTheme(<MultiVault />);
      fireEvent.press(screen.getByTestId('VaultTab-settings'));
      press(labels.remove);
      const confirm = dialog.mock.calls[0][2]?.find(button => button.style === 'destructive');
      await act(async () => {
        confirm!.onPress!();
      });
      expect(wallet.multiVaults).toEqual([shared]);
      expect(mockStorage.saveToDisk).toHaveBeenCalledTimes(1);
      expect(mockNavigation.goBack).toHaveBeenCalledTimes(1);
    } finally {
      dialog.mockRestore();
    }
  });

  it('does not open a different vault or the setup screen for a stale card', async () => {
    const wallet = account('First');
    wallet.multiVaults = [shared];
    mockStorage.wallets = [wallet];
    mockRoute.params = { walletID: wallet.getID(), vaultID: group.id };
    await showWithTheme(<MultiVault />);
    expect(screen.getByText(labels.vaultMissing)).toBeTruthy();
    expect(screen.queryByText(labels.create)).toBeNull();
    expect(wallet.getBackend).not.toHaveBeenCalled();
  });

  it('keeps hidden balances private, distinguishes unfinished issuance and tolerates a broken record', async () => {
    const wallet = account('Private');
    wallet.hideBalance = true;
    wallet.multiVaults = [
      { ...treasury, formation: { existing: false, txids: [], destinations } },
      { ...shared, code: 'damaged' },
      { ...treasury, formation: { existing: false, txids: [], destinations: ['bad', 'address', 'data'] } },
      shared,
    ];
    await showWithTheme(<VaultCards wallet={wallet} active />);
    expect(screen.getByText('•••• XNA')).toBeTruthy();
    expect(screen.getByText(labels.pending)).toBeTruthy();
    expect(screen.getByText(labels.vaultMissing)).toBeTruthy();
    expect(wallet.getBackend).not.toHaveBeenCalled();
  });

  it('resumes issuance from a draft card without prompting for another wallet', async () => {
    const wallet = account('Creator');
    wallet.multiVaults = [{ ...treasury, formation: { existing: false, txids: [], destinations } }];
    mockStorage.wallets = [account('Other'), wallet];
    mockRoute.params = { walletID: wallet.getID(), vaultID: group.id };
    await showWithTheme(<MultiVault />);
    expect(screen.getByText(labels.stages)).toBeTruthy();
    expect(screen.queryByTestId('VaultPaymentQR')).toBeNull();
    expect(screen.queryByText(labels.create)).toBeNull();
    expect(screen.queryByText(labels.account)).toBeNull();
    expect(wallet.getBackend).not.toHaveBeenCalled();
  });

  it('shows pending and recoverable votes only on the card with alerts enabled', async () => {
    const wallet = account('Voter');
    wallet.multiVaults = [shared, { ...treasury, watchVotes: true }];
    jest.spyOn(wallet, 'weOwnAddress').mockImplementation(address => address === 'mine');
    const scan = jest.spyOn(ballots, 'scanBallots').mockResolvedValue({
      height: 100,
      pending: [{}],
      votes: [
        { back: 'mine', plan: { T: 100 } },
        { back: 'other', plan: { T: 100 } },
        { back: 'mine', plan: { T: 101 } },
      ],
    } as ballots.BallotInbox);
    try {
      await showWithTheme(<VaultCards wallet={wallet} active />);
      expect(scan).toHaveBeenCalledTimes(1);
      expect(scan.mock.calls[0][1].id).toBe(group.id);
      expect(within(screen.getByTestId('VaultCard-' + group.id)).getByText(labels.alerts + ' · 2')).toBeTruthy();
      expect(within(screen.getByTestId('VaultCard-' + external.id)).getByText('MultiVault')).toBeTruthy();
    } finally {
      scan.mockRestore();
    }
  });

  it('deduplicates payment addresses, refreshes on blocks and stops when the drawer closes', async () => {
    const wallet = account('Refresh');
    const unsubscribe = jest.fn();
    const onChainTip = jest.fn((_cb: (height: number) => void) => unsubscribe);
    jest.mocked(wallet.getBackend).mockReturnValue({ onChainTip } as unknown as ReturnType<typeof wallet.getBackend>);
    const pay = group.pay.address;
    mockIndexed.mockResolvedValueOnce([{ address: pay, amount: 100000000n }]);
    const { result, rerender } = renderHook((enabled: boolean) => useVaultActivity(wallet, { enabled, addresses: [pay, pay] }), {
      initialProps: false,
    });
    expect(wallet.getBackend).not.toHaveBeenCalled();
    rerender(true);
    await waitFor(() => expect(result.current.balances?.get(pay)).toBe(100000000n));
    expect(mockIndexed).toHaveBeenCalledWith([pay]);
    await act(async () => onChainTip.mock.calls[0][0](440));
    expect(result.current.balances?.get(pay)).toBe(0n);
    rerender(false);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    await act(async () => onChainTip.mock.calls[0][0](441));
    expect(mockIndexed).toHaveBeenCalledTimes(2);
    expect(wallet.getAddressesAsync).not.toHaveBeenCalled();
  });

  it('shows an unavailable balance instead of zero when the service fails', async () => {
    const wallet = account('Offline');
    wallet.multiVaults = [treasury];
    mockIndexed.mockRejectedValueOnce(new Error('offline'));
    await showWithTheme(<VaultCards wallet={wallet} active />);
    expect(screen.getByText('— XNA')).toBeTruthy();
    expect(screen.queryByText('0 XNA')).toBeNull();
  });
});

describe('MultiVault coordination', () => {
  const owners = ['ALICE!', 'BOB!'];
  const v = createVault({ roles: owners, payments: 2 });
  const dest = getAddressPair('xna-legacy-test', seed, 0, 3).external.address;
  const action = { kind: 'payment', to: dest, amount: '100000000' } as const;
  const proposal: Proposal = {
    vault: v.id,
    action,
    points: [1, 2, 3].map(i => ({ vout: 0, txid: String(i).repeat(64) })),
    txid: 'f'.repeat(64),
    signatures: [null, null],
  };
  it('only watches enabled drawer alerts, refreshes them on a block and unsubscribes', async () => {
    const wallet = account('Alert');
    const backend = jest.fn();
    const unsubscribe = jest.fn();
    const onChainTip = jest.fn((_cb: (height: number) => void) => unsubscribe);
    const stored = { label: 'Watch', code: v.code, proposals: [], watchVotes: false };
    wallet.multiVaults = [stored];
    jest
      .mocked(wallet.getBackend)
      .mockReturnValue(Object.assign(backend, { onChainTip }) as unknown as ReturnType<typeof wallet.getBackend>);
    const { rerender, result, unmount } = renderHook((enabled: boolean) => useVaultActivity(wallet, { enabled }), { initialProps: true });
    expect(onChainTip).not.toHaveBeenCalled();
    mockHeight.mockResolvedValueOnce(432);
    wallet.multiVaults = [{ ...stored, watchVotes: true }];
    rerender(true);
    await waitFor(() => expect(result.current.results.get(v.code)?.height).toBe(432));
    mockHeight.mockResolvedValueOnce(433);
    await act(async () => onChainTip.mock.calls[0][0](433));
    expect(result.current.results.get(v.code)?.height).toBe(433);
    rerender(false);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    unmount();
  });
  function editorAccount() {
    const wallet = account('Alice');
    jest.spyOn(wallet, 'weOwnAddress').mockImplementation(address => address === 'wallet-address');
    const role = { address: 'wallet-address', asset: 'ALICE!', amount: 100000000n, txid: 'f'.repeat(64), vout: 0, previousTx: '' };
    return { wallet, role };
  }
  it('lets a 2 of 3 payment reach review without picking either signer in both modes', async () => {
    const accept = jest.fn();
    const group = createVault({ roles: [...owners, 'CARL!'], payments: 2 });
    const { wallet, role } = editorAccount();
    const snapshot = { roles: [role], unavailable: ['BOB!'], assets: {}, funds: 200000000n, rootMatches: true };
    await showWithTheme(<Editor wallet={wallet} run={fn => fn()} v={group} kind="payment" state={snapshot} accept={accept} />);
    expect(screen.getByText(labels.requiredApprovals + ' · 2 / 3')).toBeTruthy();
    expect(screen.getByText(labels.anyJoint)).toBeTruthy();
    change(labels.to, dest);
    change(labels.amount + ' · XNA', '1');
    press(labels.review);
    expect(accept).toHaveBeenLastCalledWith(action, undefined);
    press(labels.onChain);
    expect(screen.getByText(labels.anyVote)).toBeTruthy();
    expect(screen.getByText(labels.askVote)).toBeTruthy();
    press(labels.reviewVote);
    expect(accept).toHaveBeenLastCalledWith(action, { kind: 'approve', role: 'ALICE!', blocks: 144 });
    press(labels.reviewOnly);
    expect(accept).toHaveBeenLastCalledWith(action, { kind: 'announce', role: 'ALICE!', blocks: 144 });
  });
  it.each([0, 2])('only offers eligible local roles for a public request with %i local roles', async count => {
    const { wallet, role } = editorAccount();
    jest.mocked(wallet.weOwnAddress).mockImplementation(address => address.startsWith('mine'));
    const snapshot = {
      roles: owners.map((asset, i) => ({ ...role, asset, address: (i < count ? 'mine' : 'other') + i })),
      unavailable: [],
      assets: {},
      funds: 200000000n,
      rootMatches: true,
    };
    const accept = jest.fn();
    await showWithTheme(<Editor wallet={wallet} run={fn => fn()} v={v} kind="payment" state={snapshot} accept={accept} />);
    change(labels.to, dest);
    change(labels.amount + ' · XNA', '1');
    press(labels.onChain);
    if (!count) {
      expect(screen.getByText(labels.noPublicRole)).toBeTruthy();
      expect(screen.queryByText(labels.reviewVote)).toBeNull();
      press(labels.direct);
      press(labels.review);
      expect(accept).toHaveBeenLastCalledWith(action, undefined);
    } else {
      press(labels.reviewVote);
      expect(accept).not.toHaveBeenCalled();
      press(owners[1]);
      press(labels.reviewVote);
      expect(accept).toHaveBeenLastCalledWith(action, { kind: 'approve', role: owners[1], blocks: 144 });
    }
  });

  it.each([0, 1, 2])('keeps %i availability responses separate from the final signature and broadcast controls', async count => {
    const wallet = account('Responder');
    const group = createVault({ roles: [...owners, 'CARL!'], payments: 2 });
    const participants = group.pay.roles.map((asset, i) => ({
      asset,
      txid: String(i).repeat(64),
      vout: 0,
      amount: 100000000n,
      previousTx: '',
      address: 'holder-' + i,
    }));
    jest.spyOn(wallet, 'weOwnAddress').mockImplementation(address => address === 'holder-2');
    const availability = participants.map(({ txid, vout }, i) => (i < count ? { point: { txid, vout }, signature: 'reply' } : null));
    const p = { ...proposal, vault: group.id, signatures: [], availability };
    const review = {
      p,
      participants,
      rule: group.pay,
      shared: [],
      psbt: '',
      assetInput: 0n,
      fee: 10000n,
      change: 0n,
      burn: 0n,
      offset: 1,
      nextHolders: [],
    };
    const record = { label: 'Group', code: group.code, proposals: count ? [p] : [] };
    const run = jest.fn();
    const keep = jest.fn();
    await showWithTheme(
      <ReviewPanel
        v={group}
        review={review}
        record={record}
        wallet={wallet}
        signers={[wallet]}
        run={run}
        open={jest.fn()}
        keep={keep}
        done={jest.fn()}
      />,
    );
    expect(screen.getByText(labels.available + ' · ' + count + ' / 2')).toBeTruthy();
    expect(screen.queryByText(labels.send)).toBeNull();
    expect(screen.queryByText(labels.sign)).toBeNull();
    if (count === 0) {
      expect(screen.getByText(labels.askAvailable)).toBeTruthy();
      expect(screen.getByText(labels.saveOnly)).toBeTruthy();
      press(labels.saveOffer);
      expect(run).not.toHaveBeenCalled();
      press(labels.confirmAvailable);
      press(labels.saveOffer);
      const replied = { ...p, availability: [null, null, { point: proposal.points[2], signature: 'reply' }] };
      const offer = jest.spyOn(proposals, 'offerToSign').mockResolvedValue(replied);
      try {
        await act(async () => {
          await run.mock.calls[0][0]();
        });
        expect(offer).toHaveBeenCalledTimes(1);
        expect(keep).toHaveBeenCalledWith(replied);
      } finally {
        offer.mockRestore();
      }
    } else if (count === 1) {
      expect(screen.queryByText(labels.prepareJoint)).toBeNull();
      press(labels.offer);
      expect(run).not.toHaveBeenCalled();
      press(labels.confirmAvailable);
      press(labels.offer);
    } else {
      expect(screen.queryByText(labels.offer)).toBeNull();
      press(labels.prepareJoint);
    }
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('keeps joint signing as the default and explicitly selects a public expiry', async () => {
    const accept = jest.fn();
    const { wallet, role } = editorAccount();
    const snapshot = { roles: [role], unavailable: [], assets: {}, funds: 200000000n, rootMatches: true };
    await showWithTheme(<Editor wallet={wallet} run={fn => fn()} v={v} kind="payment" state={snapshot} accept={accept} />);
    change(labels.to, dest);
    change(labels.amount + ' · XNA', '1');
    press(labels.review);
    expect(accept).toHaveBeenLastCalledWith(action, undefined);
    press(labels.onChain);
    expect(screen.getByText(labels.publicWarning)).toBeTruthy();
    change(labels.voteBlocks, '1500');
    press(labels.reviewVote);
    press(labels.reviewOnly);
    expect(accept).toHaveBeenCalledTimes(1);
    change(labels.voteBlocks, '72');
    press(labels.reviewVote);
    expect(accept).toHaveBeenLastCalledWith(action, { kind: 'approve', role: 'ALICE!', blocks: 72 });
  });
  it('only links a group served by the verified pool at the wallet chat address', async () => {
    const save = jest.fn();
    const record = { label: 'Test', code: v.code, proposals: [] };
    await showWithTheme(<VaultChat v={v} wallet={account('Alice')} record={record} run={fn => fn()} save={save} open={jest.fn()} />);
    press(labels.linkChat);
    expect(screen.queryByText('&OTHER')).toBeNull();
    expect(screen.queryByText('&TEAMX')).toBeNull();
    expect(screen.queryByText('&TEAM!')).toBeNull();
    await act(async () => press('&TEAM/VAULT'));
    expect(save).toHaveBeenCalledWith({ ...record, chatToken: '&TEAM/VAULT' });
    expect(mockSend).not.toHaveBeenCalled();
  });
  it('prompts the author about a missing signature after a DePIN send', async () => {
    const { wallet, role } = editorAccount();
    const review = { p: proposal, participants: [role], rule: v.pay, nextHolders: [] } as unknown as proposals.Review;
    const record = { label: 'Team', code: v.code, proposals: [proposal], chatToken: '&TEAM/VAULT' };
    const recheck = jest.spyOn(proposals, 'recheck').mockResolvedValue(review);
    const sign = jest.spyOn(proposals, 'signProposal');
    mockSend.mockClear();
    try {
      await showWithTheme(
        <VaultChat v={v} wallet={wallet} record={record} run={fn => fn()} review={review} save={jest.fn()} open={jest.fn()} />,
      );
      press(labels.confirmChat + ' · ' + record.chatToken);
      await act(async () => press(labels.shareChat));
      expect(mockSend).toHaveBeenCalled();
      expect(screen.getByText(labels.chatUnsigned)).toBeTruthy();
      expect(sign).not.toHaveBeenCalled();
    } finally {
      recheck.mockRestore();
      sign.mockRestore();
      mockSend.mockClear();
    }
  });

  it('shows received messages for review without automatically saving, signing or broadcasting', async () => {
    const open = jest.fn();
    const save = jest.fn();
    const record = { label: 'Test', code: v.code, proposals: [], chatToken: '&TEAM/VAULT' };
    mockChatMessages.push(...chatParts(v, proposal, 512).map(message => ({ message, sender: dest })));
    await showWithTheme(<VaultChat v={v} wallet={account('Bob')} record={record} run={fn => fn()} save={save} open={open} />);
    expect(mockSetPolling).toHaveBeenCalledWith(true);
    expect(open).not.toHaveBeenCalled();
    await act(async () => fireEvent.press(screen.getByText(/fffffffff/)));
    expect(open).toHaveBeenCalledWith(proposal);
    expect(save).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
  });
});
