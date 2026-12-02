import importlib.util
import pathlib
import unittest

spec = importlib.util.spec_from_file_location(
    "scope", pathlib.Path(__file__).resolve().parents[1] / "scripts/client_merge_gate.py")
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)


class MergeGateTest(unittest.TestCase):
    def test_only_android_is_built_automatically(self):
        self.assertEqual(gate.classify(["README.md", "docs/notes.md"]), (False, False))
        self.assertEqual(gate.classify(["versions.json"]), (True, True))
        self.assertEqual(gate.classify(["native-windows/tests/example.ps1"]), (True, False))
        self.assertEqual(gate.classify([".github/workflows/native-windows-release-preflight.yml"]), (True, False))
        self.assertEqual(gate.classify(["android/app/src/Main.kt"]), (True, True))
        self.assertEqual(gate.classify(["modules/vex-vpn/android/src/Main.kt"]), (True, True))
        self.assertEqual(gate.classify(["macos-native/Sources/Test.swift"]), (True, False))
        self.assertEqual(gate.classify(["macos-native/Sources/Test.swift", "android/app/src/Main.kt"]), (True, True))
        self.assertEqual(gate.classify(["unrecognized"]), (True, True))
        self.assertEqual(gate.classify([]), (True, True))

    def test_skipped_or_failed_required_lane_is_not_success(self):
        self.assertTrue(gate.passes("success", [True, True], ["success", "success"]))
        self.assertFalse(gate.passes("success", [True, True], ["success", "skipped"]))
        self.assertFalse(gate.passes("success", [True, True], ["success", "failure"]))
        self.assertFalse(gate.passes("success", [True, True], ["success", "cancelled"]))
        self.assertTrue(gate.passes("success", [False, False], ["skipped", "skipped"]))
        self.assertFalse(gate.passes("skipped", [False, False], ["skipped", "skipped"]))
        self.assertFalse(gate.passes("failure", [False, False], ["skipped", "skipped"]))


if __name__ == "__main__":
    unittest.main()
