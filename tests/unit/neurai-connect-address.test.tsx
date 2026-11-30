// The address a Neurai Connect approval answers with: the wallet's first one,
// or the one the user picks from the sheet, and never one of another wallet.

import React from 'react';
import { act, fireEvent, render as renderPlain, renderHook, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@react-navigation/native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { verifyMessage } from '@neuraiproject/neurai-message';
import { signConnectMessage } from '../../blue_modules/neurai/connect/signer';
import { NeuraiECDSAWallet } from '../../class/wallets/neurai-ecdsa-wallet';
import { NeuraiHDWallet } from '../../class/wallets/neurai-hd-wallet';
import { NeuraiHardwareWallet } from '../../class/wallets/neurai-hardware-wallet';
import { NeuraiPQWallet } from '../../class/wallets/neurai-pq-wallet';
import { ConnectAddressPicker } from '../../components/ConnectAddressPicker';
import { BlueDefaultTheme } from '../../components/themes';
import { useConnectAddress } from '../../hooks/useConnectAddress';
import loc from '../../loc';
import { asConnectWallet, type ConnectWallet } from '../../screen/connect/logic';

const mockSettings = { isPQAddressReuseEnabled: true };
jest.mock('../../hooks/context/useSettings', () => ({ useSettings: () => mockSettings }));

const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const SAFE_AREA = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } };
const settle = () => act(async () => new Promise(resolve => setTimeout(resolve, 150)));

/** A wallet whose connect address resolves when the test says so. */
const pendingWallet = (id: string) => {
  let resolve: (address: string) => void = () => {};
  const promise = new Promise<string>(_resolve => {
    resolve = _resolve;
  });
  const wallet = { type: 'NeuraiHD', walletKind: 'legacy', getID: () => id, getConnectAddressAsync: () => promise };
  return { wallet: wallet as unknown as ConnectWallet, resolve };
};

beforeEach(() => {
  mockSettings.isPQAddressReuseEnabled = true;
});

describe('useConnectAddress', () => {
  it('has no address while another wallet resolves, instead of the previous wallet’s', async () => {
    const a = pendingWallet('a');
    const b = pendingWallet('b');
    const { result, rerender } = renderHook(({ wallet }: { wallet: ConnectWallet }) => useConnectAddress(wallet), {
      initialProps: { wallet: a.wallet },
    });
    expect(result.current).toMatchObject({ address: undefined, resolving: true });
    await act(async () => a.resolve('tAddressOfA'));
    expect(result.current).toMatchObject({ address: 'tAddressOfA', resolving: false });

    rerender({ wallet: b.wallet });
    expect(result.current).toMatchObject({ address: undefined, resolving: true });
    await act(async () => b.resolve('tAddressOfB'));
    expect(result.current).toMatchObject({ address: 'tAddressOfB', resolving: false });
  });

  it('keeps what was picked with its wallet', async () => {
    const a = pendingWallet('a');
    const b = pendingWallet('b');
    const { result, rerender } = renderHook(({ wallet }: { wallet: ConnectWallet }) => useConnectAddress(wallet), {
      initialProps: { wallet: a.wallet },
    });
    await act(async () => a.resolve('tA0'));
    await act(async () => b.resolve('tB0'));
    act(() => result.current.pick({ address: 'tA3', index: 3, change: false }));
    expect(result.current).toMatchObject({ address: 'tA3', pickedIndex: 3 });

    rerender({ wallet: b.wallet });
    await settle();
    expect(result.current).toMatchObject({ address: 'tB0', pickedIndex: undefined });

    rerender({ wallet: a.wallet });
    await settle();
    expect(result.current).toMatchObject({ address: 'tA3', pickedIndex: 3 });
    // Back to the first address: it is the main one again.
    act(() => result.current.pick({ address: 'tA0', index: 0, change: false }));
    expect(result.current).toMatchObject({ address: 'tA0', pickedIndex: undefined });
  });

  it('has no address, and stops waiting, when the wallet cannot resolve one', async () => {
    const wallet = {
      type: 'NeuraiHD',
      walletKind: 'legacy',
      getID: () => 'x',
      getConnectAddressAsync: async () => Promise.reject(new Error('no mnemonic')),
    };
    const { result } = renderHook(() => useConnectAddress(wallet as unknown as ConnectWallet));
    await settle();
    expect(result.current).toMatchObject({ address: undefined, resolving: false });
  });

  it('offers no choice for hardware wallets, nor for PQ ones that reuse their address', async () => {
    const canChoose = (wallet: ConnectWallet) => renderHook(() => useConnectAddress(wallet)).result.current.canChoose;
    const fixed = (type: string, walletKind: string) =>
      ({ type, walletKind, getID: () => type, getConnectAddressAsync: async () => 'x' }) as unknown as ConnectWallet;
    expect(canChoose(fixed(NeuraiHardwareWallet.type, 'legacy'))).toBe(false);
    expect(canChoose(fixed(NeuraiPQWallet.type, 'pq'))).toBe(false);
    expect(canChoose(fixed(NeuraiECDSAWallet.type, 'ecdsa'))).toBe(true);
    mockSettings.isPQAddressReuseEnabled = false;
    expect(canChoose(fixed(NeuraiPQWallet.type, 'pq'))).toBe(true);
    await settle();
  });
});

