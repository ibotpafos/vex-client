# Client merge and stable release admission

## Merge

`Native Reliability CI` reports `Client required merge checks` on every
same-repository pull request into `main`; no workflow-level PR path filter
can hide that check. Pull-request edits are included so retargeting to main
starts the required result. The scope reads the actual merge candidate. A narrow
Markdown-only change skips native work, while executable and unfamiliar
paths require shared checks and Android when relevant. Windows is not a
supported client and macOS is not part of routine CI; neither platform starts
a build on PR or main. Their retained workflows are manual. Draft-to-ready
does not restart the same check. Android debug build and JVM unit tests
share one Gradle invocation.

After the gate has produced a real green result, configure a `main` ruleset
to require pull requests and the exact `Client required merge checks` context
from GitHub Actions, keep strict up-to-date checks, block force pushes and
deletion, and leave the default bypass list empty. Then enable GitHub
auto-merge. Do not select auto-merge for existing PRs by default; enroll an
exact ready, same-repository head via its reviewed PR. Fork PRs remain
manual: import the reviewed changes to a maintainer branch for the full check.
Keep workflow/release changes under human review.

## Release

A passing merge is not a request to release. Only a strictly newer stable
Android version and build with `release_status: candidate` can produce a draft
release-intent artifact. The exact merged source and its previous main commit
are recorded after the normal shared/Android checks; Android versionCode
and package are validated by the existing release planner. An unchanged
candidate, notes-only edits, ordinary fixes, and docs cannot request a release.
Main pushes are grouped by their exact commit to prevent a later merge
from canceling a pending or running release check. Superseded PR runs
are still canceled.

The artifact is a **read-only signal**, not authorization and never triggers
signing or production from public PR CI. The private release controller must
independently verify the reviewed merged PR, exact main SHA and tree, required
checks, version/build, immutable tag uniqueness, and its own production
admission before submitting an explicit version intent. Use a scoped robot
credential owned by that controller, not a developer's personal token and not a
public workflow's token.

- Android: reuse the existing private `android_release` controller. It creates
  the immutable tag, waits on the existing signing/publish workflow, verifies
  provenance and APK signatures, and checks the first-party serving receipt.
- macOS stays manual. Do not generate an automatic release-intent artifact or
  invoke any tag or publishing path for it from this controller.
- Keep the existing publish environment review and protected signing, tag and
  webhook policies. Windows signing and promotion stay on their separate paths.
- Do not backfill old merges or overwrite a live version. On failure retain the
  previous stable pointer; inspect the durable status before retrying.

See [the signed release contract](GITHUB_RELEASES.md).
