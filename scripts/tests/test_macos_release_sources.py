"""Exercise the release source gate against real, isolated Git checkouts."""
import importlib.util
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location(
    "macos_release_sources", Path(__file__).parents[1] / "verify_native_macos_release_sources.py")
gate = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gate)


class SourceGateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="macos-source-gate-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.client = self.repository(self.root)
        self.server = self.repository(self.root / "vpn-main")
        self.env = {"GITHUB_SHA": self.client, "GITHUB_REF": "refs/heads/main",
                    "VEX_NATIVE_SOURCE_COMMIT": self.client,
                    "VEX_VPN_SOURCE_COMMIT": self.server}

    def repository(self, root):
        root.mkdir(exist_ok=True)
        def git(*args):
            return subprocess.check_output(["git", "-C", str(root), *args],
                                           text=True, stderr=subprocess.DEVNULL).strip()
        git("init", "--quiet")
        (root / "source.txt").write_text(str(root))
        git("add", "source.txt")
        git("-c", "user.name=Source Gate", "-c", "user.email=source-gate@example.invalid",
            "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "fixture")
        return git("rev-parse", "HEAD")

    def verify(self, **changes):
        with patch.dict(os.environ, {**self.env, **changes}, clear=True):
            return gate.verify(self.root)

    def test_exact_pair_is_attested(self):
        result = self.verify()
        self.assertEqual((result["clientCommit"], result["vpnCommit"], result["workflowCommit"]),
                         (self.client, self.server, self.client))
        self.assertTrue(result["clientPinExplicit"] and result["vpnPinExplicit"])

    def test_original_three_input_dispatch_remains_supported(self):
        result = self.verify(VEX_NATIVE_SOURCE_COMMIT="", VEX_VPN_SOURCE_COMMIT="",
                             GITHUB_REF="refs/heads/legacy-manual-release")
        self.assertFalse(result["clientPinExplicit"] or result["vpnPinExplicit"])

    def test_moving_vpn_main_fails(self):
        with self.assertRaisesRegex(ValueError, "VPN main moved"):
            self.verify(VEX_VPN_SOURCE_COMMIT="1" * 40)

    def test_client_checkout_must_be_workflow_source(self):
        with self.assertRaisesRegex(ValueError, "Client checkout"):
            self.verify(GITHUB_SHA="2" * 40, VEX_NATIVE_SOURCE_COMMIT="")

    def test_foreign_client_pin_and_non_main_operator_dispatch_fail(self):
        for change in ({"VEX_NATIVE_SOURCE_COMMIT": "3" * 40},
                       {"GITHUB_REF": "refs/pull/123/head"}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.verify(**change)

    def test_short_or_expression_pins_fail(self):
        for value in ("main", "HEAD", "1" * 7, "A" * 40, "1" * 40 + "\n"):
            with self.subTest(pin=value), self.assertRaises(ValueError):
                self.verify(VEX_VPN_SOURCE_COMMIT=value)


class InternalReleaseTest(unittest.TestCase):
    def test_internal_release_preserves_production_preflight_flags(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            checkout = Path(temp_dir) / "checkout"
            scripts = checkout / "scripts"
            pkg_dir = checkout / "macos-native" / "build" / "pkg"
            scripts.mkdir(parents=True)
            pkg_dir.mkdir(parents=True)
            shutil.copy2(Path(__file__).resolve().parents[1] / "build_native_macos_internal_release.sh", scripts)
            (scripts / "test_macos_packaged_resources.py").write_text("")
            for name in (
                "build_native_macos_app.sh",
                "build_native_macos_pkg.sh",
                "build_native_macos_sparkle_release.sh",
            ):
                path = scripts / name
                path.write_text(
                    "#!/usr/bin/env bash\nset -euo pipefail\n"
                    'printf "%s %s\\n" "${0##*/}" "$*" >> "$CALLS_PATH"\n'
                    + ('bash "$(dirname "$0")/build_native_macos_app.sh"\n'
                       if name == "build_native_macos_sparkle_release.sh" else "")
                )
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
            calls = checkout / "calls.txt"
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
                CALLS_PATH=str(calls),
            )
            for build_pkg in ("0", "1"):
                with self.subTest(build_pkg=build_pkg):
                    calls.write_text("")
                    subprocess.run(
                        ["bash", str(scripts / "build_native_macos_internal_release.sh")],
                        check=True,
                        cwd=checkout,
                        env=env | {"VEX_NATIVE_BUILD_PKG": build_pkg},
                        capture_output=True,
                        text=True,
                    )
                    self.assertEqual(capture.read_text(), "1|0|self-signed|self-signed\n")
                    self.assertEqual(calls.read_text().splitlines(), [
                        "build_native_macos_sparkle_release.sh ",
                        "build_native_macos_app.sh ",
                        *(["build_native_macos_pkg.sh --reuse-built-app"] if build_pkg == "1" else []),
                    ])


if __name__ == "__main__":
    unittest.main()
