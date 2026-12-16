import loader from './vpn-module-loader.cjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { waitForVerifiedVpnConnection } from '../src/vpn/connectVerification.ts';


function loadNativeAdapter(statusReads, extraNative = {}, timerGlobals = { setTimeout, clearTimeout }) {
  let reads = 0;
  let listener;
  const clock = class extends Date { static now() { return 1_000_000; } };
  const disconnected = { state: 'disconnected', rxBytes: 0, txBytes: 0 };
  const native = {
    ...extraNative,
    connect: async () => ({ state: 'connected', rxBytes: 0, txBytes: 0, dataPlaneGeneration: 'fixture-generation' }),
    disconnect: async () => disconnected,
    status: async () => {
      const value = statusReads[reads++];
      assert.ok(value, 'Unexpected native status read');
      return typeof value === 'function' ? value() : value;
    },
  };
  function load(relativePath, dependencies = {}) {
    return loader.loadModule(fileURLToPath(new URL(relativePath, import.meta.url)), dependencies, { Date:clock, ...timerGlobals });
  }
  const adapter = load('../src/native/vexVpn.ts', {
    'react-native': {
      Platform: { OS: 'android' }, NativeModules: { VexVpn: native },
      NativeEventEmitter: class { addListener(_event, callback) { listener = callback; return { remove() {} }; } },
    },
    expo: {},
    '@/vpn/disconnectRecovery': { disconnectWithRecoveryTimeout: operation => operation },
    '@/vpn/vpnStatusVerification': load('../src/vpn/vpnStatusVerification.ts'),
    '@/vpn/nativeRoutingPolicy': { nativeRoutingParameters: () => '' },
  });
  return { adapter, reads: () => reads, emit: status => listener(status), clock };
}

function deferred() {
  let resolve;
  const promise = new Promise(ok => { resolve = ok; });
  return { promise, resolve };
}

const pending = { state: 'connected', rxBytes: 0, txBytes: 0, verified: false, dataPlaneVerified: true, dataPlaneGeneration: 'fixture-generation' };

function nativeTimers() {
  const pending = new Map();
  return {
    pending,
    methods: {
      scheduleVerificationTimer(id, delayMs) {
        return new Promise(resolve => {
          const timer = setTimeout(() => { pending.delete(id); resolve(true); }, delayMs);
          pending.set(id, { timer, resolve });
        });
      },
      cancelVerificationTimer(id) {
        const entry = pending.get(id);
        if (!entry) return;
        pending.delete(id);
        clearTimeout(entry.timer);
        entry.resolve(false);
      },
    },
  };
}

const pausedUiTimers = {
  setTimeout() { throw new Error('React Native UI frame timers are paused'); },
  clearTimeout() { throw new Error('React Native UI frame timers are paused'); },
};

test('native timers finish handshake polling while UI frame timers are paused', async () => {
  const timers = nativeTimers();
  const { adapter } = loadNativeAdapter([], timers.methods, pausedUiTimers);
  let reads = 0;
  const result = await waitForVerifiedVpnConnection(pending, async () => ({
    ...pending, verified: ++reads === 3, latestHandshakeEpochMillis: 1000,
  }), { minimumHandshakeEpochMillis: 1000, pollMs: 1, timeoutMs: 1000,
    scheduleTimeout: adapter.scheduleVpnVerificationTimeout });
  assert.equal(result.latestHandshakeEpochMillis, 1000);
  assert.equal(reads, 3);
  assert.equal(timers.pending.size, 0);
});

for (const hung of ['status', 'custom poll']) {
  test(`native deadline bounds a hung ${hung} with paused UI frame timers`, async () => {
    const timers = nativeTimers();
    const { adapter } = loadNativeAdapter([], timers.methods, pausedUiTimers);
    await assert.rejects(waitForVerifiedVpnConnection(pending,
      hung === 'status' ? () => new Promise(() => {}) : async () => pending,
      { timeoutMs: 25, wait: () => new Promise(() => {}),
        scheduleTimeout: adapter.scheduleVpnVerificationTimeout }), /VPN handshake timed out/);
    assert.equal(timers.pending.size, 0);
  });
}

