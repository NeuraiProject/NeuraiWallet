import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Text,
  Image,
  LayoutAnimation,
  NativeSyntheticEvent,
  Pressable,
  StyleSheet,
  TextInput,
  TextInputProps,
  TextInputSelectionChangeEventData,
  TouchableOpacity,
  View,
} from 'react-native';
import Badge from './Badge';
import presentAlert from './Alert';
import Icon from './Icon';
import BigNumber from 'bignumber.js';
import dayjs from 'dayjs';

import {
  CurrencyRate,
  fiatToXNA,
  getCurrencySymbol,
  isRateOutdated,
  mostRecentFetchedRate,
  satoshiToXNA,
  updateExchangeRate,
} from '../blue_modules/currency';
import { BlueText } from '../BlueComponents';
import loc, { formatBalancePlain, formatBalanceWithoutSuffix, removeTrailingZeros } from '../loc';
import { XnaUnit } from '../models/xnaUnits';
import { useTheme } from './themes';

type AmountInputProps = Omit<TextInputProps, 'onChangeText' | 'value'> & {
  /**
   * Whether the input is in a loading state
   */
  isLoading?: boolean;
  /**
   * Whether the input is disabled
   */
  disabled?: boolean;
  /**
   * The current amount value as a string in the current unit denomination
   * e.g. '0.001' or '9.43' or '10000'
   */
  amount?: string;
  /**
   * The current unit of the amount (XNA, SATS, LOCAL_CURRENCY)
   */
  unit: XnaUnit;
  /**
   * Callback that returns currently typed amount in current denomination
   * e.g. 0.001 or 10000 or $9.34 (xna, sat, fiat)
   */
  onChangeText: (text: string) => void;
  /**
   * Callback that's fired to notify of currently selected denomination
   * Returns a XnaUnit value
   */
  onAmountUnitChange: (unit: XnaUnit) => void;
  /** Preserve exact XNA only while the generated fiat text is unedited. */
  fiatXna?: string;
  onFiatConversion?: (xna: string) => void;
};

