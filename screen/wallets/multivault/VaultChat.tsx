import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useIsFocused } from '@react-navigation/native';
import type { TWallet } from '../../../class/wallets/types';
import useDepinChatIdentity from '../../../hooks/useDepinChatIdentity';
import useDepinChatSetup from '../../../hooks/useDepinChatSetup';
import { servesDepinToken } from '../../../blue_modules/neurai/depinPoolView';
import { useDePINChat } from '../../../hooks/useDePINChat';
import { useConnectApprovalGate } from '../../../hooks/useConnectApprovalGate';
import { type Vault } from '../../../blue_modules/neurai/multivault/policy';
import { connectVault } from '../../../blue_modules/neurai/multivault/chain';
import { type VaultRecord } from '../../../blue_modules/neurai/multivault/records';
import { recheck, replacesRequest, type Proposal, type Review } from '../../../blue_modules/neurai/multivault/proposals';
import { chatInbox, chatParts, sendChatParts } from '../../../blue_modules/neurai/multivault/chat';
import { Block, Btn, Title, Info, Option, short, ratio, type Run } from './UI';
import { actionName } from './Proposals';
import loc from '../../../loc';

interface Props {
  v: Vault;
  wallet: TWallet;
  record: VaultRecord;
  run: Run;
  save: (r: VaultRecord) => Promise<void>;
  open: (p: Proposal) => Promise<void>;
  review?: Review;
  visible?: boolean;
  onPending?: (count: number) => void;
}
function ChatGroup({ v, wallet, record, save, run, open, review, close, visible, onPending }: Props & { close: () => void }) {
  const [agree, confirm] = useState(false);
  const [status, setStatus] = useState('');
  const [sending, setSending] = useState(false);
  const progress = useRef({ first: '', next: 0 });
  const focused = useIsFocused();
  const { requireUnlock } = useConnectApprovalGate();
  const identity = useDepinChatIdentity({
    chainType: wallet.network,
    passphrase: wallet.passphrase ?? '',
    secret: wallet.secret,
    supported: wallet.canUseMultiVault(),
  });
  const setup = useDepinChatSetup({ identity, network: 'testnet', supported: true, paused: !focused });
  const { rpc, serverInfo, chatAssets, registered, conflict, kemMismatch, pinChange } = setup;
  const tokens = Object.keys(chatAssets).filter(k => chatAssets[k] > 0 && servesDepinToken(serverInfo?.token, k));
  const token = record.chatToken;
  const ready = !!identity && !!rpc && !!registered && !conflict && !kemMismatch && !pinChange && !!serverInfo?.enabled;
  const selectedAsset = ready && token && tokens.includes(token) ? token : null;
  const { groupMessages, sendMessage, setIsPolling, refreshMessages, error } = useDePINChat({
    rpc,
    selectedAsset,
    identity,
    recipientList: [],
    walletID: wallet.getID(),
    network: 'testnet',
    activeTab: 'multivault',
    paused: !focused || !selectedAsset || !!review,
    messageExpiryHours: serverInfo?.messageexpiryhours,
  });
  useEffect(() => {
    setIsPolling(!!selectedAsset && !review);
  }, [selectedAsset, review, setIsPolling]);
  const inbox = useMemo(() => chatInbox(v, groupMessages), [v, groupMessages]);
  const available = inbox.filter(({ id, p }) => {
    if (record.dismissedChat?.includes(id) || (p.availability && record.proposals.some(final => replacesRequest(final, p)))) return false;
    const known = record.proposals.find(other => other.txid === p.txid);
    return (
      !known ||
      (p.availability
        ? p.availability.some(
            (s, i) => s && (s.point.txid !== known.availability?.[i]?.point.txid || s.point.vout !== known.availability?.[i]?.point.vout),
          )
        : p.signatures.some((s, i) => s && !known.signatures[i]))
    );
  });
  // Keep the linked inbox current when the user is on another vault tab.
  useEffect(() => {
    onPending?.(available.length);
  }, [available.length, onPending]);
  if (visible === false) return null;
  const link = async (chatToken?: string) => {
    await save({ ...record, chatToken });
    close();
  };
  const send = async () => {
    if (!selectedAsset || !review || !agree || !(await requireUnlock())) return;
    const checked = await recheck(await connectVault(wallet.getBackend()), v, review.p, review.nextHolders);
    const parts = chatParts(v, checked.p, serverInfo?.maxmessagesize ?? 1024);
    setSending(true);
    try {
      await sendChatParts(parts, progress.current, sendMessage, i => setStatus(loc.multivault.sending + ' · ' + ratio(i, parts.length)));
      const { p, participants, rule } = checked;
      const mine = participants.flatMap((coin, i) =>
        wallet.weOwnAddress(coin.address) ? [p.availability ? p.availability[rule.roles.indexOf(coin.asset)] : p.signatures[i]] : [],
      );
      const outstanding = (p.availability ?? p.signatures).filter(Boolean).length < rule.required;
      if (p.availability && mine.some(Boolean)) setStatus(loc.multivault.chatOffered);
      else if (outstanding && mine.includes(null)) setStatus(p.availability ? loc.multivault.chatAvailable : loc.multivault.chatUnsigned);
      else setStatus(loc.multivault.chatSent);
      confirm(false);
    } catch (e) {
      setStatus(loc.multivault.chatRetry);
      throw e;
    } finally {
      setSending(false);
    }
  };
  return (
    <Block>
      <Title>
        {loc.multivault.chat}
        {token ? ' · ' + token : ''}
      </Title>
      {!selectedAsset && (
        <>
          <Info>{loc.multivault.chatSetup}</Info>
          {(!ready || !tokens.length || token) && (
            <Info warn>{setup.loadingAssets ? loc.multivault.scanning : loc.multivault.chatNotReady}</Info>
          )}
          {!token && ready && tokens.map(name => <Btn title={name} key={name} onPress={() => run(() => link(name))} />)}
        </>
      )}
      {selectedAsset && !review && (
        <>
          <Info>
            {loc.multivault.chatPending} · {available.length}
          </Info>
          {error && <Info warn>{loc.multivault.scanFailed}</Info>}
          {available.map(({ p, id, sender }) => (
            <React.Fragment key={id}>
              <Info>
                {loc.multivault.chatSender} · {short(sender)}
              </Info>
              <Btn
                title={
                  actionName(p.action.kind) +
                  ' · ' +
                  (p.availability ? loc.multivault.availabilityRequest : ratio(p.signatures.filter(Boolean).length, p.signatures.length)) +
                  ' · ' +
                  short(p.txid)
                }
                onPress={() => run(() => open(p))}
              />
              <Btn
                title={loc.multivault.dismiss}
                onPress={() => run(() => save({ ...record, dismissedChat: [id, ...(record.dismissedChat ?? [])].slice(0, 128) }))}
              />
            </React.Fragment>
          ))}
          <Btn
            title={loc.multivault.refreshChat}
            onPress={() =>
              run(async () => {
                setIsPolling(true);
                await refreshMessages();
              })
            }
          />
        </>
      )}
      {selectedAsset && review && (
        <>
          <Info warn>{loc.multivault.chatWarning}</Info>
          <Option title={loc.multivault.confirmChat + ' · ' + selectedAsset} multiple on={agree} select={() => confirm(!agree)} />
          <Btn
            title={progress.current.next && !sending ? loc.multivault.continueChat : loc.multivault.shareChat}
            disabled={!agree || sending}
            primary
            onPress={() => run(send)}
          />
          {!!status && <Info emphasis>{status}</Info>}
        </>
      )}
      {!review &&
        (token ? <Btn title={loc.multivault.unlink} onPress={() => run(() => link())} /> : <Btn title={loc._.cancel} onPress={close} />)}
    </Block>
  );
}

export function VaultChat(props: Props) {
  const [configure, setConfigure] = useState(false);
  if (!props.record.chatToken && props.visible === false) return null;
  if (!props.record.chatToken && !configure)
    return (
      <Block>
        <Btn title={loc.multivault.linkChat} onPress={() => setConfigure(true)} />
      </Block>
    );
  return <ChatGroup key={props.record.chatToken ?? ''} {...props} close={() => setConfigure(false)} />;
}