test('canceling a native timer releases its promise and ignores late completion', async () => {
  const timers = nativeTimers();
  const { adapter } = loadNativeAdapter([], timers.methods, pausedUiTimers);
  let fired = 0;
  const cancel = adapter.scheduleVpnVerificationTimeout(1000, () => { fired++; });
  assert.equal(timers.pending.size, 1);
  cancel();
  cancel();
  await Promise.resolve();
  assert.equal(fired, 0);
  assert.equal(timers.pending.size, 0);
});

for (const native of [{}, { scheduleVerificationTimer() { throw new Error('partial ABI'); } }]) {
  test(`legacy native timer ABI retains JS scheduling: ${Object.keys(native).length} methods`, async () => {
    const { adapter } = loadNativeAdapter([], native);
    await new Promise(resolve => adapter.scheduleVpnVerificationTimeout(0, resolve));
  });
}

test('native timer registration failure cannot leave verification waiting forever', async () => {
  const { adapter } = loadNativeAdapter([], {
    scheduleVerificationTimer: async () => { throw new Error('native module invalidated'); },
    cancelVerificationTimer() {},
  }, pausedUiTimers);
  await assert.rejects(waitForVerifiedVpnConnection(pending, () => new Promise(() => {}), {
    timeoutMs: 1000, scheduleTimeout: adapter.scheduleVpnVerificationTimeout,
  }), /VPN handshake timed out/);
});

test('an already canceled operation cannot accept an initial verified status', async () => {
  const canceled = new Error('operation superseded');
  await assert.rejects(waitForVerifiedVpnConnection({ ...pending, verified: true }, async () => pending, {
    assertCurrent: () => { throw canceled; },
  }), error => error === canceled);
});

test('cancellation during a poll delay prevents the next native read', async () => {
  let current = true, reads = 0;
  const canceled = new Error('operation superseded');
  await assert.rejects(waitForVerifiedVpnConnection(pending, async () => {
    reads++;
    return { ...pending, verified: reads > 1 };
  }, {
    assertCurrent: () => { if (!current) throw canceled; },
    wait: async () => { current = false; },
  }), error => error === canceled);
  assert.equal(reads, 1);
});

test('a native status returned after cancellation cannot publish a fresh handshake', async () => {
  let current = true;
  const canceled = new Error('operation superseded');
  await assert.rejects(waitForVerifiedVpnConnection(pending, async () => {
    current = false;
    return { ...pending, verified: true };
  }, { assertCurrent: () => { if (!current) throw canceled; } }), error => error === canceled);
});

for (const state of ['connecting', 'verifying']) {
  test(`an initial ${state} status without verification fields cannot return early`, async () => {
    let reads = 0;
    const result = await waitForVerifiedVpnConnection({ state, rxBytes: 0, txBytes: 0 }, async () => {
      reads++;
      return { ...pending, verified: true };
    });
    assert.equal(reads, 1);
    assert.equal(result.state, 'connected');
  });

  test(`an initial ${state} status waits for a fresh verified connection`, async () => {
    let reads = 0;
    const result = await waitForVerifiedVpnConnection({ ...pending, state, verified: true }, async () => {
      reads++;
      return reads === 1
        ? { ...pending, state }
        : { ...pending, verified: true, latestHandshakeEpochMillis: 1000 };
    }, { minimumHandshakeEpochMillis: 1000, pollMs: 0 });
    assert.equal(reads, 2);
    assert.equal(result.state, 'connected');
    assert.equal(result.latestHandshakeEpochMillis, 1000);
  });

  test(`an initial ${state} status retains the verification deadline`, async () => {
    await assert.rejects(waitForVerifiedVpnConnection({ ...pending, state }, () => new Promise(() => {}), {
      timeoutMs: 20,
    }), /VPN handshake timed out/);
  });
}

for (const state of ['disconnected', 'disconnecting', 'error']) {
  test(`an initial ${state} status rejects without polling`, async () => {
    let reads = 0;
    await assert.rejects(waitForVerifiedVpnConnection({ ...pending, state }, async () => {
      reads++;
      return { ...pending, verified: true };
    }), /VPN backend did not enter/);
    assert.equal(reads, 0);
  });
}

