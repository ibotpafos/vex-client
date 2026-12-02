import assert from 'node:assert/strict';
import fs from 'node:fs';
import YAML from 'yaml';

const workflow = process.argv[2] ?? '.github/workflows/native-reliability-ci.yml';
const document = YAML.parseDocument(fs.readFileSync(workflow, 'utf8'));
assert.equal(document.errors.length, 0, 'Workflow must be valid YAML');
const config = document.toJS();
const packageConfig = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const lanes = { shared: 'ubuntu-24.04', android: 'ubuntu-24.04', macos: 'macos-26' };

function violations(value, packageValue = packageConfig) {
  const failures = [];
  const autolinking = packageValue.expo?.autolinking;
  if (JSON.stringify(autolinking?.ios?.buildFromSource) !== JSON.stringify(['expo-modules-core'])
    || autolinking?.buildFromSource !== undefined || autolinking?.android?.buildFromSource !== undefined) failures.push('iOS-only relocatable ExpoModulesCore source selection');
  if (value.permissions?.contents !== 'read' || Object.values(value.permissions ?? {}).includes('write')) failures.push('read-only permissions');
  if (!value.on?.pull_request || !value.on?.push || !Object.hasOwn(value.on ?? {}, 'workflow_dispatch')) failures.push('PR/main/manual triggers');
  if (!value.concurrency?.group || value.concurrency?.['cancel-in-progress'] !== true) failures.push('bounded concurrency');
  const pr = value.on?.pull_request ?? {};
  if (pr.paths || pr['paths-ignore'] || JSON.stringify(pr.branches) !== '["main"]'
    || JSON.stringify(pr.types) !== '["opened","synchronize","reopened"]') failures.push('every PR to main has a required result');
  if (value.jobs?.ios) failures.push('paused/absent client lane: ios');
  const scope = value.jobs?.scope;
  if (!scope?.if?.includes('github.event.pull_request.head.repo.full_name == github.repository')
    || !scope?.steps?.some(step => step.run?.includes('python3 scripts/client_merge_gate.py scope'))
    || scope?.steps?.[0]?.with?.['persist-credentials'] !== false) failures.push('read-only same-repository scope');
  const windows = value.jobs?.windows;
  if (windows?.uses !== './.github/workflows/native-windows-ci.yml' || windows?.secrets
    || windows?.needs !== 'scope' || windows?.if !== "needs.scope.outputs.windows == 'true'") failures.push('unsigned reusable Windows checks');
  const merge = value.jobs?.merge_gate;
  if (merge?.name !== 'Client required merge checks' || !merge?.if?.startsWith('always()')
    || JSON.stringify(merge?.needs) !== '["scope","shared","android","macos","windows"]'
    || !merge?.steps?.some(step => step.run === 'python3 scripts/client_merge_gate.py verify')) failures.push('fail-closed required merge gate');
  for (const [lane, runner] of Object.entries(lanes)) {
    const job = value.jobs?.[lane];
    if (!job) { failures.push(`missing client lane: ${lane}`); continue; }
    if (job['runs-on'] !== runner) failures.push(`standard hosted runner: ${lane}`);
    if (!(job['timeout-minutes'] > 0 && job['timeout-minutes'] <= 60)) failures.push(`bounded timeout: ${lane}`);
    if (job.needs !== 'scope' || !job.if?.includes(`needs.scope.outputs.${lane} == 'true'`) || !job.if?.includes('github.event.pull_request.head.repo.full_name == github.repository')) failures.push(`fork guard: ${lane}`);
    if (Object.values(job.permissions ?? {}).includes('write')) failures.push(`job write permissions: ${lane}`);
    const checkouts = (job.steps ?? []).filter(step => step.uses?.startsWith('actions/checkout@'));
    if (checkouts.length !== 1 || checkouts[0].with?.['persist-credentials'] !== false) failures.push(`credential-free checkout: ${lane}`);
    if (JSON.stringify(job).includes('secrets.')) failures.push(`no production secrets: ${lane}`);
    for (const step of (job.steps ?? []).filter(value => value.uses?.startsWith('actions/upload-artifact@'))) {
      // The only exception is short-lived, owned-PR transaction evidence. It
      // contains no compiled binaries and is never consumed by a release job.
      if (lane !== 'macos' || step.name !== 'Retain only helper transaction evidence'
        || step.uses !== 'actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a'
        || step.if !== "always() && steps.contract.outputs.ran == 'true'"
        || step.with?.name !== 'macos-contract-transaction'
        || step.with?.['retention-days'] !== 3
        || step.with?.path !== [
          '${{ runner.temp }}/macos-contract-transaction/MODIFIED_FILE.swift',
          '${{ runner.temp }}/macos-contract-transaction/DIFF_FILE.patch',
          '${{ runner.temp }}/macos-contract-transaction/VERIFICATION.txt',
          '${{ runner.temp }}/macos-contract-transaction/ROLLBACK.sh',
          '${{ runner.temp }}/macos-contract-transaction/RESULT.json',
          '${{ runner.temp }}/macos-contract-transaction/COMMAND_EVENTS.json',
        ].join('\n') + '\n') failures.push(`no routine artifact storage: ${lane}`);
    }
    const commands = (job.steps ?? []).map(step => step.run ?? '').join('\n');
    if (/npm run (?:ota:|.*:publish|.*:deploy-release)|package-native-windows\.ps1|publish-native-windows\.ps1|-allowProvisioningUpdates/.test(commands)) failures.push(`no signing/publication: ${lane}`);
    if (lane === 'android' && /(?:^|\n)\s*sdkmanager\s/.test(commands)) failures.push('explicit Android SDK tool path');
    if (['shared', 'android'].includes(lane) && !(job.steps ?? []).some(step => step.uses?.startsWith('actions/setup-go@') && step.with?.['go-version'] === '1.26.11')) failures.push(`pinned patched Go toolchain: ${lane}`);
    if (lane === 'android') {
      const sdkIndex = job.steps.findIndex(step => step.name === 'Install locked Android build components');
      const buildIndex = job.steps.findIndex(step => step.run?.includes('npm run android:build:debug:fast'));
      const gradle = job.steps.filter(step => step.run?.includes(':app:testDebugUnitTest'));
      if (gradle.length !== 1 || !gradle[0].run.includes('android:build:debug:fast')) failures.push('single Android Gradle build and test');
      if (sdkIndex < 0 || buildIndex < 0 || sdkIndex >= buildIndex
        || job.steps[sdkIndex].run?.trim() !== 'bash scripts/install_android_sdk_components.sh') failures.push('shared fail-closed Android SDK setup before build');
    }
    if (lane === 'macos') {
      if (job.env?.DEVELOPER_DIR !== '/Applications/Xcode_26.6.app/Contents/Developer') failures.push('supported pinned Xcode toolchain');
      if (!(job.steps ?? []).some(step => step.uses === 'actions/setup-go@924ae3a1cded613372ab5595356fb5720e22ba16'
        && step.with?.['go-version'] === '1.26.11' && step.with?.cache === false)) failures.push('pinned iOS bridge Go toolchain');
      const ios = (job.steps ?? []).find(step => step.name === 'Build the canonical iOS simulator app without signing');
      if (ios?.run?.trim() !== 'bash scripts/test_ios_simulator_build.sh'
        || !(ios['timeout-minutes'] > 0 && ios['timeout-minutes'] <= 40)) failures.push('bounded canonical iOS app qualification');
      const iosScope = job.steps.find(step => step.id === 'ios_scope');
      const iosSteps = job.steps.filter(step => /\biOS\b/.test(step.name ?? '') && step !== iosScope);
      if (iosScope?.env?.BASE_COMMIT !== '${{ github.event.pull_request.base.sha || github.event.before }}'
        || !iosScope?.run?.includes('git diff') || checkouts[0]?.with?.['fetch-depth'] !== 0
        || iosSteps.length !== 4 || iosSteps.some(step => step.if !== "(github.event_name == 'workflow_dispatch' && !inputs.skip_ios) || steps.ios_scope.outputs.run_ios == 'true'")) failures.push('Android-only CI scope with iOS qualification for native iOS changes');
      if (!(job.steps ?? []).some(step => step.run?.trim() === 'swift test --package-path macos-native')) failures.push('complete macOS suite');
      if (!(job.steps ?? []).some(step => step.run?.trim() === 'bash scripts/test_macos_runtime_reliability.sh')) failures.push('macOS runtime cancellation and recovery');
      if (!(job.steps ?? []).some(step => step.run?.includes('bash scripts/test_ios_tunnel_transitions.sh'))) failures.push('iOS transition and parser regressions');
      if (!(job.steps ?? []).some(step => step.run?.trim() === 'node --test tests/ios-expo-bridge-contract.test.cjs'
        && step.env?.VEX_SWIFTC === 'swiftc')) failures.push('iOS Expo bridge argument runtime regression');
      const transaction = (job.steps ?? []).find(step => step.id === 'contract');
      if (transaction?.if !== "github.event_name == 'pull_request'"
        || transaction?.env?.BASE_COMMIT !== '${{ github.event.pull_request.base.sha }}') failures.push('PR-only transaction baseline');
    }
    const required = {
      shared: ['npm run check', 'npm run build:web', 'actionlint', 'go test -race -timeout 45s ./...', 'govulncheck@v1.8.0'],
      android: ['bash scripts/install_android_sdk_components.sh', ':app:testDebugUnitTest', 'npm run android:build:debug:fast'],
      macos: ['swift build', '--target VEXNativeMac', 'swift test'],
    }[lane];
    for (const command of required) if (!commands.includes(command)) failures.push(`build/test command: ${lane}/${command}`);
  }
  return failures;
}

