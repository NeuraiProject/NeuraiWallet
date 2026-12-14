import React, { useEffect, useRef, useState } from 'react';
import { Alert, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { RouteProp, useIsFocused, useRoute, usePreventRemove } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { AddWalletStackParamList } from '../../../navigation/AddWalletStack';
import { useExtendedNavigation } from '../../../hooks/useExtendedNavigation';
import useScrollAboveKeyboard from '../../../hooks/useScrollAboveKeyboard';
import { useStorage } from '../../../hooks/context/useStorage';
import { isReportedSaveError } from '../../../class/storage-errors';
import type { TWallet } from '../../../class/wallets/types';
import { parseVault, check, type Vault } from '../../../blue_modules/neurai/multivault/policy';
import { connectVault } from '../../../blue_modules/neurai/multivault/chain';
import { parseRecord, savedVaults, discoverGroups, type VaultRecord } from '../../../blue_modules/neurai/multivault/records';
import { SettingsScreenHeader, useSettingsPalette } from '../../../components/settings/SettingsUI';
import { Block, Btn, Info, Title, Field, ImportCode, Busy, short, VaultScroll, errorText, type Run } from './UI';
import { Summary } from './VaultOverview';
import { Setup } from './Setup';
import { WalletCard } from './WalletCard';
import { VaultView } from './VaultView';
import loc from '../../../loc';

function WalletVaults({ wallet, signers, vaultID }: { wallet: TWallet; signers: TWallet[]; vaultID?: string }) {
  const { saveToDisk } = useStorage();
  const nav = useExtendedNavigation<NativeStackNavigationProp<AddWalletStackParamList>>();
  const p = useSettingsPalette();
  const insets = useSafeAreaInsets();
  const direct = vaultID !== undefined;
  const [screen, setScreen] = useState<'add' | 'create' | 'import' | 'search' | 'open'>(direct ? 'open' : 'add');
  const [candidate, setCandidate] = useState<Vault>();
  const [groups, setGroups] = useState<Vault[]>();
  const [root, setRoot] = useState('');
  const [code, setCode] = useState(() =>
    direct ? savedVaults(wallet.multiVaults ?? []).find(entry => entry.vault.id === vaultID)?.record.code : undefined,
  );
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [backToVault, setBackToVault] = useState<() => void>();
  const focused = useIsFocused();
  const { scrollRef, bottomInset, onLayout, onScroll } = useScrollAboveKeyboard(focused && Platform.OS === 'android');
  const records = wallet.multiVaults ?? [];
  const selected = code ? records.find(r => r?.code === code) : undefined;
  usePreventRemove(busy || !!backToVault, () => {
    if (!busy) backToVault?.();
  });
  // A direct entry has no parent list inside this stack. After forgetting a
  // vault, wait for the save to finish before dismissing the modal.
  useEffect(() => {
    if (direct && code && !selected && !busy) nav.goBack();
  }, [direct, code, selected, busy, nav]);
  useEffect(() => {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [screen, candidate, code, scrollRef]);

  const run: Run = async task => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await task();
    } catch (e) {
      if (!isReportedSaveError(e)) Alert.alert('MultiVault', errorText(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const home = () => {
    setCode(undefined);
    setCandidate(undefined);
    setGroups(undefined);
    setScreen('add');
  };
  const open = (record: VaultRecord) => {
    setCode(record.code);
    setCandidate(undefined);
    setScreen('open');
  };
  async function persist(list: VaultRecord[]) {
    check(wallet.canUseMultiVault(), loc.multivault.originMissing);
    const old = wallet.multiVaults;
    wallet.multiVaults = list;
    try {
      await saveToDisk();
    } catch (error) {
      wallet.multiVaults = old;
      throw error;
    }
  }
  const add = async (record: VaultRecord) => {
    const prev = records.find(r => r?.code === record.code);
    if (prev) {
      parseRecord(prev);
      open(prev);
      return;
    }
    const v = parseRecord(record);
    if (record.formation) {
      const chain = await connectVault(wallet.getBackend());
      await wallet.getAddressesAsync();
      if (record.formation.existing) {
        const coin = await chain.holder(v.root + '!');
        check(wallet.weOwnAddress(coin.address), loc.multivault.noRoot);
      } else await chain.available(v.root!);
      check(!records.some(r => r?.formation && parseVault(r.code).root === v.root), loc.multivault.duplicateDraft);
    }
    await persist([...records, record]);
    open(record);
  };
  const save = async (record: VaultRecord, extra?: VaultRecord) => {
    check(selected && record.code === selected.code, loc.multivault.mismatch);
    const list = records.map(r => (r?.code === record.code ? record : r));
    if (extra && !list.some(r => r.code === extra.code)) list.push(extra);
    await persist(list);
  };
  const remove = async () => {
    await persist(records.filter(r => r?.code !== code));
    if (!direct) home();
  };
  const search = async (role?: string) => {
    setGroups(undefined);
    const chain = await connectVault(wallet.getBackend());
    if (root && !role) {
      setCandidate(await chain.discover(root));
      return;
    }
    const found = await discoverGroups(chain, await wallet.getAddressesAsync(), role);
    if (role) {
      check(found.length === 1, loc.multivault.notMember);
      setCandidate(found[0]);
    } else setGroups(found);
  };
  function content() {
    if (candidate)
      return (
        <>
          <Summary v={candidate} />
          <Info warn>{loc.multivault.compare}</Info>
          <Btn
            title={loc.multivault.save}
            primary
            onPress={() =>
              run(() => add({ label: candidate.root ?? 'MultiVault ' + candidate.id.slice(0, 6), code: candidate.code, proposals: [] }))
            }
          />
        </>
      );
    if (screen === 'create') return <Setup wallet={wallet} run={run} accept={add} />;
    if (screen === 'import')
      return <ImportCode title={loc.multivault.importVault} run={run} accept={async value => setCandidate(parseVault(value))} />;
    if (screen === 'search')
      return (
        <>
          <WalletCard wallet={wallet} pick={{ kind: 'role', select: token => run(() => search(token)) }} />
          <Block>
            <Title>{loc.multivault.discover}</Title>
            <Info>{loc.multivault.discoverHint}</Info>
            <Field
              title={loc.multivault.optional}
              value={root}
              set={x => {
                setGroups(undefined);
                setRoot(x.trim().toUpperCase().replace(/!$/, ''));
              }}
              placeholder="&TESORERIA"
            />
            <Btn title={loc.multivault.search} onPress={() => run(search)} primary />
            {groups?.map(g => <Btn key={g.id} title={g.root + ' · ' + short(g.pay.address)} onPress={() => setCandidate(g)} />)}
            {groups?.length === 0 && <Info>{loc.multivault.none}</Info>}
          </Block>
        </>
      );
    if (screen === 'open') {
      if (!selected) return <Info warn>{loc.multivault.vaultMissing}</Info>;
      return <VaultView key={code} {...{ record: selected, wallet, run, save, remove, signers, setBackToVault }} />;
    }
    return (
      <>
        <WalletCard wallet={wallet} />
        <Block>
          <Btn id="MultiVaultCreate" title={loc.multivault.create} onPress={() => setScreen('create')} primary />
          <Btn title={loc.multivault.discover} onPress={() => setScreen('search')} />
          <Btn title={loc.multivault.importVault} onPress={() => setScreen('import')} />
        </Block>
      </>
    );
  }
  return (
    <View style={[styles.root, { backgroundColor: p.ground }]}>
      <SettingsScreenHeader
        title="MultiVault · Testnet"
        onBack={() => {
          if (!busy) {
            if (backToVault) backToVault();
            else if (direct || screen === 'add') nav.goBack();
            else home();
          }
        }}
      />
      <ScrollView
        ref={scrollRef}
        testID="MultiVaultForm"
        style={[styles.root, { marginBottom: bottomInset }]}
        onLayout={onLayout}
        onScroll={onScroll}
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={[styles.content, { paddingBottom: 30 + insets.bottom }]}
      >
        {(candidate || backToVault || screen === 'import') && (
          <Info emphasis>
            {wallet.getLabel()} · {short(wallet.getID())}
          </Info>
        )}
        <VaultScroll.Provider value={scrollRef}>{content()}</VaultScroll.Provider>
        {!direct && !backToVault && screen !== 'add' && <Btn title={loc.multivault.home} onPress={home} />}
      </ScrollView>
      {busy && <Busy />}
    </View>
  );
}

export default function MultiVault() {
  const { wallets } = useStorage();
  const route = useRoute<RouteProp<AddWalletStackParamList, 'MultiVault'>>();
  const nav = useExtendedNavigation<NativeStackNavigationProp<AddWalletStackParamList>>();
  const p = useSettingsPalette();
  const insets = useSafeAreaInsets();
  const signers = wallets.filter(w => w.canUseMultiVault());
  // Only the generic Add wallet entry has no origin. Never substitute a
  // different wallet when a requested wallet disappears or cannot sign.
  const { walletID: source, vaultID } = route.params ?? {};
  const [onlyWallet] = useState(() => (signers.length === 1 ? signers[0].getID() : undefined));
  const id = vaultID === undefined ? (source ?? onlyWallet) : source;
  const wallet = signers.find(w => w.getID() === id);
  if (wallet) return <WalletVaults key={wallet.getID() + ':' + (vaultID ?? 'add')} wallet={wallet} signers={signers} vaultID={vaultID} />;
  return (
    <View style={[styles.root, { backgroundColor: p.ground }]}>
      <SettingsScreenHeader title="MultiVault · Testnet" onBack={() => nav.goBack()} />
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: 30 + insets.bottom }]}>
        <Block>
          {id !== undefined || vaultID !== undefined ? (
            <Info warn>{loc.multivault.originMissing}</Info>
          ) : signers.length ? (
            <>
              <Title>{loc.multivault.account}</Title>
              <Info>{loc.multivault.walletHint}</Info>
              {signers.map(w => (
                <Btn
                  key={w.getID()}
                  title={w.getLabel() + ' · ' + short(w.getID())}
                  onPress={() => nav.push('MultiVault', { walletID: w.getID() })}
                />
              ))}
            </>
          ) : (
            <>
              <Title>{loc.multivault.noWallet}</Title>
              <Info>{loc.multivault.walletHint}</Info>
              <Btn primary title={loc.multivault.addWallet} onPress={() => nav.navigate('AddWallet', { initialNetwork: 'testnet' })} />
            </>
          )}
        </Block>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({ root: { flex: 1 }, content: { paddingHorizontal: 16, gap: 15 } });