export const AmountInput: React.FC<AmountInputProps> = props => {
  const textInputRef = useRef<TextInput>(null);
  const { colors } = useTheme();
  const {
    amount: input,
    onChangeText,
    unit,
    onAmountUnitChange,
    disabled = false,
    isLoading = false,
    fiatXna,
    onFiatConversion,
    ...otherProps
  } = props;
  const amount = input || '0';
  const [isRateBeingUpdatedLocal, setIsRateBeingUpdatedLocal] = useState(false);
  const [outdatedRefreshRate, setOutdatedRefreshRate] = useState<CurrencyRate | undefined>();

  const maxLength = unit === XnaUnit.XNA ? 20 : 19;

  const secondaryDisplayCurrency = useMemo(() => {
    switch (unit) {
      case XnaUnit.XNA: {
        const sat = new BigNumber(amount || '0').multipliedBy(100000000).integerValue(BigNumber.ROUND_DOWN).toFixed();
        return formatBalanceWithoutSuffix(sat, XnaUnit.LOCAL_CURRENCY, false);
      }
      case XnaUnit.SATS:
        return formatBalanceWithoutSuffix(amount || '0', XnaUnit.LOCAL_CURRENCY, false);
      case XnaUnit.LOCAL_CURRENCY: {
        try {
          const xna = fiatXna ?? fiatToXNA(amount);
          return `${removeTrailingZeros(xna)} ${loc.units[XnaUnit.XNA]}`;
        } catch {
          return '...';
        }
      }
    }
  }, [amount, unit, fiatXna]);

  useEffect(() => {
    (async () => {
      if (await isRateOutdated()) {
        LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
        const recent = await mostRecentFetchedRate();
        setOutdatedRefreshRate(recent);
      }
    })();
  }, []);

  const updateRate = useCallback(async () => {
    setIsRateBeingUpdatedLocal(true);
    try {
      await updateExchangeRate();
    } finally {
      setIsRateBeingUpdatedLocal(false);
      if (await isRateOutdated()) {
        const recent = await mostRecentFetchedRate();
        setOutdatedRefreshRate(recent);
      } else {
        setOutdatedRefreshRate(undefined);
      }
    }
  }, []);

  const changeAmountUnit = useCallback(() => {
    if (unit === XnaUnit.XNA) {
      const sats = new BigNumber(amount).multipliedBy(100000000);
      if (!sats.isInteger()) {
        presentAlert({ title: loc.errors.error, message: loc.send.details_amount_field_is_not_valid });
        return;
      }
      onChangeText(sats.toFixed());
      onAmountUnitChange(XnaUnit.SATS);
    } else if (unit === XnaUnit.SATS) {
      const fiat = formatBalancePlain(amount, XnaUnit.LOCAL_CURRENCY);
      if (fiat === '...') {
        onChangeText(satoshiToXNA(amount));
        onAmountUnitChange(XnaUnit.XNA);
        return;
      }
      onChangeText(fiat);
      onFiatConversion?.(satoshiToXNA(amount));
      onAmountUnitChange(XnaUnit.LOCAL_CURRENCY);
    } else {
      let xna: string;
      try {
        xna = fiatXna ?? fiatToXNA(amount);
      } catch {
        presentAlert({ title: loc.errors.error, message: loc.send.details_amount_field_is_not_valid });
        return;
      }
      onChangeText(removeTrailingZeros(xna));
      onAmountUnitChange(XnaUnit.XNA);
    }
  }, [amount, onChangeText, onAmountUnitChange, unit, fiatXna, onFiatConversion]);

  const handleTextInputOnPress = useCallback(() => {
    textInputRef?.current?.focus();
  }, []);

  const handleChangeText = useCallback(
    (text: string) => {
      const normalized = text.trim().replace(',', '.');
      const pattern = unit === XnaUnit.SATS ? /^\d*$/ : /^\d*(?:\.\d*)?$/;
      if (!pattern.test(normalized)) return;
      // Do not turn a paste like "1.5" sats into 15 sats.
      onChangeText(normalized.replace(/^0+(?=\d)/, '').replace(/^\./, '0.'));
    },
    [onChangeText, unit],
  );

  const handleSelectionChange = useCallback(
    (event: NativeSyntheticEvent<TextInputSelectionChangeEventData>) => {
      const { selection } = event.nativeEvent;
      if (selection.start !== selection.end || selection.start !== amount.length) {
        textInputRef.current?.setNativeProps({ selection: { start: amount.length, end: amount.length } });
      }
    },
    [amount],
  );

  const stylesHook = StyleSheet.create({
    center: { padding: 15 },
    localCurrency: { color: disabled ? colors.buttonDisabledTextColor : colors.alternativeTextColor2 },
    input: { color: disabled ? colors.buttonDisabledTextColor : colors.alternativeTextColor2, fontSize: amount.length > 10 ? 20 : 36 },
    cryptoCurrency: { color: disabled ? colors.buttonDisabledTextColor : colors.alternativeTextColor2 },
  });

  return (
    <Pressable accessibilityRole="button" accessibilityLabel={loc._.enter_amount} disabled={disabled} onPress={handleTextInputOnPress}>
      <View style={styles.root}>
        {!disabled && <View style={[styles.center, stylesHook.center]} />}
        <View style={styles.flex}>
          <View style={styles.container}>
            {unit === XnaUnit.LOCAL_CURRENCY && (
              <Text style={[styles.localCurrency, stylesHook.localCurrency]}>{getCurrencySymbol() + ' '}</Text>
            )}
            <TextInput
              onSelectionChange={handleSelectionChange}
              testID="XnaAmountInput"
              keyboardType="numeric"
              onChangeText={handleChangeText}
              placeholder="0"
              maxLength={maxLength}
              ref={textInputRef}
              editable={!isLoading && !disabled}
              value={amount}
              placeholderTextColor={disabled ? colors.buttonDisabledTextColor : colors.alternativeTextColor2}
              style={[styles.input, stylesHook.input]}
              {...otherProps}
            />
            {unit !== XnaUnit.LOCAL_CURRENCY && (
              <Text style={[styles.cryptoCurrency, stylesHook.cryptoCurrency]}>{' ' + loc.units[unit]}</Text>
            )}
          </View>
          <View style={styles.secondaryRoot}>
            <Text style={styles.secondaryText} selectable>
              {secondaryDisplayCurrency}
            </Text>
          </View>
        </View>
        {!disabled && (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={loc._.change_input_currency}
            testID="changeAmountUnitButton"
            style={styles.changeAmountUnit}
            onPress={changeAmountUnit}
          >
            <Image source={require('../img/round-compare-arrows-24-px.png')} />
          </TouchableOpacity>
        )}
      </View>
      {outdatedRefreshRate && (
        <View style={styles.outdatedRateContainer}>
          <Badge badgeStyle={styles.warningBadge} />
          <View style={styles.spacing8} />
          <BlueText>{loc.formatString(loc.send.outdated_rate, { date: dayjs(outdatedRefreshRate.LastUpdated).format('l LT') })}</BlueText>
          <View style={styles.spacing8} />
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={loc._.refresh}
            onPress={updateRate}
            disabled={isRateBeingUpdatedLocal}
            style={isRateBeingUpdatedLocal ? styles.disabledButton : styles.enabledButon}
          >
            <Icon name="arrows-rotate" type="font-awesome-6" size={16} color={colors.buttonAlternativeTextColor} />
          </TouchableOpacity>
        </View>
      )}
    </Pressable>
  );
};

const styles = StyleSheet.create({
  root: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  center: {
    alignSelf: 'center',
  },
  flex: {
    flex: 1,
  },
  spacing8: {
    width: 8,
  },
  warningBadge: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#fc990e',
  },
  disabledButton: {
    opacity: 0.5,
  },
  enabledButon: {
    opacity: 1,
  },
  outdatedRateContainer: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    margin: 16,
  },
  container: {
    flexDirection: 'row',
    alignContent: 'space-between',
    justifyContent: 'center',
    paddingTop: 16,
    paddingBottom: 2,
  },
  localCurrency: {
    fontSize: 18,
    marginHorizontal: 4,
    fontWeight: 'bold',
    alignSelf: 'center',
    justifyContent: 'center',
  },
  input: {
    fontWeight: 'bold',
  },
  cryptoCurrency: {
    fontSize: 15,
    marginHorizontal: 4,
    fontWeight: '600',
    alignSelf: 'center',
    justifyContent: 'center',
  },
  secondaryRoot: {
    alignItems: 'center',
    marginBottom: 22,
  },
  secondaryText: {
    fontSize: 16,
    color: '#9BA0A9',
    fontWeight: '600',
  },
  changeAmountUnit: {
    alignSelf: 'center',
    marginRight: 16,
    paddingLeft: 16,
    paddingVertical: 16,
  },
});
