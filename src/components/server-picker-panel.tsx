import React from 'react';
import { Alert, Animated, Modal, Platform, ScrollView, StyleSheet, Text, View, useAnimatedValue } from 'react-native';
import * as SecureStore from '@/native/secureStore';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useReducedMotion } from '@/ui/use-reduced-motion';

import type { VpnLocation } from '@/api/vexApi';
import { VexPressable } from '@/ui/vex-ui';
import type { ServerSelectionMode } from '@/vpn/serverSelection';
import {
  locationStatusText,
} from '../screens/home-screen-helpers';
import {
  groupVpnLocationsByCountry,
  serverPickerCountryHint,
  serverPickerLocationTitle,
  serverPickerRowPresentation,
} from '../screens/server-picker-interactions';

export interface ServerPickerModalProps {
  isRefreshing?: boolean;
  refreshError?: unknown;
  onRetry?: () => void;
  isVpnBusy: boolean;
  locations: VpnLocation[];
  selectedLatencyText?: string;
  selectionMode: ServerSelectionMode;
  selectedLocationId: string;
  visible: boolean;
  onAutoSelect: () => void;
  onClose: () => void;
  onSelect: (locationId: string) => void;
}

const favoritesKey = 'vex.settings.favoriteCountries.v1';
type ServerPickerContentProps = Omit<ServerPickerModalProps, 'visible' | 'onClose'> & {
  favorites?: string[];
  onFavorite?: (code: string) => void;
};

export const ServerPickerModal = React.memo(function ServerPickerModal({
  visible,
  onClose,
  ...props
}: ServerPickerModalProps) {
  const startY = React.useRef(0);
  const [favorites, setFavorites] = React.useState<string[] | null>(null);
  const saving = React.useRef(false);
  React.useEffect(() => {
    if (Platform.OS !== 'android') return;
    let active = true;
    SecureStore.getItemAsync(favoritesKey).then(raw => {
      const saved: unknown = JSON.parse(raw ?? '[]');
      if (active) setFavorites(Array.isArray(saved) ? saved.filter(code => typeof code === 'string') : []);
    }).catch(() => { if (active) setFavorites([]); });
    return () => { active = false; };
  }, []);
  const toggleFavorite = React.useCallback(async (code: string) => {
    if (!favorites || saving.current) return;
    const next = favorites.includes(code) ? favorites.filter(item => item !== code) : [code, ...favorites];
    saving.current = true;
    setFavorites(next);
    try {
      await SecureStore.setItemAsync(favoritesKey, JSON.stringify(next));
    } catch {
      setFavorites(favorites);
      Alert.alert('Не удалось сохранить избранное');
    } finally {
      saving.current = false;
    }
  }, [favorites]);
  const progress = useAnimatedValue(0);
  const reduceMotion = useReducedMotion();
  const insets = useSafeAreaInsets();
  React.useEffect(() => {
    if (Platform.OS !== 'android') return;
    const toValue = visible ? 1 : 0;
    if (reduceMotion) {
      progress.setValue(toValue);
      return;
    }
    const animation = Animated.timing(progress, {
      toValue, duration: visible ? 220 : 160, useNativeDriver: true, isInteraction: false,
    });
    animation.start();
    return () => animation.stop();
  }, [progress, reduceMotion, visible]);

  const panel = (
      <Animated.View style={[styles.backdrop, Platform.OS === 'android' && { opacity: progress }]}>
        <VexPressable
          accessibilityLabel="Закрыть выбор локации"
          accessibilityRole="button"
          onPress={onClose}
          style={styles.dismissArea}
        />
        <Animated.View style={[styles.sheet, Platform.OS === 'android' && {
          paddingBottom: insets.bottom,
          transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [52, 0] }) }],
        }]} testID="server-picker-sheet">
          <View
            style={styles.grip}
            onStartShouldSetResponder={() => true}
            onResponderGrant={event => { startY.current = event.nativeEvent.pageY; }}
            onResponderRelease={event => {
              if (event.nativeEvent.pageY - startY.current > 36) onClose();
            }}
          >
            <View style={styles.handle} />
          </View>
          <ScrollView bounces={false} showsVerticalScrollIndicator={false}>
            <ServerPickerContent {...props} favorites={favorites ?? undefined} onFavorite={favorites ? toggleFavorite : undefined} />
          </ScrollView>
        </Animated.View>
      </Animated.View>
  );
  if (Platform.OS !== 'android') {
    return <Modal animationType="fade" onRequestClose={onClose} transparent visible={visible}>{panel}</Modal>;
  }
  return (
    <View testID="server-picker-layer" style={StyleSheet.absoluteFill}
      pointerEvents={visible ? 'auto' : 'none'}
      importantForAccessibility={visible ? 'yes' : 'no-hide-descendants'}>
      {panel}
    </View>
  );
});

