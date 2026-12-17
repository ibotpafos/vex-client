# Android release families and upgrade gate

The canonical client is `com.vexguard.app`. Keep that identity and its existing
signing certificate. Do not rename it back or replace signing checks to make an
unrelated APK look like an update.

## Incremental downloads

В центре обновлений нажмите «Обновить». Если VEX предлагает обязательное
обновление, нажмите «Установить». Процент показывает готовность APK, включая
части, которые VEX скопировал с устройства. Размер рядом с процентом относится
ко всему файлу. Оставьте для него свободное место. Подтвердите установку в Android.

Если связь прервалась, повторите установку того же обновления. VEX продолжит
с сохранённого места, если Android сохранил кэш и сервер поддерживает загрузку
по частям. При несовпадении собранного файла VEX скачает полный APK. При этом
процент может начаться заново. Обновление самого механизма доставки впервые
потребует обычной установки.

### Transfer contract

The update center and required update sheet use the same manual install flow.
After URL and checksum preflight, VexVpnModule passes the installed base APK
and release digest to ApkTransfer. The release URL still serves a signed APK.
No additional patch artifacts or changes to OTA metadata are required.

* The last 256 KiB provide the ZIP directory. Matching adjacent records are
  candidates for local reuse. Up to six large runs are copied when they cover
  more than a quarter of the target. Other bytes come from HTTP range requests.
* Returning HTTP 200 to the suffix request switches to ordinary delivery.
  Unsupported ZIP layouts, invalid ranges or failed reconstruction use a full
  download. Network interruptions keep a digest-specific partial file for retry.
* CRC and offsets only guide copying. The final SHA-256 must match before rename.
  Existing package and signer checks run before handoff to Android. The transfer
  limit is 256 MiB. A completed cache hit is rehashed before use.

For a release rehearsal run `npm run android:verify-upgrade -- OLD.apk NEW.apk`
and `VEX_APK_PAIR=OLD.apk:NEW.apk npm run test:api-http-jvm` on macOS with
a pair expected to save at least 20%. The JVM suite serves the pair on loopback,
checks byte equality and counts response payloads. Also test the actual download
host for HTTP 206 and Content-Range, then exercise the signed updater on an
isolated device including permission return and installer cancellation.

### Local measurements, 2026-12-16

The signed 1.0.95 build 1009501 weighed 64,947,660 bytes. The table counts HTTP
response bodies on loopback, excluding headers. JVM tests compared the output
byte for byte. An Android 16 ARM64 emulator ran the transfer class separately
and produced the same SHA-256 as the release in both cases.

| Base APK | Requests | Body bytes | Saved |
| --- | ---: | ---: | ---: |
| 1.0.93 | 3 | 12,051,945 | 81.4% |
| 1.0.92 | 4 | 40,864,118 | 37.1% |

Results depend on the pair of builds. A Mi A1 running Android 9 reached the
public download host over Wi-Fi and received HTTP 206 with a 262,144-byte
suffix. The compiled transfer module reconstructed signed 1.0.95 from 1.0.93
on the phone. The result matched the installed release byte for byte.
An isolated Android 16 system installer kept 1.0.93 on cancellation and then
updated it to that reconstructed 1.0.95, preserving the original install time.
The host was unreachable from the build machine during these checks.

For 1.0.95.dev to the pre-polish 1.0.96.dev (ARM64), the loopback test transferred
13,182,206 of 41,405,767 bytes (68.2% saved). Repeat the check with the final production
signature and both ABIs before promotion. Local dev builds have a different
application ID and cannot update the production app.

On Mi A1 (Android 9), three signed-out ARM64 dev starts per build before the logo change used
`am start -S -W` and `dumpsys gfxinfo` after six seconds, without recording.

| Version | Activity first frame (ms) | Janky / total frames | Frame p95 (ms) |
| --- | --- | --- | --- |
| 1.0.95.dev | 400, 381, 396 | 10/18, 9/17, 10/18 | 850, 850, 850 |
| 1.0.96.dev | 389, 380, 389 | 10/40, 9/39, 9/40 | 34, 38, 46 |

More frames were rendered. The absolute count of janky frames barely changed.
This sample covers the welcome screen only. The sign-in sheet mounts on
Continue. Separate screen recordings showed the bright transition disappear
after applying the dark background to the Android navigation stack.

On the installed production 1.0.95, the tunnel was present in 62 unplugged
samples over 615 seconds. Charge fell from 100% to 97% (counter change
29.3 mAh). The display remained on and there was no control run, so this
cannot isolate VPN consumption or predict 1.0.96 battery life.

Six process-cold starts of the published 1.0.95 APK with `am start -S -W`
on Android 16 took 1003, 482, 904, 401, 953 and 751 ms to display the activity.
This measures the first frame only. Use an isolated device and the same build
variant for comparisons of interactive readiness or tunnel connection time.

The optimized ARM64 local build (com.vexguard.app.dev) displayed the activity
in 682, 342, 627, 605, 552 and 886 ms, median 616 ms. Five seconds after each
launch, gfxinfo reported 7/31, 5/35, 14/26, 13/19, 16/24 and 7/30 janky frames.
These small samples on a shared emulator host do not establish device frame
rates. The production variant includes two ABIs and different runtime settings,
so no speedup is inferred from the two medians.

## Verified distribution state (2026-09-04)

| APK | Package | Certificate SHA-256 | ABI |
| --- | --- | --- | --- |
| Public 1.0.55 / 1005557 | com.vexguard.client | 0548ea2bafe6179226d2dde5ba50e2a5a6dabac1e90df655c8a58c042d046cca | arm64-v8a, armeabi-v7a |
| Candidate 1.0.56 / 1005663 | com.vexguard.app | cc569dfaa4c2c82379669b7c13606eb268cc3eba90a9c88e20a2d4500daf8470 | arm64-v8a |

This is a separate-app migration, not an in-place upgrade. Install the new app
alongside the old one, sign in normally, and verify VPN before the user removes
the old app. Do not promise preserved local login, preferences, or VPN state
across package IDs. Do not uninstall the old app automatically.

The currently shared stable release feed must not be repointed to this
incompatible APK. Before publishing future automatic updates for the new family,
the backend/client release contract needs package-family targeting and backward
compatibility for requests without an application ID. A successful same-family
canary alone does not establish that targeting. A 32-bit device also needs a
compatible ABI build; do not label an arm64-only artifact universal.

## Pre-publication compatibility check

Use final signed APKs, not unsigned build intermediates:

```sh
export ANDROID_HOME=/path/to/android-sdk
export JAVA_HOME=/path/to/jdk17
npm run android:verify-upgrade -- /path/to/installed-family.apk /path/to/candidate.apk
```

Optional `AAPT_BIN` and `APKSIGNER_BIN` override SDK build-tools/36.0.0 paths.
Exit 0 means only that these conservative static checks pass. Exit 1 reports
incompatible package, signer, build, ABI, or minimum SDK. Exit 2 is an inspection
error and must also stop release. The command never publishes or edits an APK.

The verifier rejects different certificate sets even if a signing lineage could
permit rotation on some OS versions. Validate any planned rotation separately;
do not treat this conservative rejection as proof that a lineage is invalid.

Example observed results:
- Public 1005557 -> candidate1005663: exit1, PACKAGE_CHANGED, SIGNER_CHANGED,
  ABI_REMOVED.
- Signed com.vexguard.app1005662 ->1005663: exit0.

Still verify actual installation, session persistence, Google login, VPN traffic,
notification permission/token lifecycle, device/ABI matrix and release audience.
Fixtures, static checks and emulator results are not substitutes for physical
cellular/IPv6 acceptance.
