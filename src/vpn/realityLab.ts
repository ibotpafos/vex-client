import { NativeModules, Platform } from 'react-native';

export function realityLabEnabled(): boolean {
  return Platform.OS === 'android' && NativeModules?.VexVpn?.vlessRealityLabEnabled === true;
}
