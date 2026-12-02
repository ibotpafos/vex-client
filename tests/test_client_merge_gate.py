import importlib.util
import pathlib
import unittest

spec = importlib.util.spec_from_file_location(
    "scope", pathlib.Path(__file__).resolve().parents[1] / "scripts/client_merge_gate.py")
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)


class MergeGateTest(unittest.TestCase):
    def test_selects_lanes_without_omitting_unrecognized_changes(self):
        self.assertEqual(gate.classify(["README.md", "docs/notes.md"]), (False, False))
        self.assertEqual(gate.classify(["docs/tool.js"]), (True, False))
        self.assertEqual(gate.classify(["versions.json"]), (True, True))
        self.assertEqual(gate.classify(["native-windows/tests/example.ps1"]), (True, True))
        self.assertEqual(gate.classify([".github/workflows/native-windows-release-preflight.yml"]), (True, True))
        self.assertEqual(gate.classify(["unrecognized"]), (True, False))
        self.assertEqual(gate.classify([]), (True, True))

    def test_skipped_or_failed_required_lane_is_not_success(self):
        self.assertTrue(gate.passes("success", True, False, ["success"] * 3, "skipped"))
        self.assertFalse(gate.passes("success", True, False, ["success", "skipped", "success"], "skipped"))
        self.assertFalse(gate.passes("success", True, True, ["success"] * 3, "failure"))
        self.assertFalse(gate.passes("success", True, True, ["success"] * 3, "skipped"))
        self.assertFalse(gate.passes("success", True, True, ["success"] * 3, "cancelled"))
        self.assertTrue(gate.passes("success", True, True, ["success"] * 3, "success"))
        self.assertTrue(gate.passes("success", False, False, ["skipped"] * 3, "skipped"))
        self.assertFalse(gate.passes("skipped", False, False, ["skipped"] * 3, "skipped"))
        self.assertFalse(gate.passes("failure", False, False, ["skipped"] * 3, "skipped"))
        self.assertFalse(gate.passes("success", False, True, ["skipped"] * 3, "success"))


if __name__ == "__main__":
    unittest.main()
