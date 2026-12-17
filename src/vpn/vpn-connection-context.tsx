import React, { createContext } from 'react';
import { DeviceEventEmitter, Platform } from 'react-native';
import { getVpnStatus, publishQuickAction } from '@/native/vexVpn';
import { canRunQuickAction } from './quickAction';

import { useVpnConnection } from '@/vpn/useVpnConnection';

type VpnConnectionValue = ReturnType<typeof useVpnConnection>;

const VpnConnectionContext = createContext<VpnConnectionValue | null>(null);

export function VpnConnectionProvider({ children }: React.PropsWithChildren) {
  const value = useVpnConnection();
  const { session, connectionPhase, powerButtonDisabled, isVpnBusy, isKeyRotationBusy,
    areVpnPreferencesHydrated, handlePowerPress } = value;
  const action = !session || !areVpnPreferencesHydrated || powerButtonDisabled || isVpnBusy || isKeyRotationBusy
    ? 'open' : connectionPhase === 'idle' ? 'connect' : connectionPhase === 'connected' ? 'disconnect' : 'open';
  const inFlight = React.useRef(false);
  React.useEffect(() => {
    if (Platform.OS !== 'android') return;
    let active = true;
    const subscription = DeviceEventEmitter.addListener('VexQuickAction', async (request: string) => {
      if (request !== action || action === 'open' || inFlight.current) return;
      inFlight.current = true;
      try {
        const status = await getVpnStatus({ fresh: true }).catch(() => null);
        if (active && status && canRunQuickAction(request, connectionPhase, status)) await handlePowerPress();
      } finally {
        inFlight.current = false;
      }
    });
    return () => { active = false; subscription.remove(); };
  }, [action, connectionPhase, handlePowerPress]);
  React.useEffect(() => { publishQuickAction(action); }, [action]);
  React.useEffect(() => () => publishQuickAction('open'), []);
  return (
    <VpnConnectionContext.Provider value={value}>
      {children}
    </VpnConnectionContext.Provider>
  );
}

export function useVpnConnectionContext() {
  const value = React.use(VpnConnectionContext);
  if (!value) {
    throw new Error('useVpnConnectionContext must be used inside VpnConnectionProvider');
  }
  return value;
}
