import { ChevronRight, MapPin, Power, Settings, Shield } from 'lucide-react-native';
import { useEffect, useState, type ReactNode } from 'react';
import { useReducedMotion } from '@/ui/use-reduced-motion';
import {
  Animated,
  useAnimatedValue,
  Image,
  type ImageSourcePropType,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { VpnLocation } from '@/api/vexApi';
import { VexWordmark } from '@/components/vex-wordmark';
import { VexPressable } from '@/ui/vex-ui';
import { vexTheme } from '@/ui/vex-theme';
import type { ConnectionPhase } from '@/screens/home-screen-helpers';
import type { ServerSelectionMode } from '@/vpn/serverSelection';
import {
  homeConnectionPresentation,
  homeLocationBackdropKey,
  homeLocationCopy,
  type HomeLocationBackdropKey,
} from '@/screens/home-screen-visual';

const locationBackgrounds: Partial<Record<HomeLocationBackdropKey, ImageSourcePropType>> = {
  de: require('../../assets/locations/frankfurt-de.webp') as ImageSourcePropType,
  fi: require('../../assets/locations/helsinki-fi.webp') as ImageSourcePropType,
  nl: require('../../assets/locations/amsterdam-nl.webp') as ImageSourcePropType,
  ru: require('../../assets/locations/moscow-ru.webp') as ImageSourcePropType,
};

type LocationHomeHeroProps = {
  activeProtocol?: 'AmneziaWG' | 'VLESS';
  accountTierLabel?: string;
  children?: ReactNode;
  connectionPhase: ConnectionPhase;
  headerActions?: ReactNode;
  location?: VpnLocation;
  latencyText: string;
  onLocationPress: () => void;
  onPowerPress: () => void;
  onSettingsPress: () => void;
  powerButtonDisabled: boolean;
  protocolLabel?: 'AWG' | 'VLESS' | 'Авто';
  selectionMode: ServerSelectionMode;
};

export function LocationHomeHero({
  activeProtocol,
  accountTierLabel,
  children,
  connectionPhase,
  headerActions,
  location,
  latencyText,
  onLocationPress,
  onPowerPress,
  onSettingsPress,
  powerButtonDisabled,
  protocolLabel,
  selectionMode,
}: LocationHomeHeroProps) {
  const safeAreaInsets = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const largeText = fontScale > 1.3;
  const compact = height < 600;
  const availableWidth = Math.max(0, width - (safeAreaInsets.left ?? 0) - (safeAreaInsets.right ?? 0) - 48);
  const adaptivePower = largeText || availableWidth < 192;
  const presentation = homeConnectionPresentation(connectionPhase);
  const activationPending = connectionPhase === 'connecting' || connectionPhase === 'verifying';
  const tone = presentation.tone;
  const reduceMotion = useReducedMotion();
  const scale = useAnimatedValue(1);
  const pulse = useAnimatedValue(0);
  useEffect(() => {
    if (reduceMotion || powerButtonDisabled) scale.setValue(1);
  }, [powerButtonDisabled, reduceMotion, scale]);
  useEffect(() => {
    pulse.setValue(0);
    if (reduceMotion || adaptivePower || (tone !== 'busy' && tone !== 'connected')) return;
    const animation = Animated.loop(Animated.timing(pulse, {
      toValue: 1, duration: tone === 'busy' ? 1350 : 650, useNativeDriver: true, isInteraction: false,
    }), { iterations: tone === 'busy' ? 8 : 1 });
    animation.start();
    return () => animation.stop();
  }, [adaptivePower, pulse, reduceMotion, tone]);
  const press = (down: boolean) => {
    if (!reduceMotion) Animated.timing(scale, {
      toValue: down ? 0.96 : 1, duration: down ? 90 : 170, useNativeDriver: true, isInteraction: false,
    }).start();
  };
  const colors = vexTheme.colors;
  const accent = tone === 'connected' ? colors.success : tone === 'warning' ? colors.warning : colors.accent;
  const powerActionLabel = connectionPhase === 'connected' ? 'Отключить VPN'
    : connectionPhase === 'connecting' ? 'Отменить подключение'
    : activationPending ? presentation.helper : presentation.action;
  const latency = latencyText.replace(/(\d) (мс|ms)$/, '$1\u00a0$2');
  const locationCopy = location ? homeLocationCopy(location, latency, selectionMode) : null;
  const backgroundSource = locationBackgrounds[homeLocationBackdropKey(location)];
  const [loadedPhoto, setLoadedPhoto] = useState<ImageSourcePropType | undefined>(undefined);

  const content = (
    <View
      style={[
        styles.root,
        {
          paddingBottom: Math.max(safeAreaInsets.bottom, 24),
          paddingTop: safeAreaInsets.top,
          paddingLeft: 24 + (safeAreaInsets.left ?? 0),
          paddingRight: 24 + (safeAreaInsets.right ?? 0),
          ...(compact ? { minHeight: height } : null),
        },
      ]}
    >
      <View pointerEvents="none" style={styles.photoShade} />
      <View style={styles.header}>
        <View accessibilityLabel="VEX VPN" pointerEvents="none" style={largeText ? styles.adaptiveBrand : styles.brand}>
          <VexWordmark accessibilityHidden />
          {accountTierLabel ? <Text style={styles.brandTier}>· {accountTierLabel}</Text> : null}
        </View>
        <View style={styles.headerActions}>
          {headerActions}
          <VexPressable
            accessibilityLabel="Настройки"
            accessibilityRole="button"
            hitSlop={12}
            hoverStyle={styles.headerButtonPressed}
            onPress={onSettingsPress}
            style={styles.headerButton}
            title="Настройки"
          >
            <Settings color={colors.text} size={22} strokeWidth={1.75} />
          </VexPressable>
        </View>
      </View>

      <View style={[styles.portalStage, compact && styles.compactPortalStage]}>
        <Animated.View
          style={[
            styles.portalFrame,
            { transform: [{ scale }] },
            adaptivePower && [styles.adaptivePortalFrame, { width: Math.min(320, availableWidth) }],
            { borderColor: accent },
          ]}
        >
          {!adaptivePower ? (
            <Animated.View pointerEvents="none" style={[styles.signalRing, {
              borderColor: accent,
              opacity: pulse.interpolate({ inputRange: [0, 0.32, 1], outputRange: [0.2, 0.52, 0.2] }),
              transform: [{ scale: pulse.interpolate({ inputRange: [0, 0.5, 1], outputRange: [1, 1.09, 1] }) }],
            }]} />
          ) : null}
          <VexPressable
            accessibilityLabel={powerActionLabel}
            accessibilityHint={presentation.helper}
            accessibilityRole="button"
            accessibilityState={{ busy: activationPending, disabled: powerButtonDisabled }}
            disabled={powerButtonDisabled}
            hoverStyle={styles.portalPressed}
            onPress={onPowerPress}
            onPressIn={() => press(true)}
            onPressOut={() => press(false)}
            style={[styles.portalButton, adaptivePower && styles.adaptivePortalButton, powerButtonDisabled && !activationPending && styles.portalDisabled]}
            title={powerActionLabel}
          >
            <View pointerEvents="none" style={styles.shieldIcon}>
              <Shield color={accent} size={56} strokeWidth={1.75} />
              <Power color={accent} size={24} strokeWidth={1.75} style={styles.powerIcon} />
            </View>
            <Text style={styles.portalAction}>{presentation.action}</Text>
            <Text style={styles.portalHelper}>{presentation.helper}</Text>
          </VexPressable>
        </Animated.View>
      </View>

      <View style={styles.footer}>
        {children ? <View style={styles.notices}>{children}</View> : null}
        <VexPressable
          accessibilityLabel={`${locationCopy ? `Выбрать локацию. Сейчас ${locationCopy.city}` : 'Выбрать локацию'}${activeProtocol ? `. Активный протокол: ${activeProtocol}` : protocolLabel ? `. Выбранный протокол: ${protocolLabel}` : ''}`}
          accessibilityRole="button"
          disabled={powerButtonDisabled && !location}
          hoverStyle={styles.locationPressed}
          onPress={onLocationPress}
          style={styles.locationButton}
          title="Выбрать локацию"
        >
          {availableWidth >= 332 && !largeText ? (
            <View pointerEvents="none" style={styles.locationIcon}>
              <MapPin color={colors.accent} size={20} strokeWidth={1.75} />
            </View>
          ) : null}
          <View style={styles.locationCopy}>
            <View style={styles.locationTitleRow}>
              <Text style={styles.locationTitle}>{locationCopy?.city ?? 'Локация не выбрана'}</Text>
            </View>
            <View style={styles.locationMetaRow}>
              <Text style={styles.locationMeta}>
                {locationCopy?.countryAndLatency ?? 'Выберите доступный сервер'}
                {!activeProtocol && protocolLabel && protocolLabel !== 'Авто' ? <> · <Text testID="home-selected-protocol" style={styles.protocolLabel}>{protocolLabel}</Text></> : null}
              </Text>
            </View>
            {activeProtocol ? (
              <Text testID="home-active-protocol" style={[styles.autoProtocol, styles.activeProtocol]}>{activeProtocol}</Text>
            ) : protocolLabel === 'Авто' ? <Text testID="home-saved-protocol" style={styles.autoProtocol}>Протокол · Авто</Text> : null}
          </View>
          <ChevronRight color={colors.textSecondary} size={22} strokeWidth={1.75} />
        </VexPressable>
      </View>
    </View>
  );

  if (!backgroundSource) {
    return <View style={styles.fallbackBackground}>{content}</View>;
  }

  return (
    <View style={styles.background}>
      {/* Keep the loaded native image mounted while the next city decodes. */}
      {(loadedPhoto && loadedPhoto !== backgroundSource ? [loadedPhoto, backgroundSource] : [backgroundSource]).map(source => (
        <Image
          key={JSON.stringify(source)}
          accessible={false}
          pointerEvents="none"
          resizeMode="cover"
          source={source}
          fadeDuration={0}
          onLoad={source === backgroundSource && source !== loadedPhoto ? () => setLoadedPhoto(source) : undefined}
          style={styles.photo}
        />
      ))}
      {content}
    </View>
  );
}

const styles = StyleSheet.create({
  photo: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: '100%',
    height: '100%',
  },
  background: {
    flexGrow: 1,
    width: '100%',
  },
  fallbackBackground: {
    backgroundColor: '#111416',
    flexGrow: 1,
    width: '100%',
  },
  root: {
    flexGrow: 1,
    minHeight: 640,
    paddingBottom: 24,
    paddingHorizontal: 24,
  },
  photoShade: {
    backgroundColor: 'rgba(5, 13, 20, 0.39)',
    bottom: 0,
    left: 0,
    position: 'absolute',
    right: 0,
    top: 0,
  },
  header: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'flex-end',
    minHeight: 72,
    position: 'relative',
  },
  brand: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 8,
    justifyContent: 'center',
    left: 0,
    position: 'absolute',
    right: 0,
  },
  adaptiveBrand: {
    alignItems: 'center',
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  brandTier: {
    color: '#B7C0C3',
    fontSize: 12,
    fontWeight: '500',
  },
  headerActions: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 8,
  },
  headerButton: {
    alignItems: 'center',
    backgroundColor: 'rgba(12, 21, 28, 0.78)',
    borderRadius: 24,
    borderWidth: 1,
    borderColor: vexTheme.colors.lineStrong,
    height: 48,
    justifyContent: 'center',
    width: 48,
  },
  headerButtonPressed: {
    opacity: 0.68,
  },
  portalStage: {
    alignItems: 'center',
    flex: 1,
    justifyContent: 'center',
    minHeight: 280,
    paddingTop: 40,
  },
  compactPortalStage: {
    minHeight: 216,
    paddingTop: 0,
  },
  adaptivePortalFrame: {
    borderRadius: 32,
    height: 'auto',
    minHeight: 192,
    padding: 4,
  },
  adaptivePortalButton: {
    borderRadius: 28,
    height: 'auto',
    minHeight: 184,
    paddingVertical: 24,
    width: '100%',
  },
  portalFrame: {
    alignItems: 'center',
    backgroundColor: 'rgba(10, 21, 27, 0.97)',
    borderRadius: 96,
    borderWidth: 1,
    height: 192,
    justifyContent: 'center',
    width: 192,
  },
  signalRing: {
    position: 'absolute',
    width: 210,
    height: 210,
    borderRadius: 105,
    borderWidth: 3,
  },
  portalButton: {
    alignItems: 'center',
    borderRadius: 92,
    height: 184,
    justifyContent: 'center',
    paddingHorizontal: 24,
    width: 184,
  },
  portalPressed: {
    backgroundColor: 'rgba(242, 245, 245, 0.06)',
  },
  portalDisabled: {
    opacity: 0.48,
  },
  shieldIcon: {
    alignItems: 'center',
    height: 56,
    justifyContent: 'center',
    position: 'relative',
    width: 60,
  },
  powerIcon: {
    position: 'absolute',
  },
  portalAction: {
    color: '#F4FCFD',
    fontSize: 20,
    fontWeight: '600',
    marginTop: 8,
    textAlign: 'center',
  },
  portalHelper: {
    color: '#B7C0C3',
    fontSize: 14,
    lineHeight: 20,
    minHeight: 40,
    marginTop: 4,
    maxWidth: 168,
    paddingHorizontal: 2,
    textAlign: 'center',
  },
  footer: {
    gap: 12,
  },
  notices: {
    gap: 8,
  },
  locationButton: {
    alignItems: 'center',
    backgroundColor: 'rgba(13, 23, 30, 0.94)',
    borderRadius: 22,
    borderColor: vexTheme.colors.lineStrong,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 10,
    minHeight: 88,
    paddingHorizontal: 14,
    paddingVertical: 14,
  },
  locationPressed: {
    backgroundColor: 'rgba(17, 20, 22, 0.5)',
  },
  locationIcon: {
    alignItems: 'center',
    backgroundColor: vexTheme.colors.accentMuted,
    borderRadius: 20,
    height: 40,
    justifyContent: 'center',
    width: 40,
  },
  locationCopy: {
    flex: 1,
    minWidth: 0,
  },
  locationTitleRow: {
    alignItems: 'center',
    flexDirection: 'row',
  },
  locationTitle: {
    color: '#F4FCFD',
    flexShrink: 1,
    fontSize: 20,
    fontWeight: '500',
  },
  locationMetaRow: {
    alignItems: 'center',
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: 8,
    rowGap: 4,
    marginTop: 4,
  },
  locationMeta: {
    color: '#B7C0C3',
    flexShrink: 1,
    fontSize: 14,
    lineHeight: 20,
    fontVariant: ['tabular-nums'],
  },
  activeProtocol: { color: vexTheme.colors.success },
  autoProtocol: {
    color: vexTheme.colors.accentStrong,
    fontSize: 13,
    lineHeight: 18,
    marginTop: 2,
  },
  protocolLabel: {
    color: '#B7C0C3',
    fontSize: 15,
    fontWeight: '500',
  },
});
