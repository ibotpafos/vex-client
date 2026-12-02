"""Plan release intents without signing, tagging or touching production."""
import argparse
import json
import os
import re
import subprocess
from pathlib import Path

if __package__:
    from .client_release import android_version_code, plan
else:
    from client_release import android_version_code, plan


def version_tuple(version):
    if not isinstance(version, str) or not re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", version):
        raise ValueError("Invalid stable version.")
    return tuple(map(int, version.split(".")))


def build_number(platform, entry):
    build = entry["build"]
    if type(build) is not int or build <= 0:
        raise ValueError("Invalid stable build.")
    return android_version_code(entry["version"], build) if platform == "android" else build


def select_intents(before, after):
    tags = []
    for key, platform in (("android", "android"), ("native_macos", "macos")):
        old, new = before[key], after[key]
        if (old["version"], old["build"]) == (new["version"], new["build"]):
            continue
        if new.get("release_status") != "candidate":
            raise ValueError(f"{platform}: a new version must be explicitly marked candidate.")
        if version_tuple(new["version"]) <= version_tuple(old["version"]):
            raise ValueError(f"{platform}: the new version must be strictly higher.")
        if build_number(platform, new) <= build_number(platform, old):
            raise ValueError(f"{platform}: the new encoded/build number must be strictly higher.")
        tags.append(f"{platform}-v{new['version']}")
    return tags


def git(*args):
    return subprocess.check_output(["git", *args], text=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if not re.fullmatch(r"[a-f0-9]{40}", args.base):
        raise SystemExit("An exact previous commit is required.")
    source = git("rev-parse", "HEAD").strip()
    if git("merge-base", args.base, source).strip() != args.base:
        raise SystemExit("Release proposal must extend its exact base.")
    git("diff", "--quiet", "HEAD", "--", "versions.json", "app.json")
    before = json.loads(git("show", f"{args.base}:versions.json"))
    after = json.loads(Path("versions.json").read_text())
    intents = [plan(tag, True) for tag in select_intents(before, after)]
    print(json.dumps({"source_commit": source, "intent_count": len(intents)}))
    if os.environ.get("GITHUB_OUTPUT"):
        with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as output:
            output.write(f"intent_count={len(intents)}\n")
    if args.output and intents:
        document = {"schema_version": 1, "source_commit": source, "base_commit": args.base, "releases": intents}
        args.output.write_text(json.dumps(document, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
