# Android gRPC + REALITY lab

The lab capability is disabled by default. Gradle enables it only for the debug variant with `-PvexGrpcRealityLab=true` and the separate `.debug` application ID. The native module, controller and service use the same build admission check. The client requests `vless-grpc-reality-v1` only with a single loopback API origin. An opted-in client accepts a single REALITY peer at `127.0.0.1`, and automatic connection uses VLESS alone. Release and local variants retain the existing XHTTP selection.

The lab native health check uses the authenticated SOCKS path to `127.0.0.1:9444`, validates the IP SAN against an explicitly supplied lab CA, and requires HTTP 204. Release retains the normal VEX HTTPS host and system trust. Only the public CA certificate belongs in the debug build.

Use the server-side [VPN draft #1569](https://github.com/ibotpafos/VPN/pull/1569) handset fixture with a disposable loopback PostgreSQL database and the pinned Xray binary. Generate the local CA and IP-SAN leaf using the server instructions. Then build the opted-in debug variant once on an SDK-equipped machine:

```sh
export VEX_DEBUG_APPLICATION_ID_SUFFIX=.debug
export EXPO_PUBLIC_VEX_API_BASE_URL=http://127.0.0.1:8090
export VEX_GRPC_REALITY_LAB_CA="$(openssl x509 -in "$VEX_LAB_DIR/ca.pem" -outform DER | openssl base64 -A)"
npm run android:build:debug:fast -- -PvexGrpcRealityLab=true
```

Use only an explicitly authorized test device. Start the QA API on the same host. Keep Metro and all fixture services on loopback:

```sh
npx expo start --localhost --port 8081
# In a second terminal, select only the authorized serial:
adb -s "$VEX_TEST_SERIAL" reverse tcp:8081 tcp:8081
adb -s "$VEX_TEST_SERIAL" reverse tcp:8090 tcp:8090
adb -s "$VEX_TEST_SERIAL" reverse tcp:9443 tcp:9443
adb -s "$VEX_TEST_SERIAL" install -r android/app/build/outputs/apk/debug/app-debug.apk
```

Log in with the synthetic email and the OTP printed by the fixture. Connect to DE with VLESS. The QA server admits one lease per execution, and its original deadline is at most 30 seconds. Observe verified status before the deadline and loss of connectivity after it. Port 9444 is reached through the tunnel on the host and needs no adb reverse.

Focused client checks:

```sh
node --test tests/android-vless-runtime.test.cjs tests/automatic-vpn-transport.test.cjs
```

The Android native mutation transport accepts the literal API origin
`http://127.0.0.1:8090` only when the native debug lab build advertises it.
The exception covers the lab's OTP, enrollment, profile and session POSTs.
Aliases, alternate ports, prefixes, unrelated paths and redirects fail closed.
The same native transport preserves the authorization and device-signature
payload and disables redirects and retries.
