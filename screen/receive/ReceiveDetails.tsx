import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RouteProp, useFocusEffect, useRoute } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { BackHandler, Image, ImageSourcePropType, Platform, Pressable, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Animated, { Easing, Layout, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import Share from 'react-native-share';
import triggerHapticFeedback, { HapticFeedbackTypes } from '../../blue_modules/hapticFeedback';
import { majorTomToGroundControl, tryToObtainPermissions } from '../../blue_modules/notifications';
import { BlueText } from '../../BlueComponents';
import { encodeNeuraiPaymentUri } from '../../class/neurai-uri-match';
import { NeuraiECDSAWallet } from '../../class/wallets/neurai-ecdsa-wallet';
import { SILENT_PAYMENT_ACCENT, silentPaymentTint } from '../../blue_modules/neurai/silentPayments';
import { isTestnetChain } from '../../blue_modules/neurai/networkConfig';
import presentAlert from '../../components/Alert';
import HomeActions, { HomeAction } from '../../components/home/HomeActions';
import CopyTextToClipboard, { CopyTextToClipboardHandle } from '../../components/CopyTextToClipboard';
import HandOffComponent from '../../components/HandOffComponent';
import QRCode from '../../components/QRCode';
import QrStaggerReveal from '../../components/QrStaggerReveal';
import { useTheme } from '../../components/themes';
import { HandOffActivityType } from '../../components/types';
import { useSettings } from '../../hooks/context/useSettings';
import { useStorage } from '../../hooks/context/useStorage';
import { useExtendedNavigation } from '../../hooks/useExtendedNavigation';
import loc, { formatBalance } from '../../loc';
import { XnaUnit } from '../../models/xnaUnits';
import { ReceiveDetailsStackParamList } from '../../navigation/ReceiveDetailsStackParamList';
import { BlueLoading } from '../../components/BlueLoading';
import SafeAreaScrollView from '../../components/SafeAreaScrollView';
// Tappable receive card layout constants. Kept in one place because the QR
// size depends on subtracting all the surrounding paddings/margins.
const CARD_HORIZONTAL_MARGIN = 24;
const CARD_INTERNAL_PADDING = 6;
const QR_CARD_PADDING = 6;
const MAX_QR_SIZE = 500;
const MIN_QR_SIZE = 120;
const QR_SCROLL_RESERVED_WIDTH = (CARD_HORIZONTAL_MARGIN + CARD_INTERNAL_PADDING + QR_CARD_PADDING) * 2;
const QR_PORTRAIT_HEIGHT_FRACTION = 0.44;
const QR_LANDSCAPE_HEIGHT_FRACTION = 0.52;
const QR_WIDTH_USE_FRACTION = 0.92;

/** Silent payment code card: a colored frame inside the same QR tile size, so the layout does not jump. */
const SILENT_PAYMENT_FRAME_WIDTH = 4;

const receiveAuxStyles = StyleSheet.create({
  headerCloseButton: {
    minWidth: 40,
    height: 40,
    justifyContent: 'center',
    alignItems: 'center',
  },
});

type ReceiveDetailsCloseButtonProps = {
  closeImage: ImageSourcePropType;
  onPress: () => void;
};

const ReceiveDetailsCloseButton: React.FC<ReceiveDetailsCloseButtonProps> = ({ closeImage, onPress }) => (
  <TouchableOpacity
    accessibilityRole="button"
    accessibilityLabel={loc._.close}
    style={receiveAuxStyles.headerCloseButton}
    onPress={onPress}
    testID="NavigationCloseButton"
  >
    <Image source={closeImage} />
  </TouchableOpacity>
);

type NavigationProps = NativeStackNavigationProp<ReceiveDetailsStackParamList, 'ReceiveDetails'>;
type RouteProps = RouteProp<ReceiveDetailsStackParamList, 'ReceiveDetails'>;

const ReceiveDetails = () => {
  const route = useRoute<RouteProps>();
  const { walletID, address, request } = route.params;
  const { wallets, saveToDisk, sleep, fetchAndSaveWalletTransactions } = useStorage();
  const { isPQAddressReuseEnabled } = useSettings();
  // The app's theme, which can differ from the system's: the action icons and the address follow it.
  const { colors, closeImage, dark: isDarkTheme } = useTheme();
  const [displayBalance, setDisplayBalance] = useState('');
  const showAddress = !!address && !displayBalance;
  const paymentUri = address ? encodeNeuraiPaymentUri({ address, amount: request?.xna, label: request?.label }) : '';
  const { goBack, setParams, setOptions, navigate } = useExtendedNavigation<NavigationProps>();
  const [qrCodeSize, setQRCodeSize] = useState(90);
  const [silentPaymentCode, setSilentPaymentCode] = useState('');
  const [showSilentPayment, setShowSilentPayment] = useState(false);
  const [isSilentPaymentLoading, setIsSilentPaymentLoading] = useState(false);

  const wallet = walletID ? wallets.find(w => w.getID() === walletID) : undefined;
  // NIP-047: like the node, only strict ECDSA wallets have a silent payment identity.
  const silentPaymentWallet = wallet instanceof NeuraiECDSAWallet ? wallet : undefined;
  const isSilentPaymentShown = showSilentPayment && silentPaymentCode.length > 0;
  /** Dark: theme input surface (#262626) reads softer than pure elevated / system gray 6. Light: iOS-style grouped background. */
  const cardBackgroundColor = isDarkTheme ? colors.inputBackgroundColor : '#F2F2F7';

  const stylesHook = StyleSheet.create({
    root: {
      backgroundColor: colors.elevated,
    },
    amount: {
      color: colors.foregroundColor,
    },
    label: {
      color: colors.foregroundColor,
    },
    receiveCard: {
      backgroundColor: cardBackgroundColor,
    },
    /** Total width: QR + white card padding + gray card horizontal padding (each side). */
    receiveCardColumn: {
      width: qrCodeSize + QR_CARD_PADDING * 2 + CARD_INTERNAL_PADDING * 2,
    },
    qrPlaceholderFill: {
      backgroundColor: isDarkTheme ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)',
    },
  });

  const copyRef = useRef<CopyTextToClipboardHandle>(null);
  const scrollLayoutRef = useRef({ width: 0, height: 0 });
  const pressScale = useSharedValue(1);
  const pressAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: pressScale.value }],
  }));
  const handlePressIn = useCallback(() => {
    pressScale.value = withTiming(0.97, { duration: 110, easing: Easing.out(Easing.quad) });
  }, [pressScale]);
  const handlePressOut = useCallback(() => {
    pressScale.value = withTiming(1, { duration: 140, easing: Easing.out(Easing.quad) });
  }, [pressScale]);
  const handleCardPress = useCallback(() => {
    triggerHapticFeedback(HapticFeedbackTypes.ImpactLight);
    copyRef.current?.copy({ suppressHaptic: true });
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (!wallet || address) return;
      let active = true;
      const derive = async () => {
        let next;
        try {
          next =
            wallet.walletKind === 'pq' && isPQAddressReuseEnabled
              ? await wallet.getStaticReceiveAddress()
              : await Promise.race([wallet.getAddressAsync(), sleep(1000)]);
        } catch (error) {
          console.warn('Error fetching wallet address:', error);
        }
        if (next === undefined) next = wallet.getAddress();
        else if (next) saveToDisk().catch(() => {}); // reported by saveToDisk
        if (!active) return;
        if (next) setParams({ address: next });
        else presentAlert({ title: loc.errors.error, message: loc.receive.address_not_found });
      };
      derive().catch(error => console.warn('Receive address unavailable:', error));
      return () => {
        active = false;
      };
    }, [wallet, address, isPQAddressReuseEnabled, sleep, saveToDisk, setParams]),
  );

  useEffect(() => {
    if (!wallet || !address) return;
    const chain = isTestnetChain(wallet.network) ? 'testnet' : 'mainnet';
    tryToObtainPermissions()
      .then(() => majorTomToGroundControl([address], [], [], chain))
      .catch(error => console.warn('Receive notifications unavailable:', error));
  }, [wallet, address]);

  const renderHeaderCloseButton = useCallback(
    () => <ReceiveDetailsCloseButton closeImage={closeImage} onPress={goBack} />,
    [closeImage, goBack],
  );

  useEffect(() => {
    const androidNoDuplicateBack = Platform.OS === 'android' ? { headerBackVisible: false as const } : {};
    setOptions({
      ...androidNoDuplicateBack,
      headerLeft: () => null,
      headerRight: renderHeaderCloseButton,
    });
  }, [renderHeaderCloseButton, setOptions]);

  // Saving any wallet replaces the storage callback, even while this address stays on screen.
  const refreshWallet = useRef(fetchAndSaveWalletTransactions);
  useEffect(() => {
    refreshWallet.current = fetchAndSaveWalletTransactions;
  }, [fetchAndSaveWalletTransactions]);

  // Record a baseline as soon as the address appears. Never compare replies
  // from different addresses or let a slow response overtake a newer one.
  useEffect(() => {
    setDisplayBalance('');
    if (!wallet || !address) return;
    let active = true;
    let previous: bigint | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const balance = await wallet.getBackend().getBalance([address]);
        if (!active) return;
        if (previous !== undefined && balance > previous) {
          const delta = balance - previous;
          triggerHapticFeedback(HapticFeedbackTypes.NotificationSuccess);
          setDisplayBalance(
            loc.formatString(loc.transactions.received_with_amount, {
              amt1: formatBalance(delta, XnaUnit.LOCAL_CURRENCY, true).toString(),
              amt2: formatBalance(delta, XnaUnit.XNA, true).toString(),
            }),
          );
          refreshWallet.current(wallet.getID());
        }
        previous = balance;
      } catch (error) {
        console.debug('Neurai balance poll failed:', error);
      }
      if (active) timer = setTimeout(poll, 5000);
    };
    poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [wallet, address]);

  useEffect(() => {
    const handleBackButton = () => {
      goBack();
      return true;
    };

    const subscription = BackHandler.addEventListener('hardwareBackPress', handleBackButton);
    return () => subscription.remove();
  }, [goBack]);

  const renderConfirmedBalance = () => {
    return (
      <View style={styles.scrollBody}>
        {request?.label ? (
          <BlueText style={[styles.label, stylesHook.label]} numberOfLines={1}>
            {request.label}
          </BlueText>
        ) : null}
        <BlueText style={[styles.label, stylesHook.label]} numberOfLines={1}>
          {displayBalance}
        </BlueText>
      </View>
    );
  };

  const recomputeQrCodeSize = useCallback(() => {
    const { width: sw, height: sh } = scrollLayoutRef.current;
    if (sw <= 0 || sh <= 0) return;

    const isPortrait = sh > sw;
    const heightCap = Math.min(isPortrait ? sh * QR_PORTRAIT_HEIGHT_FRACTION : sh * QR_LANDSCAPE_HEIGHT_FRACTION, MAX_QR_SIZE);
    const widthBudget = sw - QR_SCROLL_RESERVED_WIDTH;
    const innerWidthCap = Math.max(MIN_QR_SIZE, Math.floor(widthBudget * QR_WIDTH_USE_FRACTION));
    const size = Math.max(MIN_QR_SIZE, Math.min(innerWidthCap, heightCap, MAX_QR_SIZE));
    setQRCodeSize(Math.round(size));
  }, []);

  const onScrollViewLayout = useCallback(
    (e: { nativeEvent: { layout: { height: number; width: number } } }) => {
      const { height, width } = e.nativeEvent.layout;
      scrollLayoutRef.current = { width, height };
      recomputeQrCodeSize();
    },
    [recomputeQrCodeSize],
  );

  const toBalancedMultilineText = useCallback((value: string, lines = 2) => {
    const normalized = value.replace(/\n/g, '');
    if (normalized.length <= 1) return normalized;
    const lineLength = Math.ceil(normalized.length / lines);
    const chunks: string[] = [];
    for (let i = 0; i < normalized.length; i += lineLength) {
      chunks.push(normalized.slice(i, i + lineLength));
    }
    return chunks.join('\n');
  }, []);

  const showReceiveSkeleton = !address && !!wallet;

  const renderReceiveSkeleton = () => {
    return (
      <View style={styles.cardPressable} testID="ReceiveCardSkeleton">
        <View style={[styles.receiveCard, stylesHook.receiveCard, stylesHook.receiveCardColumn]}>
          <View style={styles.qrCardWrapper}>
            <View style={[styles.qrPlaceholder, stylesHook.qrPlaceholderFill, { width: qrCodeSize, height: qrCodeSize }]} />
          </View>
        </View>
      </View>
    );
  };

  const renderReceiveCard = () => {
    if (!address) return null;
    const qrValue = isSilentPaymentShown ? encodeNeuraiPaymentUri({ address: silentPaymentCode }) : paymentUri;
    const copyText = isSilentPaymentShown ? silentPaymentCode : request ? paymentUri : address;
    const displayCopyText = toBalancedMultilineText(copyText, isSilentPaymentShown ? 4 : 2);
    const qrSize = isSilentPaymentShown ? qrCodeSize - SILENT_PAYMENT_FRAME_WIDTH * 2 : qrCodeSize;

    return (
      <Pressable
        onPress={handleCardPress}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        disabled={!copyText}
        style={styles.cardPressable}
        accessibilityRole="button"
        accessibilityLabel={loc.transactions.details_copy}
        testID="ReceiveCard"
      >
        <Animated.View style={[styles.receiveCard, stylesHook.receiveCard, stylesHook.receiveCardColumn, pressAnimatedStyle]}>
          {isSilentPaymentShown && (
            <View style={styles.silentPaymentBadge} testID="SilentPaymentBadge">
              <Text style={styles.silentPaymentBadgeText}>{loc.receive.silent_payments}</Text>
            </View>
          )}

          {request && !isSilentPaymentShown && (
            <View style={styles.customAmountWrapper}>
              {request.xna && (
                <BlueText testID="XnaAmountText" style={[styles.amount, stylesHook.amount]} numberOfLines={1}>
                  {request.xna} XNA
                </BlueText>
              )}
              {request.label.length > 0 && (
                <BlueText testID="CustomAmountDescriptionText" style={[styles.label, stylesHook.label]} numberOfLines={1}>
                  {request.label}
                </BlueText>
              )}
            </View>
          )}

          <View style={[styles.qrCardWrapper, isSilentPaymentShown && styles.silentPaymentQrFrame]} testID="ReceiveQrCard">
            <QrStaggerReveal size={qrSize} maskColor="#FFFFFF" runKey={qrValue}>
              <QRCode value={qrValue} size={qrSize} />
            </QrStaggerReveal>
          </View>

          <View style={styles.cardSpacer} />
          <View style={styles.addressRow}>
            <CopyTextToClipboard
              ref={copyRef}
              text={copyText}
              displayText={displayCopyText}
              isAddress
              truncated={false}
              interactive={false}
            />
          </View>
        </Animated.View>
      </Pressable>
    );
  };

  const showCustomAmountModal = useCallback(() => {
    if (!address) return;
    navigate('ReceiveCustomAmount', { request });
  }, [address, request, navigate]);

  const toggleSilentPayment = useCallback(() => {
    if (showSilentPayment || !silentPaymentWallet) {
      setShowSilentPayment(false);
      return;
    }
    triggerHapticFeedback(HapticFeedbackTypes.ImpactLight);
    setIsSilentPaymentLoading(true);
    // The first derivation blocks the JS thread for a moment: let the button show its spinner first.
    setTimeout(() => {
      try {
        setSilentPaymentCode(silentPaymentWallet.getSilentPaymentCode());
        setShowSilentPayment(true);
      } catch (error) {
        presentAlert({ title: loc.errors.error, message: (error as Error).message });
      } finally {
        setIsSilentPaymentLoading(false);
      }
    }, 0);
  }, [showSilentPayment, silentPaymentWallet]);

  const handleShareButtonPressed = () => {
    // Senders paste the bare silent code into the recipient field.
    const message = isSilentPaymentShown ? silentPaymentCode : paymentUri;
    if (!message) return;
    Share.open({ message }).catch(error => console.debug('Error sharing:', error));
  };

  // Round actions like the home's: an amount (on the address), the silent
  // payment code (ECDSA wallets; filled in its colour while it is shown) and share.
  const receiveActions: HomeAction[] = [];
  if (showAddress && !isSilentPaymentShown) {
    receiveActions.push({
      key: 'amount',
      label: loc.receive.action_amount,
      icon: 'request-quote',
      testID: 'SetCustomAmountButton',
      onPress: showCustomAmountModal,
    });
  }
  if (showAddress && silentPaymentWallet) {
    receiveActions.push({
      key: 'silent',
      label: isSilentPaymentShown ? loc.receive.show_address : loc.receive.silent_payments,
      icon: isSilentPaymentShown ? 'qr-code-2' : 'visibility-off',
      testID: 'SilentPaymentsButton',
      onPress: toggleSilentPayment,
      fill: isSilentPaymentShown ? SILENT_PAYMENT_ACCENT : undefined,
      tint: isSilentPaymentShown ? '#FFFFFF' : silentPaymentTint(isDarkTheme),
      loading: isSilentPaymentLoading,
    });
  }
  receiveActions.push({
    key: 'share',
    label: loc.receive.action_share,
    icon: 'share',
    testID: 'ReceiveShareButton',
    onPress: handleShareButtonPressed,
    disabled: !paymentUri,
  });

  return (
    <Animated.View layout={Layout.duration(200)} style={[styles.flex, stylesHook.root]}>
      <SafeAreaScrollView
        centerContent
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustsScrollIndicatorInsets
        automaticallyAdjustKeyboardInsets
        testID="ReceiveDetailsScrollView"
        style={stylesHook.root}
        contentContainerStyle={[styles.root, stylesHook.root]}
        keyboardShouldPersistTaps="always"
        onLayout={onScrollViewLayout}
      >
        {showAddress && renderReceiveCard()}
        {showReceiveSkeleton && renderReceiveSkeleton()}
        {showAddress && address !== undefined && (
          <HandOffComponent title={loc.send.details_address} type={HandOffActivityType.ReceiveOnchain} userInfo={{ address }} />
        )}
        {!!displayBalance && renderConfirmedBalance()}

        {!showAddress && !displayBalance && !showReceiveSkeleton && (
          <View style={styles.loadingContainer}>
            <BlueLoading />
          </View>
        )}

        <View style={styles.share}>
          <HomeActions actions={receiveActions} circleColor={cardBackgroundColor} />
        </View>
      </SafeAreaScrollView>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  root: {
    flexGrow: 1,
    justifyContent: 'space-between',
  },
  flex: {
    flex: 1,
  },
  scrollBody: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  share: {
    width: '100%',
    paddingHorizontal: 16,
    marginBottom: 24,
  },
  amount: {
    fontWeight: '600',
    fontSize: 36,
    textAlign: 'center',
  },
  label: {
    fontWeight: '600',
    textAlign: 'center',
    paddingBottom: 12,
  },
  cardPressable: {
    alignSelf: 'center',
    marginHorizontal: CARD_HORIZONTAL_MARGIN,
    marginTop: 56,
    marginBottom: 8,
  },
  receiveCard: {
    borderRadius: 26,
    paddingHorizontal: CARD_INTERNAL_PADDING,
    paddingTop: CARD_INTERNAL_PADDING,
    paddingBottom: 16,
    alignItems: 'center',
  },
  customAmountWrapper: {
    width: '100%',
    paddingHorizontal: 8,
    paddingTop: 8,
  },
  qrCardWrapper: {
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: QR_CARD_PADDING,
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.12,
    shadowRadius: 12,
    elevation: 4,
  },
  silentPaymentQrFrame: {
    borderWidth: SILENT_PAYMENT_FRAME_WIDTH,
    borderColor: SILENT_PAYMENT_ACCENT,
  },
  silentPaymentBadge: {
    backgroundColor: SILENT_PAYMENT_ACCENT,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 4,
    marginTop: 6,
    marginBottom: 12,
  },
  silentPaymentBadgeText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  qrPlaceholder: {
    borderRadius: 4,
  },
  cardSpacer: {
    height: 24,
  },
  addressRow: {
    alignSelf: 'stretch',
    marginHorizontal: -CARD_INTERNAL_PADDING,
    paddingHorizontal: 16,
    minHeight: 48,
    justifyContent: 'center',
  },
  loadingContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 40,
  },
});

export default ReceiveDetails;
