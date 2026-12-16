import type { VpnStatus } from '@/native/vexVpn';
import type { ConnectionPhase } from '@/screens/home-screen-helpers';

export function canRunQuickAction(action: string, phase: ConnectionPhase, status: VpnStatus): boolean {
  if (status.leakProtection === 'blocking') return false;
  if (action === 'disconnect') return phase === 'connected' && status.state === 'connected' && status.verified === true;
  return action === 'connect' && phase === 'idle' && status.state === 'disconnected';
}
