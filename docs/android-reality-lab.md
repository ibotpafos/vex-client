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

### Lease expiry evidence

The previous build retained in the JS VLESS profile for admission/cache
checks. The native call receives the configuration and routing but no deadline.
A successful native probe therefore remains fresh for up to 30 seconds in a
new snapshot, unless another probe or a core/network event invalidates it first.
A previously rendered UI snapshot also depends on JS receiving a fresh state.
The handset observation does not establish whether a failed probe had already
reached native status or JS.

To distinguish them on the emulator, compare server expiry, the last native
verification timestamp and a fresh native status read at expiry and after the
first failed probe. Record state, verification reason and capture/anti-leak
state only, never the profile or credentials. For a hard lab expiry, thread the
deadline to the native connection generation and fence probe confirmation and
recovery on it while retaining capture. Ordinary XHTTP has a renewable
controller lease, so the profile timestamp is not a hard disconnection deadline
for the release path.

The opted-in client now passes the API deadline as integer epoch milliseconds in
the existing routing envelope. Missing or expired deadlines are rejected by
native admission. The verification state invalidates at the deadline even
during a probe. The owning attempt stops its core and recovery while keeping
capture. On the emulator, verify that the next fresh native status and UI poll
no longer show protected after the fixture deadline, that capture stays held,
and that an old expiry cannot affect a new connection.
