import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import { requireNativeModule as requireExpoNativeModule } from 'expo';
import { disconnectWithRecoveryTimeout } from '@/vpn/disconnectRecovery';
import { resolveNativeTunnelVerified } from '@/vpn/vpnStatusVerification';
import { nativeRoutingParameters } from '@/vpn/nativeRoutingPolicy';
import type { VpnTransport } from '@/vpn/transport';
import type { VpnRoutingMode } from '@/vpn/routingPolicy';

export type VpnState = 'connected' | 'connecting' | 'disconnecting' | 'disconnected' | 'error' | 'verifying' | 'degraded';
export type LeakProtectionState = 'off' | 'armed' | 'blocking';
export type VpnVerificationReason = 'handshake_pending' | 'handshake_stale' | 'device_usage_degraded' | 'endpoint_failed'
  | 'data_plane_pending' | 'dns_failed' | 'https_failed' | 'data_plane_unavailable'
  | 'probe_pending' | 'data_plane_failed' | 'network_unavailable';

export type VpnStatus = {
  transport?: VpnTransport;
  connectionId?: string;
  connectionWanted?: boolean;
  verificationEpochMillis?: number;
  state: VpnState;
  rxBytes: number;
  txBytes: number;
  latestHandshakeEpochMillis?: number;
  leakProtection?: LeakProtectionState;
  verified?: boolean;
  dataPlaneVerified?: boolean;
  dataPlaneGeneration?: string;
  verificationReason?: VpnVerificationReason;
};

export type AndroidUpdateDownload = {
  filePath: string;
  sizeBytes: number;
  checksumSha256?: string;
};

export type AndroidUpdateInstallResult = {
  status: 'installer_started' | 'install_permission_required';
};

export type InstalledVpnApplication = {
  iconDataUri: string;
  label: string;
  packageName: string;
};

export type VpnLiveActivityPayload = {
  state: VpnState;
  phase: string;
  locationName: string;
  latencyText: string;
  receivedText: string;
  sentText: string;
  updatedAtEpochSeconds: number;
};

export type WireGuardKeyPair = {
  privateKey: string;
  publicKey: string;
  keyEpoch?: number;
};

type VexVpnNativeModule = {
  addListener?(eventName: string): void;
  removeListeners?(count: number): void;
  needsPermission(): Promise<boolean>;
  requestPermission(): Promise<boolean>;
  connect(wgQuickConfig: string, antiLeakEnabled: boolean): Promise<VpnStatus>;
  vlessRealityLabEnabled?: boolean;
  connectVless?(config: string, antiLeakEnabled: boolean, routingParameters: string, selectedApplications: string[], routeOnlySelectedApplications: boolean): Promise<VpnStatus>;
  connectWithRoutingPolicy?(wgQuickConfig: string, antiLeakEnabled: boolean, routingParameters: string, selectedApplications: string[], routeOnlySelectedApplications: boolean): Promise<VpnStatus>;
  connectWithApplications?(
    wgQuickConfig: string,
    antiLeakEnabled: boolean,
    selectedApplications: string[],
    routeOnlySelectedApplications: boolean,
  ): Promise<VpnStatus>;
  disconnect(releaseAntiLeak: boolean): Promise<VpnStatus>;
  status(): Promise<VpnStatus>;
  scheduleVerificationTimer?(id: string, delayMs: number): Promise<boolean>;
  cancelVerificationTimer?(id: string): void;
  openVpnSettings?(): Promise<boolean>;
  getOrCreateWireGuardKeyPair(): Promise<WireGuardKeyPair>;
  generateWireGuardKeyPair(): Promise<WireGuardKeyPair>;
  generateWireGuardKeyMaterial?(): Promise<WireGuardKeyPair>;
  replaceWireGuardKeyPair(privateKey: string, publicKey: string, keyEpoch: number): Promise<boolean>;
  resetWireGuardKeyPair(): Promise<boolean>;
  measureEndpointLatency(endpoint: string): Promise<number | null>;
  readDiagnostics?(): Promise<Record<string, unknown>[]>;
  networkObservation?(): Promise<{ networkClass: string; generation: string }>;
  updateLiveActivity?(payload: VpnLiveActivityPayload): Promise<boolean>;
  endLiveActivity?(): Promise<boolean>;
  requestNotificationPermission?(): Promise<boolean>;
  getFirebaseMessagingToken?(): Promise<string>;
  pendingDevicePushEvents?(): Promise<Record<string, unknown>[]>;
  acknowledgeDevicePushEvent?(eventID: string): Promise<boolean>;
  downloadUpdateApk(downloadUrl: string, checksumSha256?: string | null): Promise<AndroidUpdateDownload>;
  installUpdateApk(filePath: string): Promise<AndroidUpdateInstallResult>;
  getInstalledApplications?(): Promise<InstalledVpnApplication[]>;
};