test('an iOS extension may still be connecting when startVPNTunnel returns', async () => {
  const result = await waitForVerifiedVpnConnection({ ...pending, state: 'connecting' }, async () => ({
    ...pending, verified: true, latestHandshakeEpochMillis: 1000,
  }), { minimumHandshakeEpochMillis: 1000, pollMs: 0 });
  assert.equal(result.latestHandshakeEpochMillis, 1000);
});

test('a starting extension still needs a handshake before the same deadline', async () => {
  await assert.rejects(waitForVerifiedVpnConnection({ ...pending, state: 'connecting' }, async () => ({
    ...pending, state: 'connecting',
  }), { attempts: 2, pollMs: 0 }), /VPN handshake timed out/);
});

test('a ready fresh handshake is read before the first polling delay', async () => {
  const result = await waitForVerifiedVpnConnection(pending, async () => ({
    ...pending, verified: true, latestHandshakeEpochMillis: 1000,
  }), {
    minimumHandshakeEpochMillis: 1000,
    wait: async () => { throw new Error('unnecessary initial polling delay'); },
  });
  assert.equal(result.latestHandshakeEpochMillis, 1000);
});

test('an old handshake still waits and cannot satisfy a new attempt', async () => {
  let reads = 0;
  let waits = 0;
  const result = await waitForVerifiedVpnConnection(pending, async () => ({
    ...pending, verified: true, latestHandshakeEpochMillis: ++reads === 1 ? 900 : 1000,
  }), {
    minimumHandshakeEpochMillis: 1000,
    wait: async () => { waits++; },
  });
  assert.equal(waits, 1);
  assert.equal(result.latestHandshakeEpochMillis, 1000);
});

test('a stalled native status read cannot hold connection verification forever', async () => {
  const verification = waitForVerifiedVpnConnection(pending, () => new Promise(() => {}), {
    pollMs: 0, timeoutMs: 20,
  });
  let safetyTimer;
  const safety = new Promise((_, reject) => {
    safetyTimer = setTimeout(() => reject(new Error('test safety deadline exceeded')), 500);
  });
  try {
    await assert.rejects(Promise.race([verification, safety]), /VPN handshake timed out/);
  } finally { clearTimeout(safetyTimer); }
});

test('a status returned after suspension cannot be accepted beyond the deadline', async () => {
  let now = 100;
  await assert.rejects(waitForVerifiedVpnConnection(pending, async () => {
    now += 60_000;
    return { ...pending, verified: true };
  }, { pollMs: 0, timeoutMs: 1000, now: () => now }), /VPN handshake timed out/);
});

test('a current handshake within the deadline succeeds', async () => {
  const status = await waitForVerifiedVpnConnection(pending, async () => ({ ...pending, verified: true }), {
    pollMs: 0, timeoutMs: 1000,
  });
  assert.equal(status.verified, true);
});

test('connect verification reads a ready native handshake without the Android cache delay', async () => {
  const verified = { ...pending, verified:true, latestHandshakeEpochMillis: 1_000_000 };
  const f = loadNativeAdapter([{ state: 'disconnected', rxBytes: 0, txBytes: 0 }, verified]);
  const account=loader.accountFixture();
  const context = {
    ...f.adapter, ...account.api, Date: f.clock, Platform: { OS: 'android' }, session: {accessToken:'token-A',user:{id:'A'}},
    useRef:current=>({current}),useEffect:()=>{},useCallback:fn=>fn,isCurrentSessionOperation:()=>true,prepareClientNetworkDiagnostics:async()=>{},
    requireCurrentSession() {}, antiLeakEnabled: true,
    vpnProfileAddressMatchesDevice: () => true, androidVpnProfileWithinBinderBudget: () => true,
    getVpnApplicationSelection: async () => ({ mode: 'all', packageNames: [] }),
    dynamicRouteRuntime: { prepare:async()=>{}, attempts: profile => [{ profile }], clearActive() {} },
    profileEndpoint: () => 'fixture:443', withLastSuccessfulEndpoint: profile => profile,
    withTimeout: promise => promise, connectAttemptTimeoutMs: 25_000,
    cachedConnectAttemptTimeoutMs: 10_000, connectDiagnosticsPrepareTimeoutMs: 400,
    isUnverifiedProfileSource: profile => profile.source === 'local' || profile.hotProfileUsed === true,
    waitForVerifiedVpnConnection: (status, readStatus, options) => waitForVerifiedVpnConnection(status, readStatus, {
      ...options, wait: async () => { throw new Error('A cached pending status forced an unnecessary polling delay'); },
    }),
    isVpnTransportFallbackError: () => false,
  };
  const hook=loader.loadWithBindings('src/vpn/useVpnConnectionFlow.ts','useVpnConnectionFlow',context,{Date:f.clock}).useVpnConnectionFlow;
  const connect=hook(context).connectProfileWithEndpointFallback;
  const result = await connect({config:`[Interface]\nPrivateKey = ${account.keyPair.privateKey}`,device:account.device,locationId:'de'});
  assert.equal(result.status.latestHandshakeEpochMillis, 1_000_000);
  assert.equal(result.status.verified, true);
  assert.equal(f.reads(), 2);
  await f.adapter.getVpnStatus();
  assert.equal(f.reads(), 2, 'normal background reads retain the status cache');
});

