# Android VLESS transport

The Android client retains AmneziaWG as the default transport and adds an
explicit VLESS choice. VLESS connects to the existing VEX XHTTP/TLS fleet;
it does not reinterpret those endpoints as Reality, WebSocket or HTTPUpgrade.
The first implementation uses a full tunnel and the existing per-app selection.
The AmneziaWG smart-routing preference is retained for switching back.

## Engine and process boundary

Use the official [XTLS/libXray](https://github.com/XTLS/libXray) Android library,
pinned to `v26.10.31` / source `7fe8528063e54343af8ba9a37431afc56000de21`.
The upstream Android ZIP is pinned by SHA-256
`fb99f04acf379cc2957c1e1d0ce2b3c0005d3f49974a44c09a11242a0562c1ca`.
The wrapper is MIT licensed and Xray-core is MPL-2.0; retain upstream notices.
The official Xray TUN inbound consumes an Android VPN file descriptor.

libXray and the existing AWG backend embed independently built Go runtimes.
They must run in different OS processes. The VLESS VPN service runs in
`:vless`; that process skips React Native and AWG initialization. The main app
uses private Binder IPC and never loads libXray. The service protects its own
upstream sockets and binds them to a non-VPN underlay to prevent routing loops.

An engine start is not evidence of connectivity. VLESS reports a fresh
connection ID and verification time only after an owned HTTPS request through
the VLESS path succeeds. It does not synthesize a WireGuard handshake.
Network changes invalidate that proof before recovery. Retain the TUN and
block traffic when an in-process engine failure occurs with anti-leak enabled.
OS process-death/lockdown behavior requires separate device acceptance.

Android's system revocation is authoritative: stopping VEX from system settings
or choosing another VPN cancels automatic VLESS intent. A predecessor's late
revocation cannot cancel a successor connection. Unexpected process death
retains recovery intent. Automatic recovery must not call `VpnService.prepare`:
on previously consented Android versions it can acquire VPN ownership. Only
the explicit user permission flow may acquire ownership. A service uses
`Builder.establish`, which refuses an unprepared/foreign owner without
replacing that owner's interface. See the
[Android API contract](https://developer.android.com/reference/android/net/VpnService.Builder#establish()).

A file-locked journal is the authority shared by the app and worker processes.
Manual permission authorization changes its fence; each attempt receives a
separate ID. A new CONNECT retires the previous worker before binding a fresh
one, with selected traffic retained by the existing blocker when enabled.
System-binding and Binder callbacks therefore cannot act as a successor's
callbacks. Withdrawn intent strips proof and cannot report a connected state.

Native Xray byte counters are not wired yet: compatibility status fields emit
zero and must not be interpreted as measured traffic or used for recovery.
The managed server ledger remains the accounting authority. The native status
path records `TODO(vless-traffic-counters)` for verified counter/epoch mapping.

## Server contract

The existing native registration and device ID remain authoritative. Do not
create another paid device, export client-owned WireGuard keys, or impersonate
INCY through User-Agent headers. A new authenticated facade uses the existing
managed TCP credentials, access checks, route admission and accounting.

`POST /v1/vpn/vless-profile`, with session authorization and
`X-Vex-Platform: android`:

```json
{
  "device_id": "<owned native Android device>",
  "location_id": "<selected location>",
  "transport_capability": "vless-xhttp-v1"
}
```

The response contains `schema_version: 1`, `protocol: "vless"`, the same
`device_id` and `location_id`, a stable admitted `route_id`, `expires_at`, and
`config` as an Xray JSON string. Both client and server validate the device,
location and protocol binding. Unsupported servers fail explicitly; the client
does not silently change a user-selected VLESS connection into AmneziaWG.

The endpoint must preserve owner/session/device, entitlement, quota, rollout,
revocation and qualified-route checks. Existing INCY exports must continue to
reject client-owned AWG devices. TCP-specific enrollment must not weaken that
guard. Neither credentials nor full connection configurations belong in logs,
diagnostic samples, commits or public release descriptions.

## Connection fallback ordering

`useVpnConnectionFlow` owns the serial connection budget. Each supplied profile
uses only its signed endpoint and the existing bounded Android dynamic-route
choices; a late policy can add unseen relay endpoints without repeating one.
Native admission, session/operation cancellation, and timeout failures keep their
existing fail-closed behavior.

For an explicit transport preference, the initial cached/profile attempt is
followed by one fresh profile for the same location, then one fresh profile for
each remaining selectable location in catalog order. One recovery loop owns
that order. Every recovery request disables cached preference and permission
acquisition; only a missing target (404) can be skipped. Shared API failures stop
recovery, and exhausted native attempts run the existing failed-tunnel cleanup.

Automatic transport selection keeps its separate, smaller budget: one attempt
per eligible protocol, last verified protocol first (otherwise AmneziaWG), and
at most one alternate protocol. A verified live tunnel is retained. When Android
Auto has only AmneziaWG available, it may instead try one alternate location,
only for automatic location selection without a requested location. A settled
native stop is required before alternate placement or protocol issuance.
Explicit protocol choices never switch protocols. Existing per-attempt startup
and verification deadlines are unchanged; this consolidation adds no retries.

The inert native/API fixtures in `tests/session-vpn-operation-race.test.cjs` and
`tests/automatic-vpn-transport.test.cjs` exercise the production hook, including
refreshing the manually selected location before moving to a fallback.
`native-routing/data_plane_test.go` verifies that HTTPS started before a network
change cannot establish readiness and that a fresh DNS and HTTPS probe succeeds
through the simulated tunnel without a direct socket or DNS request.
The [physical device checks](../verification/android-fallback-placement-2026-11-05.md#remaining-physical-gate)
cover Wi-Fi recovery, DNS/HTTPS, backgrounding, per-app routing and leak protection.

## Compatibility and acceptance

Old native binaries lack `connectVless`; they keep the AmneziaWG UI/path.
Existing profiles without a discriminator remain AmneziaWG. Cache keys and
operation ownership distinguish transports. VLESS health and renewal must not
depend on WireGuard handshakes or rotate WireGuard keys.

The existing TCP fleet blocks arbitrary UDP payloads. DNS must use the reviewed
TCP/HTTPS path inside VLESS, with no direct resolver fallback. Full-tunnel and
per-app data-plane checks must be exercised on a physical device alongside
connect/disconnect, protocol switching, interruption and leak protection.

On 5 November 2026 the owner changed this release gate to physical Wi-Fi
acceptance. The attached Mi A1 has no cellular service, as confirmed by the
owner. Wi-Fi loss/restoration, fresh admission after expiry, per-app routing
and protocol switching remain required; cellular transitions remain unqualified.
A successful build alone does not establish physical acceptance.

Android AWG status events arriving during a connection operation are ignored
to preserve operation ownership. After its own lease ends, a remaining degraded
state needs one fresh native read because AWG has no JS status polling and the
native emitter suppresses unchanged snapshots. Promotion requires current
verified native proof. Session, operation, preferences and profile ownership
must invalidate delayed reads; a previous operation must never release a newer
lease. The 1.0.84 candidate adds this convergence path without changing VLESS
polling. Its focused race tests do not prove the cause of the Mi A1 observation
or replace acceptance of the signed APK.

The current release workflow rebuilds the tagged source after signing a
pre-release candidate. Source equality alone does not prove the final APK is
byte-identical to a device-accepted candidate. Preserve exact artifact provenance
and qualify the delivered APK before claiming final binary acceptance.