const nativeModule = NativeModules.VexVpn as VexVpnNativeModule | undefined;

// No IP, SSID, SIM identity or network handle crosses the native boundary.
// Old native binaries safely return unknown until their signed update arrives.
export async function readVpnNetworkObservation(): Promise<{ networkClass: 'wifi' | 'cellular' | 'ethernet' | 'unknown'; generation: string }> {
  try {
    const observed = await requireNativeModule().networkObservation?.();
    if (observed && ['wifi', 'cellular', 'ethernet'].includes(observed.networkClass) && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(observed.generation)) {
      return observed as { networkClass: 'wifi' | 'cellular' | 'ethernet'; generation: string };
    }
  } catch { /* Optional diagnostics must not affect VPN admission. */ }
  return { networkClass: 'unknown', generation: '' };
}
const androidStatusCacheTtlMs = 1_200;
const vpnStatusChangedEvent = 'vpn-status-changed';

let cachedVpnStatus: { status: VpnStatus; cachedAt: number } | null = null;
let inflightVpnStatusPromise: Promise<VpnStatus> | null = null;
let vpnStatusRevision = 0;
let vpnStatusControlEpoch = 0;
let nativeVpnEventEmitter: NativeEventEmitter | null = null;

function requireNativeModule(): VexVpnNativeModule {
  if (Platform.OS === 'ios') {
    try {
      return nativeModule ?? requireExpoNativeModule<VexVpnNativeModule>('VexVpn');
    } catch {
      throw new Error('VexVpn iOS native module is not linked. Rebuild the Expo iOS dev build.');
    }
  }
  if (Platform.OS !== 'android') {
    throw new Error('VexVpn is only available on Android and iOS.');
  }
  if (!nativeModule) {
    throw new Error('VexVpn native module is not linked. Rebuild the Expo dev build.');
  }
  return nativeModule;
}

export async function needsVpnPermission(): Promise<boolean> {
  return requireNativeModule().needsPermission();
}

export async function requestVpnPermission(): Promise<boolean> {
  return requireNativeModule().requestPermission();
}

export type ConnectVpnOptions = {
  labLeaseExpiresAt?: string;
  transport?: VpnTransport;
  antiLeakEnabled?: boolean;
  applicationRoutingMode?: 'all' | 'selected';
  selectedApplications?: string[];
  routingParameters?: string;
  routingMode?: VpnRoutingMode;
};

export type DisconnectVpnOptions = {
  releaseAntiLeak?: boolean;
};

export async function connectVpn(wgQuickConfig: string, options: ConnectVpnOptions = {}): Promise<VpnStatus> {
  const module = requireNativeModule();
  if (options.transport === 'vless' && !supportsNativeVless()) throw new Error('Для VLESS обновите Android-приложение.');
  const lab = options.transport === 'vless' && Platform.OS === 'android' && module.vlessRealityLabEnabled === true;
  const deadline = lab ? Date.parse(options.labLeaseExpiresAt ?? '') : undefined;
  if (lab && (!Number.isSafeInteger(deadline) || deadline! <= Date.now())) {
    throw new Error('Срок лабораторного профиля VLESS истёк или не задан.');
  }
  const controlEpoch = invalidateVpnStatusCache();
  const nativeStatus = options.transport === 'vless'
    ? await module.connectVless!(wgQuickConfig, options.antiLeakEnabled !== false,
      JSON.stringify({ mode: 'full_tunnel', labExpiresAtEpochMillis: deadline }), options.selectedApplications ?? [], options.applicationRoutingMode === 'selected')
    : module.connectWithRoutingPolicy
    ? await module.connectWithRoutingPolicy(wgQuickConfig, options.antiLeakEnabled !== false,
      options.routingParameters ?? nativeRoutingParameters(wgQuickConfig, options.routingMode ?? 'all_except_ru'),
      options.selectedApplications ?? [], options.applicationRoutingMode === 'selected')
    : Platform.OS === 'android' && module.connectWithApplications
    ? await module.connectWithApplications(
      wgQuickConfig,
      options.antiLeakEnabled !== false,
      options.selectedApplications ?? [],
      options.applicationRoutingMode === 'selected',
    )
    : await module.connect(wgQuickConfig, options.antiLeakEnabled !== false);
  const status = normalizeVpnStatus(nativeStatus);
  if (controlEpoch === vpnStatusControlEpoch) updateCachedVpnStatus(status);
  return status;
}

export function supportsNativeVless(): boolean {
  try { return Platform.OS === 'android' && typeof requireNativeModule().connectVless === 'function'; } catch { return false; }
}