test('fresh Android status reads still reject the previous handshake', async () => {
  const f = loadNativeAdapter([
    { ...pending, verified:true, latestHandshakeEpochMillis: 999_000 },
    { ...pending, verified:true, latestHandshakeEpochMillis: 1_000_000 },
  ]);
  const started = await f.adapter.connectVpn('fixture');
  let waits = 0;
  const result = await waitForVerifiedVpnConnection(started, () => f.adapter.getVpnStatus({ fresh: true }), {
    minimumHandshakeEpochMillis: 998_000, previousHandshakeEpochMillis: 999_000,
    wait: async () => { waits++; },
  });
  assert.equal(waits, 1);
  assert.equal(result.latestHandshakeEpochMillis, 1_000_000);
});

for (const resolveOldFirst of [true, false]) {
  test(`an older status read cannot replace or clear a fresh read (older completes first: ${resolveOldFirst})`, async () => {
    const old = deferred(), fresh = deferred();
    const f = loadNativeAdapter([() => old.promise, () => fresh.promise]);
    const oldRead = f.adapter.getVpnStatus();
    const freshRead = f.adapter.getVpnStatus({ fresh: true });
    const verified = { ...pending, verified:true, latestHandshakeEpochMillis: 1_000_000 };
    let joined;
    if (resolveOldFirst) {
      old.resolve(pending); await oldRead;
      joined = f.adapter.getVpnStatus();
      assert.equal(f.reads(), 2, 'old completion must not clear the newer in-flight read');
    }
    fresh.resolve(verified); await freshRead; await joined;
    if (!resolveOldFirst) { old.resolve(pending); await oldRead; }
    assert.equal((await f.adapter.getVpnStatus()).latestHandshakeEpochMillis, 1_000_000);
    assert.equal(f.reads(), 2, 'old completion must not replace the fresh cache');
  });
}

for (const mutation of ['connect', 'disconnect', 'event']) {
  test(`an older native status read cannot replace a newer ${mutation} snapshot`, async () => {
    const old = deferred();
    const f = loadNativeAdapter([() => old.promise]);
    const oldRead = f.adapter.getVpnStatus();
    let expected;
    if (mutation === 'connect') expected = await f.adapter.connectVpn('fixture');
    if (mutation === 'disconnect') expected = await f.adapter.disconnectVpn();
    if (mutation === 'event') {
      f.adapter.listenVpnStatusChanged(() => {});
      f.emit({ ...pending, latestHandshakeEpochMillis: 1_000_000 });
      expected = await f.adapter.getVpnStatus();
    }
    old.resolve({ ...pending, state: 'error' }); await oldRead;
    assert.equal((await f.adapter.getVpnStatus()).state, expected.state);
    assert.equal((await f.adapter.getVpnStatus()).latestHandshakeEpochMillis, expected.latestHandshakeEpochMillis);
    assert.equal(f.reads(), 1);
  });
}
for (const timeoutMs of [10_000, 15_000]) {
  test(`default polling uses the ${timeoutMs}ms deadline for a delayed fresh handshake`, async () => {
    let now = 0;
    let reads = 0;
    const freshAt = timeoutMs - 1000;
    const result = await waitForVerifiedVpnConnection(pending, async () => {
      reads++;
      return { ...pending, verified: now >= freshAt, latestHandshakeEpochMillis: now };
    }, {
      timeoutMs,
      minimumHandshakeEpochMillis: freshAt,
      now: () => now,
      wait: async (delayMs) => { now += delayMs; },
    });
    assert.equal(result.verified, true);
    assert.ok(now >= freshAt, `expected now >= ${freshAt}, got ${now}`);
    assert.ok(reads > 20, 'the old implicit attempt cap must not preempt the deadline');
  });
}