describe('the address picker', () => {
  const Screen: React.FC<{ wallet: ConnectWallet; onAddress: (address: string | undefined) => void }> = ({ wallet, onAddress }) => {
    const choice = useConnectAddress(wallet);
    onAddress(choice.address);
    return <ConnectAddressPicker wallet={wallet} choice={choice} />;
  };
  const show = (wallet: ConnectWallet, onAddress: (address: string | undefined) => void) =>
    renderPlain(
      <SafeAreaProvider initialMetrics={SAFE_AREA}>
        <ThemeProvider value={BlueDefaultTheme as never}>
          <Screen wallet={wallet} onAddress={onAddress} />
        </ThemeProvider>
      </SafeAreaProvider>,
    );

  it.each([
    ['Legacy', () => NeuraiHDWallet.forNetwork('testnet', WORDS)],
    ['ECDSA', () => NeuraiECDSAWallet.forNetwork('testnet', WORDS)],
  ])(
    'answers, and signs, with the address picked in a %s wallet',
    async (_name, create) => {
      const wallet = create();
      const receive = (await wallet.listOwnAddresses()).filter((_, i) => i % 2 === 0);
      let address: string | undefined;
      show(wallet, value => {
        address = value;
      });
      await settle();
      expect(address).toBe(receive[0]);
      expect(screen.getByText(loc.connect.address_main)).toBeTruthy();

      fireEvent.press(screen.getByTestId('ConnectAddressChoose'));
      await settle();
      expect(screen.getByTestId('AddressRow-0').props.accessibilityState).toMatchObject({ checked: true });
      expect(screen.getByTestId('AddressRow-2').props.accessibilityState).toMatchObject({ checked: false });

      fireEvent.press(screen.getByTestId('AddressRow-2'));
      await settle();
      expect(screen.queryByTestId('ConnectAddressSheet')).toBeNull();
      expect(screen.getByText('#2')).toBeTruthy();
      expect(address).toBe(receive[2]);

      const signed = await signConnectMessage(asConnectWallet(wallet), address!, 'hello');
      expect(signed.address).toBe(receive[2]);
      expect(verifyMessage('hello', receive[2], signed.signature)).toBe(true);
    },
    120_000,
  );

  it('shows why there is nothing to choose when the addresses cannot be derived', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const wallet = {
      type: 'NeuraiHD',
      walletKind: 'legacy',
      getID: () => 'x',
      getLabel: () => 'Wallet',
      getConnectAddressAsync: async () => 'tFirst',
      loadAddresses: async () => Promise.reject(new Error('broken')),
      getAddressEntries: () => [],
    };
    show(wallet as unknown as ConnectWallet, () => {});
    await settle();
    fireEvent.press(screen.getByTestId('ConnectAddressChoose'));
    await settle();
    expect(screen.getByText(loc.connect.address_failed)).toBeTruthy();
    warn.mockRestore();
  });
});