export function supportsNativeRoutingPolicy(): boolean {
  try { return typeof requireNativeModule().connectWithRoutingPolicy === 'function'; } catch { return false; }
}

export async function getInstalledVpnApplications(): Promise<InstalledVpnApplication[]> {
  if (Platform.OS !== 'android') {
    return [];
  }
  const applications = await requireNativeModule().getInstalledApplications?.();
  return Array.isArray(applications)
    ? applications.filter(isInstalledVpnApplication)
    : [];
}

function isInstalledVpnApplication(value: unknown): value is InstalledVpnApplication {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const application = value as Partial<InstalledVpnApplication>;
  return typeof application.label === 'string' &&
    typeof application.packageName === 'string' &&
    typeof application.iconDataUri === 'string';
}

export async function disconnectVpn(options: DisconnectVpnOptions = {}): Promise<VpnStatus> {
  const module = requireNativeModule();
  const controlEpoch = invalidateVpnStatusCache();
  const releaseAntiLeak = options.releaseAntiLeak !== false;
  const operation = module.disconnect(releaseAntiLeak);
  const nativeStatus = Platform.OS === 'android'
    ? await disconnectWithRecoveryTimeout(
      operation,
      () => module.openVpnSettings?.() ?? Promise.resolve(false),
    )
    : await operation;
  const status = normalizeVpnStatus(nativeStatus);
  if (controlEpoch === vpnStatusControlEpoch) updateCachedVpnStatus(status);
  return status;
}

let verificationTimerSequence = 0;

/** Schedule an owned verification callback independently of Android UI frames.
 * Older binaries use JS timers. Returns an idempotent cancellation callback.
 */
export function scheduleVpnVerificationTimeout(delayMs: number, onTimeout: () => void): () => void {
  if (Platform.OS === 'android' && nativeModule?.scheduleVerificationTimer && nativeModule.cancelVerificationTimer) {
    const id = `verify-${++verificationTimerSequence}`;
    let active = true;
    const complete = () => {
      if (!active) return;
      active = false;
      onTimeout();
    };
    try {
      void nativeModule.scheduleVerificationTimer(id, delayMs).then(complete, complete);
    } catch {
      complete();
    }
    return () => {
      if (!active) return;
      active = false;
      try { nativeModule.cancelVerificationTimer?.(id); } catch { /* Module teardown owns any remaining timer. */ }
    };
  }
  const timer = setTimeout(onTimeout, delayMs);
  return () => clearTimeout(timer);
}

// Handshake verification needs a new native snapshot, including when a cached
// UP result or a status read from before the connect attempt is still pending.
export async function getVpnStatus(options: { fresh?: boolean } = {}): Promise<VpnStatus> {
  if (Platform.OS === 'android' && !options.fresh) {
    const now = Date.now();
    if (cachedVpnStatus && now - cachedVpnStatus.cachedAt <= androidStatusCacheTtlMs) {
      return cachedVpnStatus.status;
    }
    if (inflightVpnStatusPromise) {
      return inflightVpnStatusPromise;
    }
  }

  const requestRevision = ++vpnStatusRevision;
  const controlEpoch = vpnStatusControlEpoch;
  const request = requireNativeModule()
    .status()
    .then((status) => {
      const normalizedStatus = normalizeVpnStatus(status);
      // A newer read, event or tunnel operation owns the shared snapshot.
      // An older native read must not replace the result of a fresh read.
      if (requestRevision === vpnStatusRevision && controlEpoch === vpnStatusControlEpoch) updateCachedVpnStatus(normalizedStatus);
      return normalizedStatus;
    })
    .finally(() => {
      if (inflightVpnStatusPromise === request) inflightVpnStatusPromise = null;
    });

  if (Platform.OS === 'android') {
    inflightVpnStatusPromise = request;
  }

  return request;
}

export function listenVpnStatusChanged(listener: (status: VpnStatus) => void): (() => void) | null {
  if (Platform.OS !== 'android') {
    return null;
  }

  const emitter = getNativeVpnEventEmitter();
  if (!emitter) {
    return null;
  }

  const subscription = emitter.addListener(vpnStatusChangedEvent, (status: Object) => {
    const normalizedStatus = normalizeVpnStatus(status as VpnStatus);
    updateCachedVpnStatus(normalizedStatus);
    listener(normalizedStatus);
  });

  return () => {
    subscription.remove();
  };
}

export async function openVpnSettings(): Promise<boolean> {
  if (Platform.OS !== 'android') {
    return false;
  }
  return requireNativeModule().openVpnSettings?.() ?? false;
}

export async function getOrCreateWireGuardKeyPair(): Promise<WireGuardKeyPair | null> {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') {
    return null;
  }
  return requireNativeModule().getOrCreateWireGuardKeyPair();
}

