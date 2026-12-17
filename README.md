# VEX Client

Public client monorepo for VEX VPN.

This repository contains VEX client applications for desktop and mobile. It intentionally does not contain VEX backend, admin, infrastructure, deployment, or production promotion code.

## Repository Layout

- `app/`, `src/`, `assets/` - shared Expo/React Native client app.
- `macos-native/` - active standalone macOS client.
- `native-windows/` - active standalone Windows client, with WinUI 3 UI and a privileged VPN service.
- `android/`, `ios/`, `modules/` - mobile native projects and local Expo native module.

## Android sign-in

Choose Google, email or the website directly on the first screen. If you have
biometric sign-in set up, you can use it here too. For email, tap «Получить код».
Use «Изменить почту» to correct the address before entering your code.

The app uses api.vexguard.app for API calls. DNS selects the server.
If the network changes during sign-in, retry once the connection returns.

VEX Dev and local test variants open Google sign-in in the browser. If Android asks which app
should finish sign-in, choose VEX Dev for this attempt. In the release app,
use «Войти через сайт» and select Google if native sign-in fails.

## Android home screen

Tap the star beside a country in «Серверы» to pin it to the top of this
phone's list. Tap it again to unpin. This does not change automatic selection.

To add the VEX quick control, edit Android Quick Settings and drag VEX into the
panel, or long-press an empty space on the home screen and choose Widgets → VEX.
When the app is ready, use «Подключить» or «Отключить» for the current selection.
Unlock the phone first. If VEX is not running, needs permission or cannot confirm
the current state, open VEX and use the shield. The control never dismisses a
leak-protection block.

Automatic selection prefers functioning locations over degraded ones,
including on reconnect. A degraded location remains available if it is the
only option. Manual selection still uses the location you choose.

The server row shows the active protocol once connected. Tap a long service
notice to read it in full. In Settings, tap «Версия» under «О приложении»
to see build, language, routing and update details.

Open Settings → «Приложения через VPN» to search by app name or package.
The list loads rows as you scroll. Choose «Все приложения» for all traffic
or select apps individually. Reconnect for routing changes to take effect.

The power ring pulses briefly while the tunnel changes state. The motion
respects Android's reduced motion setting. The location panel shows automatic
protocol selection, and a check marks the selected server or automatic mode.

Tap the central shield to connect or disconnect. Green means the connection
has been confirmed. Amber indicates a recovery or protection warning. Tap the
location row to choose a server. The time in milliseconds is the measured
latency, not a connection timer. VEX checks for fresh tunnel evidence before
restarting a connection after a network change.

## Release Model

See [Android update delivery and verification](docs/android-release-migration.md#incremental-downloads)
for the updater, retry behavior and release checks.

Native macOS uses its native build and packaging scripts; Android and iOS use
Expo/EAS. Production promotion always
stays local in the private VPN repository.

The owner reopened native Windows development on 2026-10-10 to reach native
macOS feature parity, superseding the 2026-09-25 pause. Scoped PR/main CI tests
the control-plane client and builds/publishes the WinUI application and VPN
service for x64 and arm64. Signed release preparation is manual, requires the
`package_release` input and configured signing/runtime inputs, and produces
reviewable artifacts without promoting public update metadata.

Windows release acceptance still requires a clean real-device install,
upgrade, rollback, uninstall and tunnel/DNS/route lifecycle drill. Existing
published Windows packages and update metadata remain available until those
gates pass. See [native-windows/README.md](native-windows/README.md).

Local build entrypoints keep heavy caches and generated build directories on
an external disk, then call the same per-platform scripts used by release
lanes or local-only releases.

```bash
VEX_LOCAL_RELEASE_CACHE_ROOT=/Volumes/D/projects/.dev-cache/vex/releases/vex-client npm run local:release
```

By default, `local:release`, direct Android/macOS release scripts, EAS build commands, and OTA publish commands use `/Volumes/D/projects/.dev-cache/vex/releases/vex-client`. The cache bootstrap moves ignored heavy build directories there, forces Gradle/Cargo/Go/npm/Expo/Metro/tmp caches to that path, and leaves source files in the checkout. Put signing secrets in ignored local env files such as `.env.signing.local` or `.env.local-release`.

Useful controls:

- `LOCAL_RELEASE_PLATFORMS=macos,android` limits the run to selected platforms.
- `RUN_LOCAL_RELEASE_CHECKS=0` skips `npm ci`, typecheck, and unit tests when rerunning after a clean pass.
- `VEX_LOCAL_CACHE_MOVE_EXISTING=0 npm run local:release-cache` only reports existing local build directories instead of moving them.
- `VEX_LOCAL_RELEASE_CACHE_STRICT=0` allows pre-existing cache env vars to override the external disk path. The default is strict external-disk caching.

macOS and Android can build on this macOS workstation.

## Local Checks

```bash
npm ci
npm run check          # parallel unit groups (VEX_UNIT_WORKERS=4), typecheck, lint
npm run test:unit:all  # all unit test groups
```

Android production release `1.0.97+` runs on Expo SDK 58 with AmneziaWG 3.1 and VLESS XHTTP (`MTU 1500`), OTA updates via `updates.vexguard.app`, and fast `:vless` switching (`doomedPids` guard + TCP/443 ping fallback for Android <10).

Native macOS release:

```bash
npm run native:macos:release
```