export const ServerPickerContent = React.memo(function ServerPickerContent({
  favorites,
  onFavorite,
  isRefreshing,
  refreshError,
  onRetry,
  isVpnBusy,
  locations,
  selectedLatencyText,
  selectedLocationId,
  selectionMode,
  onAutoSelect,
  onSelect,
}: ServerPickerContentProps) {
  const countryGroups = React.useMemo(() => {
    const groups = groupVpnLocationsByCountry(locations);
    if (!favorites?.length) return groups;
    const rank = (code: string) => {
      const index = favorites.indexOf(code);
      return index < 0 ? favorites.length : index;
    };
    return groups.sort((a, b) => rank(a.countryCode) - rank(b.countryCode));
  }, [locations, favorites]);
  const [expandedCountryCode, setExpandedCountryCode] = React.useState<string | null>(null);

  return (
    <View style={styles.content}>
      <Text style={styles.title}>Серверы</Text>
      <ServerPickerRow
        disabled={isVpnBusy || countryGroups.length === 0}
        leading="↻"
        onPress={onAutoSelect}
        selected={selectionMode === 'auto'}
        supportingText="Лучший сервер среди всех стран"
        testID="server-picker-auto"
        title="Автоматически"
      />
      {countryGroups.map((group) => {
        const countrySelected = selectionMode === 'manual'
          && group.locations.some((location) => location.id === selectedLocationId);
        const expanded = expandedCountryCode === group.countryCode;
        const bestLocation = group.bestLocation;
        const bestPresentation = bestLocation ? serverPickerRowPresentation(bestLocation, {
          busy: isVpnBusy,
          selected: bestLocation.id === selectedLocationId,
          selectedLatencyText,
        }) : null;
        const serverCount = group.locations.length;
        return (
          <View key={group.countryCode} style={[styles.countryCard, countrySelected && styles.countryCardSelected]}>
            <View style={styles.countryHeader}>
              <View style={styles.countryAction}>
                <ServerPickerRow
                  disabled={!bestLocation || Boolean(bestPresentation?.disabled)}
                  leading={Platform.OS === 'android' ? group.countryCode : group.flagEmoji || group.countryCode}
                  onPress={() => {
                    if (serverCount === 1 && bestLocation) {
                      onSelect(bestLocation.id);
                      return;
                    }
                    setExpandedCountryCode(expanded ? null : group.countryCode);
                  }}
                  selected={serverCount === 1 && countrySelected}
                  supportingText={bestLocation
                    ? serverPickerCountryHint(serverCount, bestPresentation?.latency ?? '-- мс')
                    : 'Нет доступных серверов'}
                  testID={`server-picker-country-${group.countryCode.toLowerCase()}`}
                  title={group.title}
                  trailing={serverCount > 1 ? `${countrySelected ? '✓  ' : ''}${expanded ? '⌃' : '⌄'}` : undefined}
                />
              </View>
              {onFavorite ? (
                <VexPressable
                  testID={`favorite-${group.countryCode.toLowerCase()}`}
                  accessibilityRole="checkbox"
                  accessibilityLabel={`${group.title} в избранном`}
                  accessibilityState={{checked: !!favorites?.includes(group.countryCode)}}
                  onPress={() => onFavorite(group.countryCode)}
                  style={styles.favorite}
                >
                  <Text style={styles.star}>{favorites?.includes(group.countryCode) ? '★' : '☆'}</Text>
                </VexPressable>
              ) : null}
            </View>
            {expanded ? group.locations.map((location, index) => {
              const selected = selectionMode === 'manual' && location.id === selectedLocationId;
              const presentation = serverPickerRowPresentation(location, {
                busy: isVpnBusy,
                selected,
                selectedLatencyText,
              });
              return (
                <ServerPickerRow
                  accessibilityLabel={presentation.accessibilityLabel}
                  disabled={presentation.disabled}
                  key={location.id}
                  leading="•"
                  onPress={() => onSelect(location.id)}
                  selected={presentation.selected}
                  supportingText={`${locationStatusText(location)} · ${presentation.latency}${location.id === bestLocation?.id ? ' · лучший' : ''}`}
                  testID={`server-picker-${location.id}`}
                  title={serverPickerLocationTitle(location, index + 1)}
                />
              );
            }) : null}
          </View>
        );
      })}
      {countryGroups.length === 0 ? (
        onRetry ? <ServerPickerRow
          disabled={isVpnBusy || Boolean(isRefreshing)}
          leading="↻"
          onPress={onRetry}
          selected={false}
          supportingText={refreshError ? 'Не удалось обновить список' : 'Список серверов пока пуст'}
          testID="server-picker-retry"
          title={isRefreshing ? 'Обновляем…' : 'Повторить'}
        /> : <Text accessibilityRole="alert" style={styles.empty}>Серверы временно недоступны. Попробуйте снова позже.</Text>
      ) : null}
    </View>
  );
});