export async function generateWireGuardKeyPair(options?: { independentEpoch?: boolean }): Promise<WireGuardKeyPair | null> {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') {
    return null;
  }
  const module = requireNativeModule();
  return options?.independentEpoch && typeof module.generateWireGuardKeyMaterial === 'function'
    ? module.generateWireGuardKeyMaterial()
    : module.generateWireGuardKeyPair();
}

export async function replaceWireGuardKeyPair(keyPair: WireGuardKeyPair): Promise<boolean> {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') {
    return false;
  }
  return requireNativeModule().replaceWireGuardKeyPair(keyPair.privateKey, keyPair.publicKey, keyPair.keyEpoch ?? 1);
}

export async function resetWireGuardKeyPair(): Promise<boolean> {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') {
    return false;
  }
  return requireNativeModule().resetWireGuardKeyPair();
}

export async function measureEndpointLatency(endpoint: string): Promise<number | null> {
  const value = endpoint.trim();
  if (!value) {
    return null;
  }
  return requireNativeModule().measureEndpointLatency(value);
}

export async function readNativeVpnDiagnostics(): Promise<Record<string, unknown>[]> {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') {
    return [];
  }
  return requireNativeModule().readDiagnostics?.() ?? [];
}

export async function updateVpnLiveActivity(payload: VpnLiveActivityPayload): Promise<boolean> {
  if (Platform.OS !== 'ios') {
    return false;
  }
  return requireNativeModule().updateLiveActivity?.(payload) ?? false;
}

export async function endVpnLiveActivity(): Promise<boolean> {
  if (Platform.OS !== 'ios') {
    return false;
  }
  return requireNativeModule().endLiveActivity?.() ?? false;
}

export async function requestNotificationPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') {
    return false;
  }
  return requireNativeModule().requestNotificationPermission?.() ?? false;
}

export async function getFirebaseMessagingToken(): Promise<string> {
  if (Platform.OS !== 'android') {
    return '';
  }
  return requireNativeModule().getFirebaseMessagingToken?.() ?? '';
}

export async function pendingDevicePushEvents(): Promise<Record<string, unknown>[]> {
  if (Platform.OS !== 'android') return [];
  return requireNativeModule().pendingDevicePushEvents?.() ?? [];
}

export async function acknowledgeDevicePushEvent(eventID: string): Promise<boolean> {
  if (Platform.OS !== 'android') return false;
  return requireNativeModule().acknowledgeDevicePushEvent?.(eventID) ?? false;
}

export async function downloadAndroidUpdateApk(downloadUrl: string, checksumSha256?: string | null): Promise<AndroidUpdateDownload> {
  return requireNativeModule().downloadUpdateApk(downloadUrl, checksumSha256 ?? null);
}

export async function installAndroidUpdateApk(filePath: string): Promise<AndroidUpdateInstallResult> {
  return requireNativeModule().installUpdateApk(filePath);
}

export async function getStartupEnabled(): Promise<boolean> {
  return false;
}

export async function setStartupEnabled(enabled: boolean): Promise<boolean> {
  void enabled;
  return false;
}

function normalizeVpnStatus(status: VpnStatus): VpnStatus {
  const latestHandshakeEpochMillis = status.transport !== 'vless' && typeof status.latestHandshakeEpochMillis === 'number'
    ? status.latestHandshakeEpochMillis
    : undefined;
  const verified = status.state === 'connected' ? resolveNativeTunnelVerified({
    ...status,
    latestHandshakeEpochMillis,
  }, Platform.OS) : status.verified;
  return {
    ...status,
    latestHandshakeEpochMillis,
    connectionWanted: typeof status.connectionWanted === 'boolean' ? status.connectionWanted : undefined,
    leakProtection: status.leakProtection ?? 'off',
    verified,
    verificationReason: status.verificationReason ?? (status.state === 'connected' && verified === false ? status.transport === 'vless' ? 'probe_pending' : 'handshake_pending' : undefined),
  };
}

function updateCachedVpnStatus(status: VpnStatus): void {
  vpnStatusRevision += 1;
  inflightVpnStatusPromise = null;
  cachedVpnStatus = {
    status,
    cachedAt: Date.now(),
  };
}

function invalidateVpnStatusCache(): number {
  cachedVpnStatus = null;
  inflightVpnStatusPromise = null;
  return ++vpnStatusControlEpoch;
}

function getNativeVpnEventEmitter(): NativeEventEmitter | null {
  if (Platform.OS !== 'android') {
    return null;
  }
  if (!nativeVpnEventEmitter) {
    nativeVpnEventEmitter = new NativeEventEmitter(requireNativeModule() as any);
  }
  return nativeVpnEventEmitter;
}
