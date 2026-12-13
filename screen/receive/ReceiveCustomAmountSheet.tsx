import React, { useCallback, useMemo, useRef, useState } from 'react';
import { TextInput, View, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp, useNavigation, useRoute } from '@react-navigation/native';

import { AmountInput } from '../../components/AmountInput';
import { BlueSpacing20 } from '../../components/BlueSpacing';
import Button from '../../components/Button';
import { useTheme } from '../../components/themes';
import loc from '../../loc';
import { XnaUnit } from '../../models/xnaUnits';
import { amountFromInput } from '../../blue_modules/neurai/amounts';
import presentAlert from '../../components/Alert';
import { satoshiToXNA, fiatToXNA } from '../../blue_modules/currency';
import { ReceiveDetailsStackParamList } from '../../navigation/ReceiveDetailsStackParamList';

const ReceiveCustomAmountSheet = () => {
  const navigation = useNavigation<NativeStackNavigationProp<ReceiveDetailsStackParamList, 'ReceiveCustomAmount'>>();
  const route = useRoute<RouteProp<ReceiveDetailsStackParamList, 'ReceiveCustomAmount'>>();
  const { colors } = useTheme();

  const { request } = route.params;
  const [label, setLabel] = useState(request?.label ?? '');
  const [amount, setAmount] = useState(request?.amount ?? '');
  const [unit, setUnit] = useState<XnaUnit>(request?.unit ?? XnaUnit.XNA);
  const [fiatXna, setFiatXna] = useState(request?.unit === XnaUnit.LOCAL_CURRENCY ? request.xna : undefined);
  const latestLabel = useRef(label);

  const handleAmountChange = useCallback((value: string) => {
    setFiatXna(undefined);
    setAmount(value);
  }, []);

  const stylesHook = useMemo(
    () => ({
      customAmount: {
        borderColor: colors.formBorder,
        borderBottomColor: colors.formBorder,
        backgroundColor: colors.inputBackgroundColor,
      },
      customAmountText: {
        color: colors.foregroundColor,
      },
    }),
    [colors],
  );

  const handleLabelChange = useCallback((value: string) => {
    latestLabel.current = value;
    setLabel(value);
  }, []);

  const handleLabelEndEditing = useCallback((event: { nativeEvent: { text: string } }) => {
    latestLabel.current = event.nativeEvent.text ?? '';
  }, []);

  const handleSave = useCallback(() => {
    const resolvedLabel = latestLabel.current.trim();
    let xna: string | undefined;
    try {
      const value = amount.trim().replace(/\.$/, '');
      if (value) {
        const converted =
          unit === XnaUnit.SATS ? satoshiToXNA(value) : unit === XnaUnit.LOCAL_CURRENCY ? (fiatXna ?? fiatToXNA(value)) : value;
        const normalized = amountFromInput(converted, true);
        if (normalized !== '0') xna = normalized;
      }
    } catch {
      presentAlert({ title: loc.errors.error, message: loc.send.details_amount_field_is_not_valid });
      return;
    }
    const next = resolvedLabel || xna ? { label: resolvedLabel, amount, unit, xna } : undefined;
    navigation.popTo('ReceiveDetails', { request: next }, { merge: true });
  }, [amount, unit, fiatXna, navigation]);

  const handleReset = useCallback(() => {
    navigation.popTo('ReceiveDetails', { request: undefined }, { merge: true });
  }, [navigation]);

  return (
    <SafeAreaView style={styles.safeArea} edges={['bottom', 'left', 'right']}>
      <View style={styles.flex}>
        <AmountInput
          unit={unit}
          amount={amount}
          onChangeText={handleAmountChange}
          onAmountUnitChange={setUnit}
          fiatXna={fiatXna}
          onFiatConversion={setFiatXna}
        />
        <View style={[styles.customAmount, stylesHook.customAmount]}>
          <TextInput
            onChangeText={handleLabelChange}
            placeholderTextColor="#81868e"
            placeholder={loc.receive.details_label}
            value={label || ''}
            numberOfLines={1}
            onEndEditing={handleLabelEndEditing}
            style={[styles.customAmountText, stylesHook.customAmountText]}
            testID="CustomAmountDescription"
          />
        </View>
        <BlueSpacing20 />
        <BlueSpacing20 />
        <View style={styles.modalButtonContainer}>
          <View style={styles.modalButton}>
            <Button
              testID="CustomAmountResetButton"
              backgroundColor={colors.modalButton}
              buttonTextColor={colors.foregroundColor}
              title={loc.receive.reset}
              onPress={handleReset}
            />
          </View>
          <View style={styles.modalButtonSpacing} />
          <View style={styles.modalButton}>
            <Button
              testID="CustomAmountSaveButton"
              backgroundColor={colors.modalButton}
              buttonTextColor={colors.foregroundColor}
              title={loc.receive.details_create}
              onPress={handleSave}
            />
          </View>
        </View>
      </View>
    </SafeAreaView>
  );
};

export default ReceiveCustomAmountSheet;

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  customAmount: {
    flexDirection: 'row',
    borderWidth: 1.0,
    borderBottomWidth: 0.5,
    minHeight: 44,
    height: 44,
    marginHorizontal: 20,
    alignItems: 'center',
    marginVertical: 8,
    borderRadius: 4,
  },
  modalButton: {
    flex: 0.5,
  },
  modalButtonContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
    width: '100%',
  },
  modalButtonSpacing: {
    width: 16,
  },
  customAmountText: {
    flex: 1,
    marginHorizontal: 8,
    minHeight: 33,
  },
});