function ServerPickerRow({
  accessibilityLabel,
  disabled,
  leading,
  onPress,
  selected,
  supportingText,
  testID,
  title,
  trailing,
}: {
  accessibilityLabel?: string;
  disabled: boolean;
  leading: string;
  onPress: () => void;
  selected: boolean;
  supportingText: string;
  testID: string;
  title: string;
  trailing?: string;
}) {
  return (
    <VexPressable
      accessibilityLabel={accessibilityLabel ?? `${title}. ${supportingText}`}
      accessibilityState={{ selected, disabled }}
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={[styles.row, selected && styles.rowSelected, disabled && styles.rowDisabled]}
      testID={testID}
    >
      <Text style={styles.leading}>{leading}</Text>
      <View style={styles.rowCopy}>
        <Text style={styles.rowTitle}>{title}</Text>
        <Text style={styles.rowMeta}>{supportingText}</Text>
      </View>
      <Text style={styles.trailing}>{selected ? '✓' : trailing ?? ''}</Text>
    </VexPressable>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    backgroundColor: 'rgba(0, 8, 11, 0.48)',
    flex: 1,
    justifyContent: 'flex-end',
  },
  dismissArea: {
    flex: 1,
  },
  sheet: {
    alignSelf: 'center',
    backgroundColor: '#0D171E',
    borderColor: 'rgba(121,239,247,0.18)',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderWidth: 1,
    maxHeight: '78%',
    maxWidth: 430,
    overflow: 'hidden',
    width: '100%',
  },
  grip: { height: 36, justifyContent: 'center' },
  handle: {
    alignSelf: 'center',
    backgroundColor: 'rgba(205,229,233,0.32)',
    borderRadius: 999,
    height: 4,
    width: 42,
  },
  content: {
    paddingBottom: 22,
    paddingHorizontal: 20,
    paddingTop: 0,
  },
  countryCard: {
    borderColor: 'rgba(103,232,249,0.12)',
    borderRadius: 18,
    borderWidth: 1,
    marginTop: 8,
    overflow: 'hidden',
  },
  countryCardSelected: {
    borderColor: 'rgba(103,232,249,0.34)',
  },
  empty: {
    color: '#A7B9BD',
    fontSize: 14,
    lineHeight: 20,
    paddingHorizontal: 8,
    paddingVertical: 20,
  },
  title: {
    color: '#F4FCFD',
    fontSize: 26,
    fontWeight: '600',
    marginTop: 5,
  },
  countryHeader: { flexDirection: 'row', alignItems: 'center' },
  countryAction: { flex: 1, minWidth: 0 },
  favorite: { width: 48, minHeight: 56, alignItems: 'center', justifyContent: 'center' },
  star: { fontSize: 24, color: '#F3C969' },
  row: {
    alignItems: 'center',
    borderBottomColor: 'rgba(159, 218, 223, 0.12)',
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    minHeight: 68,
    paddingHorizontal: 8,
  },
  rowSelected: {
    backgroundColor: 'rgba(67,217,231,0.1)',
    borderRadius: 16,
  },
  rowDisabled: {
    opacity: 0.5,
  },
  leading: {
    color: '#67E8F9',
    fontSize: Platform.OS === 'android' ? 16 : 25,
    textAlign: 'center',
    width: 42,
  },
  rowCopy: {
    flex: 1,
    paddingHorizontal: 8,
  },
  rowTitle: {
    color: '#F4FCFD',
    fontSize: 16,
    fontWeight: '600',
  },
  rowMeta: {
    color: '#A7B9BD',
    fontSize: 13,
    marginTop: 3,
  },
  trailing: {
    color: '#67E8F9',
    fontSize: 21,
    fontWeight: '800',
    minWidth: 28,
    textAlign: 'center',
  },
});
