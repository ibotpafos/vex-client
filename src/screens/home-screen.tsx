import { ServiceNotice } from "@/components/service-notice";
import { StatusBar } from 'expo-status-bar';
import { router, useFocusEffect } from 'expo-router';
import React, { useState, useTransition } from 'react';
import { BackHandler, Platform, ScrollView, Text, View } from 'react-native';

import type { VpnLocation } from '@/api/vexApi';
import { LocationHomeHero } from '@/components/location-home-hero';
import { TrafficQuotaSummary } from '@/components/traffic-quota-summary';
import { shouldShowHomeTrafficQuota } from '@/components/traffic-quota-presentation';
import { SubscriptionRenewalCard } from '@/components/subscription-renewal-card';
import { MobileUpdateNoticeBanner, UpdateCenterButton } from '@/components/update-center';
import { useRenderProfilerMark } from '@/debug/render-profiler';
import { playSelectionHaptic } from '@/native/haptics';
import { VexNativeActivityIndicator } from '@/ui/native-activity-indicator';
import { VexPressable } from '@/ui/vex-ui';
import { useVpnConnectionContext } from '@/vpn/vpn-connection-context';

import { ServerPickerModal } from '../components/server-picker-modal';
import { serverPickerActionForSource } from './server-picker-interactions';
import { styles } from './home-screen.styles';

export const HomeScreen = React.memo(function HomeScreen() {
  useRenderProfilerMark('HomeScreen');
  const {
    session,
    accountTierLabel,
    trafficQuota,
    entitlementState,
    vpnError,
    vpnStatus,
    isVpnBusy,
    isKeyRotationBusy,
    isUpdateCenterVisible,
    serverSelectionMode,
    selectedLocationId,
    connectionPhase,
    activeProfile,
    selectedLocation,
    selectedLatencyText,
    transport,
    areVpnPreferencesHydrated,
    powerButtonDisabled,
    handlePowerPress,
    handleRotateKeyPress,
    handleLocationPress,
    handleAutoServerSelectionPress,
    availableLocations,
    isLocationsRefreshing,
    locationsRefreshError,
    refreshLocationsForPicker,
    retryLocations,
    openUpdateCenter,
    closeUpdateCenter,
    refreshVpnPreferences,
  } = useVpnConnectionContext();
  useFocusEffect(React.useCallback(() => {
    void refreshVpnPreferences().catch(() => undefined);
  }, [refreshVpnPreferences]));
  const [isServerPickerVisible, setIsServerPickerVisible] = useState(false);
  useFocusEffect(React.useCallback(() => {
    if (Platform.OS !== 'android' || !isServerPickerVisible) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      setIsServerPickerVisible(false);
      return true;
    });
    return () => back.remove();
  }, [isServerPickerVisible]));
  const [serverPickerSnapshot, setServerPickerSnapshot] = useState<{
    latencyText: string;
    locations: VpnLocation[];
  } | null>(null);
  const [, startTransition] = useTransition();

  function openServerPicker() {
    if (serverPickerActionForSource('all_locations') !== 'open_picker') {
      return;
    }
    setServerPickerSnapshot({
      latencyText: selectedLatencyText,
      locations: availableLocations.map((location) => ({ ...location })),
    });
    void refreshLocationsForPicker().catch(() => undefined);
    startTransition(() => setIsServerPickerVisible(true));
  }

  return (
    <View style={styles.screen}>
      <View style={styles.shell}>
      {Platform.OS !== 'android' ? <StatusBar style="light" /> : null}
      {!session ? (
        <View style={styles.centerState}>
          <VexNativeActivityIndicator color="#43D9E7" size="large" />
          <Text style={styles.centerStateText}>Загружаем VEX</Text>
        </View>
      ) : (
        <HomeBody covered={isServerPickerVisible}>
        <LocationHomeHero
          accountTierLabel={accountTierLabel ?? undefined}
          connectionPhase={connectionPhase}
          headerActions={(
            <UpdateCenterButton
              visible={isUpdateCenterVisible}
              onClose={closeUpdateCenter}
              onOpen={openUpdateCenter}
            />
          )}
          latencyText={selectedLatencyText}
          location={selectedLocation}
          activeProtocol={Platform.OS === 'android' && connectionPhase === 'connected'
            ? vpnStatus.transport === 'vless' ? 'VLESS' : 'AmneziaWG'
            : undefined}
          protocolLabel={Platform.OS === 'android' && areVpnPreferencesHydrated
            ? transport === 'auto' ? (connectionPhase === 'connected' ? undefined : 'Авто') : transport === 'vless' ? 'VLESS' : 'AWG'
            : undefined}
          onLocationPress={openServerPicker}
          onPowerPress={handlePowerPress}
          onSettingsPress={() => {
            playSelectionHaptic();
            router.push('/(app)/settings');
          }}
          powerButtonDisabled={powerButtonDisabled}
          selectionMode={serverSelectionMode}
        >
          <ServiceNotice />
          <MobileUpdateNoticeBanner onOpen={openUpdateCenter} />
          {trafficQuota && shouldShowHomeTrafficQuota(trafficQuota) ? <TrafficQuotaSummary quota={trafficQuota} /> : null}
          {Platform.OS === 'android' ? <SubscriptionRenewalCard entitlement={entitlementState} /> : null}
          {activeProfile?.rotationRequired ? (
            <VexPressable
              disabled={isKeyRotationBusy || isVpnBusy}
              onPress={handleRotateKeyPress}
              style={styles.rotationNotice}
              hoverStyle={{ opacity: 0.86 }}
              title="Обновить ключи VPN"
            >
              <Text numberOfLines={2} style={styles.vpnNoticeText}>
                {isKeyRotationBusy ? 'Обновляем VPN-ключ...' : 'Ключ устарел · обновить'}
              </Text>
            </VexPressable>
          ) : null}
          {availableLocations.length === 0 ? (
            <Text accessibilityRole="alert" style={styles.vpnErrorText}>
              Нет доступных серверов. Обновите список.
            </Text>
          ) : null}
          {vpnError ? <Text numberOfLines={2} style={styles.vpnErrorText}>{vpnError}</Text> : null}
        </LocationHomeHero>
        </HomeBody>
      )}
      <ServerPickerModal
        isVpnBusy={isVpnBusy}
        isRefreshing={isLocationsRefreshing}
        locations={serverPickerSnapshot?.locations ?? availableLocations}
        refreshError={locationsRefreshError}
        selectedLatencyText={serverPickerSnapshot?.latencyText ?? selectedLatencyText}
        selectionMode={serverSelectionMode}
        selectedLocationId={selectedLocationId}
        visible={isServerPickerVisible}
        onAutoSelect={() => {
          startTransition(() => setIsServerPickerVisible(false));
          void handleAutoServerSelectionPress(false);
        }}
        onClose={() => {
          startTransition(() => setIsServerPickerVisible(false));
        }}
        onRetry={() => {
          void retryLocations().catch(() => undefined);
        }}
        onSelect={(locationId) => {
          startTransition(() => setIsServerPickerVisible(false));
          void handleLocationPress(locationId, false);
        }}
      />
      </View>
    </View>
  );
});

// The renewal notice must not push location/help controls outside a small
// screen or a large-font viewport on any platform.
function HomeBody({ children, covered }: React.PropsWithChildren<{ covered: boolean }>) {
  return (
    <ScrollView importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'} style={{flex: 1}} contentContainerStyle={{flexGrow: 1}} showsVerticalScrollIndicator={false}>
      {children}
    </ScrollView>
  );
}
