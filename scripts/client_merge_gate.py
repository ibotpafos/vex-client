"""Classify reviewed client changes and fail closed on missing CI lanes."""
import argparse
import os
import re
import subprocess
from pathlib import Path


LANES = ("shared", "android")


def docs_only(path):
    return path in {"README.md", "CHANGELOG.md", "CONTRIBUTING.md", "SECURITY.md"} or (
        path.startswith("docs/") and path.endswith(".md")
    )


def desktop_only(path):
    return (path.startswith(("native-windows/", "macos-native/", "ios/"))
            or re.match(r"^modules/[^/]+/ios/", path) is not None
            or path.startswith((".github/workflows/native-windows", ".github/workflows/native-macos"))
            or (path.startswith("scripts/") and re.search(r"native[_-]windows|windows[_-]native", path) is not None))


def classify(paths):
    if not paths:
        return True, True
    code = [path for path in paths if not docs_only(path)]
    return bool(code), any(not desktop_only(path) for path in code)


def passes(scope, required, results):
    return scope == "success" and len(required) == len(results) == len(LANES) and all(
        result == ("success" if needed else "skipped")
        for needed, result in zip(required, results, strict=True)
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("scope", "verify"))
    args = parser.parse_args()
    if args.action == "scope":
        if os.environ["DETECT_SCOPE"] == "true":
            base = os.environ["BASE_COMMIT"]
            if not re.fullmatch(r"[a-f0-9]{40}", base):
                raise SystemExit("Missing or invalid comparison base commit.")
            raw = subprocess.check_output(["git", "diff", "--name-only", "--no-renames", "-z", base, "HEAD", "--"])
            paths = [os.fsdecode(name) for name in raw.split(b"\0") if name]
            required = classify(paths)
        else:
            required = (True, True)
        with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as output:
            for lane, needed in zip(LANES, required, strict=True):
                output.write(f"{lane}={str(needed).lower()}\n")
        return
    env = os.environ
    required = [env.get(f"RUN_{lane.upper()}") for lane in LANES]
    if any(value not in {"true", "false"} for value in required):
        raise SystemExit("Merge scope did not produce all required decisions.")
    if not passes(env["SCOPE_RESULT"], [value == "true" for value in required],
                  [env[f"{lane.upper()}_RESULT"] for lane in LANES]):
        raise SystemExit("A required client CI lane did not finish successfully.")


if __name__ == "__main__":
    main()
