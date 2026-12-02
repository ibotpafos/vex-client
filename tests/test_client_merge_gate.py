import importlib.util
import pathlib
import unittest

spec = importlib.util.spec_from_file_location(
    "scope", pathlib.Path(__file__).resolve().parents[1] / "scripts/client_merge_gate.py")
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)


class MergeGateTest(unittest.TestCase):
    def test_selects_lanes_without_omitting_unrecognized_changes(self):
        self.assertEqual(gate.classify(["README.md", "docs/notes.md"]), (False, False, False, False))
        self.assertEqual(gate.classify(["docs/tool.js"]), (True, True, True, True))
        self.assertEqual(gate.classify(["versions.json"]), (True, True, True, True))
        self.assertEqual(gate.classify(["native-windows/tests/example.ps1"]), (True, False, False, True))
        self.assertEqual(gate.classify([".github/workflows/native-windows-release-preflight.yml"]), (True, False, False, True))
        self.assertEqual(gate.classify(["android/app/src/Main.kt"]), (True, True, False, False))
        self.assertEqual(gate.classify(["modules/vex-vpn/android/src/Main.kt"]), (True, True, False, False))
        self.assertEqual(gate.classify(["macos-native/Sources/Test.swift"]), (True, False, True, False))
        self.assertEqual(gate.classify(["macos-native/Sources/Test.swift", "android/app/src/Main.kt"]), (True, True, True, False))
        self.assertEqual(gate.classify(["unrecognized"]), (True, True, True, True))
        self.assertEqual(gate.classify([]), (True, True, True, True))

    def test_skipped_or_failed_required_lane_is_not_success(self):
        need = [True, True, False, False]
        self.assertTrue(gate.passes("success", need, ["success", "success", "skipped", "skipped"]))
        self.assertFalse(gate.passes("success", need, ["success", "skipped", "skipped", "skipped"]))
        self.assertFalse(gate.passes("success", need, ["success", "failure", "skipped", "skipped"]))
        self.assertFalse(gate.passes("success", need, ["success", "cancelled", "skipped", "skipped"]))
        self.assertTrue(gate.passes("success", [False] * 4, ["skipped"] * 4))
        self.assertFalse(gate.passes("skipped", [False] * 4, ["skipped"] * 4))
        self.assertFalse(gate.passes("failure", [False] * 4, ["skipped"] * 4))


if __name__ == "__main__":
    unittest.main()
