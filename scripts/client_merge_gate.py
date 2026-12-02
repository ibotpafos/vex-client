"""Classify reviewed client changes and fail closed on missing CI lanes."""
import argparse
import os
import re
import subprocess
from pathlib import Path


def classify(paths):
    if not paths:
        return True, True
    docs_only = all(
        path in {"README.md", "CHANGELOG.md", "CONTRIBUTING.md", "SECURITY.md"}
        or (path.startswith("docs/") and path.endswith(".md"))
        for path in paths
    )
    windows = any(path.startswith("native-windows/")
                  or path.startswith(".github/workflows/native-windows")
                  or (path.startswith("scripts/") and re.search(r"native[_-]windows|windows[_-]native", path) is not None)
                  or path == "versions.json" for path in paths)
    return not docs_only, windows


def passes(scope, native, windows, lanes, windows_result):
    return (
        scope == "success"
        and (native or not windows)
        and all(result == ("success" if native else "skipped") for result in lanes)
        and windows_result == ("success" if windows else "skipped")
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("scope", "verify"))
    args = parser.parse_args()
    if args.action == "scope":
        if os.environ["IS_PR"] == "true":
            base = os.environ["BASE_COMMIT"]
            if not re.fullmatch(r"[a-f0-9]{40}", base):
                raise SystemExit("Missing or invalid PR base commit.")
            raw = subprocess.check_output(["git", "diff", "--name-only", "--no-renames", "-z", base, "HEAD", "--"])
            paths = [os.fsdecode(name) for name in raw.split(b"\0") if name]
            native, windows = classify(paths)
        else:
            native, windows = True, False
        with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as output:
            output.write(f"native={str(native).lower()}\nwindows={str(windows).lower()}\n")
        return
    env = os.environ
    if env.get("RUN_NATIVE") not in {"true", "false"} or env.get("RUN_WINDOWS") not in {"true", "false"}:
        raise SystemExit("Merge scope did not produce both required decisions.")
    if not passes(
        env["SCOPE_RESULT"], env["RUN_NATIVE"] == "true", env["RUN_WINDOWS"] == "true",
        [env["SHARED_RESULT"], env["ANDROID_RESULT"], env["MACOS_RESULT"]], env["WINDOWS_RESULT"],
    ):
        raise SystemExit("A required client CI lane did not finish successfully.")


if __name__ == "__main__":
    main()
