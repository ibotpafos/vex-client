import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"


class ReleaseWorkflowPolicyTest(unittest.TestCase):
    def test_native_reliability_ci_covers_awg3_recovery_targets(self) -> None:
        workflow = (WORKFLOWS / "native-reliability-ci.yml").read_text()
        for required in (
            "pull_request:",
            "push:",
            "workflow_dispatch:",
            "actions/setup-java@b6effb05e454b25005698d916606bdc6ffcbf961",
            "java-version: \"17\"",
            "npm run android:build:debug:fast -- :app:testDebugUnitTest",
            "swift build --package-path macos-native --target VEXNativeMac",
            "run: swift test --package-path macos-native\n",
            "/Applications/Xcode_26.6.app/Contents/Developer",
            "npm run check",
        ):
            self.assertIn(required, workflow)
        scripts = json.loads((ROOT / "package.json").read_text())["scripts"]
        self.assertIn("scripts/android_debug_build.sh", scripts["android:build:debug:fast"])
        self.assertIn("android_build_prepare.sh", (ROOT / "scripts/android_debug_build.sh").read_text())
        self.assertIn("bootstrap_amneziawg_android.sh", (ROOT / "scripts/android_build_prepare.sh").read_text())
        self.assertTrue((ROOT / "android/app/src/test/java/com/vexguard/app/vpn/VpnNetworkRecoveryTest.kt").is_file())
        for suite in ("NativeParityModelTests", "VEXSessionStoreTests", "SparkleUpdateTests"):
            self.assertTrue((ROOT / "macos-native/Tests/VEXNativeMacTests" / f"{suite}.swift").is_file())
        helper = ROOT / "macos-native/Tests/VEXPrivilegedHelperTests/VEXPrivilegedHelperCoreTests.swift"
        self.assertIn("testPFEndpointRulesUseValidatedAddressFamilyAndPort", helper.read_text())
        for required in (
            "npm run test:unit",
            "npm run typecheck",
            "npm run lint",
            "npm run test:awg-upstream",
        ):
            self.assertIn(required, scripts["check"])

    def test_windows_workflow_job_conditions_do_not_reference_secrets(self) -> None:
        workflow = (WORKFLOWS / "native-windows-ci.yml").read_text()
        package_job = workflow.split("\n  package_release:\n", 1)[1]
        condition = package_job.split("    runs-on:", 1)[0]
        self.assertNotIn("secrets.", condition)
        self.assertIn("github.event_name == 'workflow_dispatch'", condition)

    def test_windows_beta_preparation_preserves_signed_lifecycle_gates(self) -> None:
        workflow = (WORKFLOWS / "native-windows-ci.yml").read_text()
        package_job = workflow.split("\n  package_release:\n", 1)[1]
        self.assertIn("options: [stable, beta]", workflow)
        self.assertIn("inputs.release_channel || 'stable'", package_job)
        self.assertLess(package_job.index("Release channel must be stable or beta."),
                        package_job.index("stage-runtime-assets.ps1"))
        for path in ("out/$channel/x64/$candidateVersion", "$channel/x64/$precedingVersion"):
            self.assertIn(path, package_job)
        self.assertIn("needs: [portable, build, macos_reference, vpn_acceptance]", package_job)
        self.assertIn("invoke-signed-install-acceptance.ps1 -DisposableRunner", package_job)
        self.assertIn("Retain signed release artifacts for review", package_job)

    def test_legacy_desktop_release_workflows_are_removed(self) -> None:
        self.assertFalse((WORKFLOWS / "windows-release.yml").exists())
        self.assertFalse((WORKFLOWS / "linux-release.yml").exists())

    def test_native_release_entrypoints_are_present(self) -> None:
        package = (ROOT / "package.json").read_text()
        self.assertIn('"native:macos:release"', package)
        self.assertIn('"native:windows:package"', package)
        self.assertNotIn('"' + 'ta' + 'uri:cli"', package)
        self.assertNotIn('"linux:release"', package)
        self.assertNotIn('"windows:release"', package)

    def test_native_macos_self_signed_release_workflow_is_fail_closed(self) -> None:
        workflow = (WORKFLOWS / "native-macos-release.yml").read_text()
        for required in (
            "workflow_dispatch:",
            "/Applications/Xcode_26.3.app/Contents/Developer",
            "VEX_MACOS_APPLICATION_P12_BASE64",
            "VEX_MACOS_APPLICATION_P12_PASSWORD",
            "VEX_SELF_SIGNED_APP_CERT_SHA256",
            "VEX_SPARKLE_PRIVATE_ED_KEY_BASE64",
            "VEX_SPARKLE_PUBLIC_ED_KEY",
            "VEX_RELEASE_REPOSITORY_TOKEN",
            "VEX_NATIVE_PRODUCTION: \"1\"",
            "VEX_NATIVE_SIGNING_MODE: self-signed",
            "VEX_NATIVE_REQUIRE_DEVELOPER_ID: \"0\"",
            "VEX_NATIVE_BUILD_PKG: \"0\"",
            "VEX_NOTARIZE: \"0\"",
            "RUN_PUBLIC_PREFLIGHT: \"0\"",
            "subject=issuer",
            "SHA-1 hash:",
            "security delete-keychain",
            "if: always()",
            "actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a",
        ):
            self.assertIn(required, workflow)

        self.assertNotIn("pull_request:", workflow)
        self.assertNotIn("push:", workflow)
        self.assertLess(
            workflow.index("- name: Validate release inputs"),
            workflow.index("- name: Checkout production downloads repository"),
        )
        self.assertNotIn("VEX_NOTARY_APPLE_ID", workflow)
        self.assertNotIn("VEX_MACOS_INSTALLER_P12_BASE64", workflow)
        self.assertNotIn("security add-trusted-cert", workflow)

    def test_autonomous_release_preserves_self_signed_production_contract(self) -> None:
        autonomous = (ROOT / "scripts" / "release_native_macos_autonomous.sh").read_text()
        internal = (ROOT / "scripts" / "build_native_macos_internal_release.sh").read_text()
        self.assertIn("export VEX_NATIVE_PRODUCTION=1", autonomous)
        self.assertIn("export VEX_NATIVE_SIGNING_MODE=self-signed", autonomous)
        self.assertIn("export VEX_NATIVE_REQUIRE_DEVELOPER_ID=0", autonomous)
        self.assertIn("export VEX_NATIVE_BUILD_PKG=0", autonomous)
        self.assertIn("export VEX_NOTARIZE=0", autonomous)
        self.assertIn('${VPN_REPO}/clients/web/public/downloads/native-macos', autonomous)
        self.assertIn('VEX_NATIVE_PRODUCTION="${VEX_NATIVE_PRODUCTION}"', internal)
        self.assertIn('VEX_NATIVE_REQUIRE_DEVELOPER_ID="${VEX_NATIVE_REQUIRE_DEVELOPER_ID}"', internal)
        self.assertIn('if [[ "${VEX_NATIVE_BUILD_PKG:-1}" == "1" ]]', internal)

    def test_internal_release_preserves_production_preflight_flags(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            checkout = Path(temp_dir) / "checkout"
            scripts = checkout / "scripts"
            pkg_dir = checkout / "macos-native" / "build" / "pkg"
            scripts.mkdir(parents=True)
            pkg_dir.mkdir(parents=True)
            shutil.copy2(ROOT / "scripts" / "build_native_macos_internal_release.sh", scripts)
            (scripts / "test_macos_packaged_resources.py").write_text(
                "from pathlib import Path\nPath('resources-checked').touch()\n"
            )
            for name in (
                "build_native_macos_app.sh",
                "build_native_macos_pkg.sh",
                "build_native_macos_sparkle_release.sh",
            ):
                path = scripts / name
                path.write_text("#!/usr/bin/env bash\nset -euo pipefail\n")
                path.chmod(0o755)
            (pkg_dir / "fixture.pkg").write_bytes(b"fixture")
            preflight = scripts / "native_macos_production_preflight.sh"
            preflight.write_text(
                "#!/usr/bin/env bash\nset -euo pipefail\n"
                "printf '%s|%s|%s|%s\\n' \"$VEX_NATIVE_PRODUCTION\" "
                "\"$VEX_NATIVE_REQUIRE_DEVELOPER_ID\" \"$VEX_NATIVE_DISTRIBUTION_MODE\" "
                "\"$VEX_NATIVE_SIGNING_MODE\" "
                '> \"$CAPTURE_PATH\"\n'
            )
            preflight.chmod(0o755)
            capture = checkout / "captured.txt"
            env = os.environ.copy()
            env.update(
                VEX_NATIVE_VERSION="9.9.9",
                VEX_NATIVE_BUILD="999",
                VEX_NATIVE_PRODUCTION="1",
                VEX_NATIVE_REQUIRE_DEVELOPER_ID="0",
                VEX_NATIVE_DISTRIBUTION_MODE="self-signed",
                VEX_NATIVE_SIGNING_MODE="self-signed",
                VEX_NATIVE_BUILD_PKG="0",
                CAPTURE_PATH=str(capture),
            )
            subprocess.run(
                ["bash", str(scripts / "build_native_macos_internal_release.sh")],
                check=True,
                cwd=checkout,
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertTrue((checkout / "resources-checked").is_file())
            self.assertEqual(capture.read_text(), "1|0|self-signed|self-signed\n")

    def test_local_release_cache_keeps_mutable_sources_worktree_local(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            checkout = Path(temp_dir) / "checkout"
            scripts = checkout / "scripts"
            scripts.mkdir(parents=True)
            for name in ("local_release_env.sh", "setup_local_release_cache.sh"):
                shutil.copy2(ROOT / "scripts" / name, scripts / name)

            cache_root = Path(temp_dir) / "cache"
            legacy_source_cache = cache_root / "external-amnezia"
            legacy_source_cache.mkdir(parents=True)
            sentinel = legacy_source_cache / "keep-me.txt"
            sentinel.write_text("shared cache stays intact\n")
            external_parent = checkout / "external"
            external_parent.mkdir(parents=True)
            (external_parent / "amnezia").symlink_to(legacy_source_cache)

            env = os.environ.copy()
            env["VEX_LOCAL_RELEASE_CACHE_ROOT"] = str(cache_root)
            subprocess.run(
                ["bash", str(scripts / "setup_local_release_cache.sh")],
                check=True,
                cwd=checkout,
                env=env,
                capture_output=True,
                text=True,
            )

            external_amnezia = checkout / "external" / "amnezia"
            self.assertTrue(external_amnezia.is_dir())
            self.assertFalse(external_amnezia.is_symlink())
            self.assertTrue(sentinel.exists())


if __name__ == "__main__":
    unittest.main()
