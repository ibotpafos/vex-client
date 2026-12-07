# Android gRPC + REALITY lab

The lab capability is disabled by default. Gradle enables it only for the debug variant with `-PvexGrpcRealityLab=true` and the separate `.debug` application ID. The native module, controller and service use the same build admission check. The client requests `vless-grpc-reality-v1` only with a single loopback API origin. An opted-in client accepts a single REALITY peer at `127.0.0.1`, and automatic connection uses VLESS alone. Release and local variants retain the existing XHTTP selection.

On a machine with the locked Android SDK and dependencies installed, build the isolated debug variant from the exact commit under test:

```sh
VEX_DEBUG_APPLICATION_ID_SUFFIX=.debug \
EXPO_PUBLIC_VEX_API_BASE_URL=http://127.0.0.1:8090 \
npm run android:build:debug:fast -- -PvexGrpcRealityLab=true
```

The debug APK path is `android/app/build/outputs/apk/debug/app-debug.apk`. Start the development Metro bundle with the same loopback API setting. Ports for the API, Metro and REALITY worker must be mapped only on a permitted isolated test device. Do not use a live account.

The server-side [VPN draft #1569](https://github.com/ibotpafos/VPN/pull/1569) contains a loopback issuer for its Go integration test. It uses a pre-enrolled synthetic session and is scoped to that test process. Handset QA needs a separate isolated API that supports normal login and enrollment and an approved loopback verification target. The existing native health check still verifies the VEX HTTPS health host through the tunnel. It is not rewritten or skipped for the lab, and the current Go fixture blocks that destination.

Focused client checks:

```sh
node --test tests/android-vless-runtime.test.cjs tests/automatic-vpn-transport.test.cjs
```
