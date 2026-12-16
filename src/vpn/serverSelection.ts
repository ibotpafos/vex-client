import type { VpnLocation } from '../api/vexApi';
import { comparableVpnLocationId } from './locationId';

export type ServerSelectionMode = 'auto' | 'manual';

export function normalizeServerSelectionMode(value?: string | null): ServerSelectionMode {
  return value === 'manual' ? 'manual' : 'auto';
}

export function selectableVpnLocations(locations?: VpnLocation[]): VpnLocation[] {
  return (locations ?? []).filter(isSelectableLocation);
}

export function visibleVpnLocations(locations?: VpnLocation[]): VpnLocation[] {
  return (locations ?? []).filter((location) => location.availability.trim().toLowerCase() === 'available');
}

export function locationDisplayName(location: VpnLocation): string {
  return location.displayName || location.city;
}

export function reconcileLocationSelection(
  mode: ServerSelectionMode,
  selectedLocationId: string | null,
  locations: VpnLocation[],
): { mode: ServerSelectionMode; selectedLocationId: string } {
  const selected = selectedLocationId
    ? locations.find((location) => comparableVpnLocationId(location.id) === comparableVpnLocationId(selectedLocationId))
    : undefined;
  if (selected && isSelectableLocation(selected)) {
    return { mode, selectedLocationId: selected.id };
  }
  return { mode: 'auto', selectedLocationId: chooseBestVpnLocation(locations)?.id ?? '' };
}

export function reconcileHydratedLocationSelection(
  preferencesHydrated: boolean,
  mode: ServerSelectionMode,
  selectedLocationId: string | null,
  locations: VpnLocation[],
): { mode: ServerSelectionMode; selectedLocationId: string } | null {
  if (!preferencesHydrated || locations.length === 0) {
    return null;
  }
  return reconcileLocationSelection(mode, selectedLocationId, locations);
}

export function chooseBestVpnLocation(locations: VpnLocation[]): VpnLocation | undefined {
  return locations
    .map((location, index) => ({ location, index }))
    .filter(({ location }) => isSelectableLocation(location))
    .sort((left, right) => compareLocationCandidates(left, right))[0]?.location;
}

export function autoSwitchTargetLocationId(currentLocationId: string, locations: VpnLocation[]): string | null {
  const bestLocationId = chooseBestVpnLocation(locations)?.id;
  if (!bestLocationId || comparableVpnLocationId(bestLocationId) === comparableVpnLocationId(currentLocationId)) {
    return null;
  }
  return bestLocationId;
}

function compareLocationCandidates(
  left: { location: VpnLocation; index: number },
  right: { location: VpnLocation; index: number },
): number {
  const leftStatusScore = locationStatusScore(left.location);
  const rightStatusScore = locationStatusScore(right.location);
  if (leftStatusScore !== rightStatusScore) {
    return rightStatusScore - leftStatusScore;
  }

  const leftLatency = normalizedLatency(left.location);
  const rightLatency = normalizedLatency(right.location);
  if (leftLatency !== rightLatency) {
    return leftLatency - rightLatency;
  }

  return left.index - right.index;
}

export function isSelectableLocation(location: VpnLocation): boolean {
  if (typeof location.availability !== 'string' || typeof location.status !== 'string') return false;
  return Number.isFinite(location.healthyNodes) && location.healthyNodes > 0
    && (location.awg3Nodes === undefined || (Number.isSafeInteger(location.awg3Nodes) && location.awg3Nodes > 0))
    && location.availability.trim().toLowerCase() === 'available'
    && ['active', 'online', 'healthy', 'degraded'].includes(location.status.trim().toLowerCase());
}

function locationStatusScore(location: VpnLocation): number {
  const status = location.status.trim().toLowerCase();
  return status === 'healthy' ? 2 : status === 'degraded' ? 0 : 1;
}

function normalizedLatency(location: VpnLocation): number {
  return typeof location.latencyMs === 'number' && Number.isFinite(location.latencyMs)
    ? Math.max(0, location.latencyMs)
    : Number.POSITIVE_INFINITY;
}

// Opt-in server capability, not merely the native binary's ability to run Xray.
export function locationSupportsVless(location: VpnLocation): boolean {
  return isSelectableLocation(location) && Array.isArray(location.capabilities)
    && location.capabilities.includes('vless-xhttp-v1');
}

export function hasAvailableVlessLocation(locations: VpnLocation[] | null | undefined,
  mode: ServerSelectionMode, selectedLocationId: string): boolean {
  return Boolean(locations?.some(location => locationSupportsVless(location)
    && (mode === 'auto' || location.id === selectedLocationId)));
}
