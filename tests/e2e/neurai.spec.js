import { by, device, element, expect, waitFor } from 'detox';

const field = id => element(by.id(id));

async function openSettingsRow(id) {
  await field('SettingsButton').tap();
  await waitFor(field('SettingsRoot')).toBeVisible().withTimeout(5000);
  await waitFor(field(id)).toBeVisible().whileElement(by.id('SettingsScroll')).scroll(150, 'down');
  await field(id).tap();
}

// Run on a fresh test profile. The suite never creates, imports or erases a wallet.
describe('Neurai Wallet on an empty profile', () => {
  beforeEach(async () => {
    await device.launchApp({ newInstance: true });
    await waitFor(field('Wallets')).toBeVisible().withTimeout(30000);
  });

  it('offers the Neurai wallet types and the recovery form', async () => {
    await expect(field('AddWalletGuide-create')).toBeVisible();
    await waitFor(field('AddWalletGuide-import')).toBeVisible().whileElement(by.id('EmptyWalletScroll')).scroll(120, 'down');
    await field('AddWalletGuide-import').tap();
    await waitFor(field('ImportNeuraiMnemonic')).toBeVisible().withTimeout(5000);
    await expect(field('ImportNeuraiNetwork')).toExist();
  });

  it('shows separate backend settings for the two Neurai networks', async () => {
    await openSettingsRow('NetworkSettings');
    await waitFor(field('NetworkSettingsScreen')).toBeVisible().withTimeout(5000);
    await expect(field('NetworkStatus-mainnet')).toBeVisible();
    await expect(field('NetworkStatus-testnet')).toBeVisible();
    await expect(field('NeuraiBackendMainnet')).toExist();
    await expect(field('NeuraiBackendTestnet')).toExist();
  });

  it('can find a display currency without changing it', async () => {
    await openSettingsRow('Currency');
    await waitFor(field('CurrencySearch')).toBeVisible().withTimeout(5000);
    await field('CurrencySearch').replaceText('EUR');
    await expect(field('Currency-EUR')).toExist();
  });
});