const failures = violations(config);
if (failures.length) {
  console.log(JSON.stringify({ status: 'fail', failures }));
  process.exitCode = 1;
} else {
  // Exercise actual negative configurations, not merely the happy path.
  const mutations = [
    value => { delete value.jobs.android; },
    value => { delete value.jobs.merge_gate; },
    value => { value.jobs.windows.secrets = 'inherit'; },
    value => { value.on.pull_request.paths = ['src/**']; },
    value => { value.jobs.ios = structuredClone(value.jobs.macos); },
    value => { value.jobs.windows = structuredClone(value.jobs.macos); },
    value => { value.jobs.android['runs-on'] = 'ubuntu-latest-16-cores'; },
    value => { value.jobs.macos['runs-on'] = 'macos-26-xlarge'; },
    value => { value.jobs.macos.env.DEVELOPER_DIR = '/Applications/Xcode_26.3.app/Contents/Developer'; },
    value => { value.jobs.macos.steps.find(step => step.uses?.startsWith('actions/setup-go@')).with['go-version'] = '1.25.x'; },
    value => { value.jobs.macos.steps.find(step => step.name === 'Build the canonical iOS simulator app without signing').run = 'bash scripts/test_ios_module_compile.sh'; },
    value => { value.jobs.macos.steps.find(step => step.name === 'Build the canonical iOS simulator app without signing').run += ' --regenerate-lock'; },
    value => { delete value.jobs.macos.steps.find(step => step.name === 'Build the canonical iOS simulator app without signing').if; },
    value => { value.jobs.android.steps.find(step => step.name === 'Install locked Android build components').run = 'sdkmanager \"platform-tools\"'; },
    value => { value.jobs.android.steps.find(step => step.name === 'Install locked Android build components').run += ' || true'; },
    value => { const index = value.jobs.android.steps.findIndex(step => step.name === 'Install locked Android build components'); value.jobs.android.steps.push(value.jobs.android.steps.splice(index, 1)[0]); },
    value => { value.jobs.android.steps.find(step => step.uses?.startsWith('actions/setup-go@')).with['go-version'] = '1.24.x'; },
    value => { value.permissions.contents = 'write'; },
    value => { value.jobs.android.env = { SIGNING_KEY: '${{ secrets.PRODUCTION_KEY }}' }; },
    value => { value.jobs.shared.steps[0].with['persist-credentials'] = true; },
    value => { value.jobs.macos.steps.push({ uses: 'actions/upload-artifact@v4' }); },
    value => { value.jobs.macos.steps.find(step => step.name === 'Test all native macOS behavior').run += ' --filter SparkleUpdateTests'; },
    value => { value.jobs.macos.steps.find(step => step.name === 'Test all native macOS behavior').run += ' || true'; },
    value => { value.jobs.macos.steps = value.jobs.macos.steps.filter(step => step.run?.trim() !== 'bash scripts/test_macos_runtime_reliability.sh'); },
    value => { value.jobs.macos.steps.find(step => step.run?.includes('bash scripts/test_ios_tunnel_transitions.sh')).run = 'ruby -c modules/vex-vpn/ios/VexVpn.podspec'; },
    value => { value.jobs.macos.steps = value.jobs.macos.steps.filter(step => step.run?.trim() !== 'node --test tests/ios-expo-bridge-contract.test.cjs'); },
    value => { delete value.jobs.macos.steps.find(step => step.run?.trim() === 'node --test tests/ios-expo-bridge-contract.test.cjs').env.VEX_SWIFTC; },
    value => { value.jobs.macos.steps.find(step => step.id === 'contract').if = 'always()'; },
    value => { value.jobs.macos.steps.find(step => step.name === 'Retain only helper transaction evidence').with.path += 'dist/**'; },
    (value, packageValue) => { delete packageValue.expo.autolinking.ios.buildFromSource; },
    (value, packageValue) => { packageValue.expo.autolinking.buildFromSource = ['expo-modules-core']; },
    (value, packageValue) => { packageValue.expo.autolinking.android = { buildFromSource: ['expo-modules-core'] }; },
  ];
  for (const mutate of mutations) {
    const candidate = structuredClone(config);
    const packageCandidate = structuredClone(packageConfig);
    mutate(candidate, packageCandidate);
    assert.ok(violations(candidate, packageCandidate).length > 0, 'Unsafe/incomplete CI fixture must be rejected');
  }
  console.log(JSON.stringify({ status: 'pass', lanes: Object.keys(lanes), negativeFixtures: mutations.length }));
}
