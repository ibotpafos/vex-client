import copy
import unittest
from scripts.client_release_intent import select_intents


class ReleaseIntentTest(unittest.TestCase):
    def setUp(self):
        self.base = {
            "android": {"version": "1.0.95", "build": 1, "release_status": "candidate"},
            "native_macos": {"version": "0.1.91", "build": 121, "release_status": "candidate"},
        }

    def test_existing_candidates_do_not_release_again(self):
        after = copy.deepcopy(self.base)
        after["android"]["release_notes"] = "Notes only"
        self.assertEqual(select_intents(self.base, after), [])

    def test_monotonic_versioned_intent(self):
        after = copy.deepcopy(self.base)
        after["android"]["version"] = "1.0.96"
        self.assertEqual(select_intents(self.base, after), ["android-v1.0.96"])
        after["native_macos"].update(version="0.1.92", build=122)
        self.assertEqual(select_intents(self.base, after), ["android-v1.0.96"])

    def test_adjacent_main_commits_plan_only_the_exact_version_bump(self):
        bump = copy.deepcopy(self.base)
        bump["android"]["version"] = "1.0.96"
        following = copy.deepcopy(bump)
        following["android"]["release_notes"] = "Independent ordinary change"
        adjacent_pushes = ((self.base, bump), (bump, following))
        self.assertEqual([select_intents(*push) for push in adjacent_pushes], [["android-v1.0.96"], []])

    def test_desktop_version_does_not_trigger_automatic_release(self):
        after = copy.deepcopy(self.base)
        after["native_macos"].update(version="0.1.92", build=122)
        self.assertEqual(select_intents(self.base, after), [])

    def test_refuses_downgrade_build_reuse_and_non_candidate(self):
        for key, update in (
            ("android", {"version": "1.0.94"}),
            ("android", {"build": 2}),
            ("android", {"version": "1.0.96", "release_status": "published"}),
        ):
            with self.subTest(key=key, update=update):
                after = copy.deepcopy(self.base)
                after[key].update(update)
                with self.assertRaises(ValueError):
                    select_intents(self.base, after)


if __name__ == "__main__":
    unittest.main()