test('a silent cached AWG peer yields to recovery after a retry, but proof in progress gets the full deadline', async () => {
  for (const handshakeAt of [Infinity, 5500]) {
    let now=0;
    const check=waitForVerifiedVpnConnection(pending, async () => ({
      ...pending, verified:now>=9000, dataPlaneVerified:now>=9000,
      latestHandshakeEpochMillis:now>=handshakeAt ? 123 : 0,
      verificationReason:now>=handshakeAt ? 'data_plane_pending' : 'handshake_pending',
    }), {
      requireDataPlane:true, expectedDataPlaneGeneration:pending.dataPlaneGeneration,
      cachedPeer:true, timeoutMs:15000, now:()=>now, wait:async ms=>{now+=ms;},
    });
    if (handshakeAt===Infinity) {
      await assert.rejects(check,/traffic verification timed out/);
      assert.ok(now>=5500 && now<=7000, String(now));
    } else {
      assert.equal((await check).verified,true);
      assert.equal(now,9000);
    }
  }
});

test('an unresponsive peer exhausts the deadline without accepting a stale handshake', async () => {
  let now = 0;
  await assert.rejects(waitForVerifiedVpnConnection(pending, async () => ({
    ...pending, verified: true, latestHandshakeEpochMillis: 1000,
  }), {
    timeoutMs: 10_000,
    minimumHandshakeEpochMillis: 2000,
    now: () => now,
    wait: async (delayMs) => { now += delayMs; },
  }), /VPN handshake timed out/);
  assert.equal(now, 10_000);
});

test('an explicit attempt limit remains a caller-controlled bound', async () => {
  let now = 0;
  let reads = 0;
  await assert.rejects(waitForVerifiedVpnConnection(pending, async () => {
    reads++;
    return pending;
  }, {
    attempts: 2,
    timeoutMs: 10_000,
    now: () => now,
    wait: async (delayMs) => { now += delayMs; },
  }), /VPN handshake timed out/);
  assert.equal(reads, 2);
  assert.equal(now, 100);
});

for (const [name, proof] of [
  ['missing proof', {dataPlaneVerified:undefined}],
  ['unverified proof', {dataPlaneVerified:false}],
  ['foreign generation', {dataPlaneGeneration:'another-attempt'}],
  ['missing handshake', {latestHandshakeEpochMillis:undefined}],
]) {
  test(`Android admission cannot verify ${name}`,async()=>{
    const f=loadNativeAdapter([{...pending,verified:true,latestHandshakeEpochMillis:1_000_000,...proof}]);
    await assert.rejects(waitForVerifiedVpnConnection(pending,()=>f.adapter.getVpnStatus({fresh:true}),{
      requireDataPlane:true,expectedDataPlaneGeneration:'fixture-generation',attempts:1,
    }),/VPN traffic verification timed out/);
    assert.equal(f.reads(),1);
  });
}
test('Android verification accepts only the current native proof generation',async()=>{
  const f=loadNativeAdapter([{...pending,verified:true,latestHandshakeEpochMillis:1_000_000}]);
  const result=await waitForVerifiedVpnConnection(pending,()=>f.adapter.getVpnStatus({fresh:true}),{
    requireDataPlane:true,expectedDataPlaneGeneration:'fixture-generation',attempts:1,
  });
  assert.equal(result.dataPlaneVerified,true);assert.equal(result.dataPlaneGeneration,'fixture-generation');
});
