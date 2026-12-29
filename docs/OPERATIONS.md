# Operational Procedures

This document outlines the standard operating procedures for maintaining and hardening this repository.

## Verification Matrix

All pull requests and hardening passes must pass the following verification gates:

| Gate           | Command                | Requirement                                         |
| -------------- | ---------------------- | --------------------------------------------------- |
| **Build**      | `npm run build`        | Must compile without errors.                        |
| **Lint**       | `npm run lint`         | Must pass without warnings or errors.               |
| **Format**     | `npm run format:check` | Code must be formatted according to Prettier rules. |
| **Unit Tests** | `npm run test:run`     | All unit tests must pass.                           |
| **Type Check** | `npm run check`        | TypeScript compiler must pass without errors.       |

## Auto-fix & Improvement Policy

### Allowed Automatic Fixes

- Lint & formatting fixes (`prettier`, `eslint --fix`).
- Test repairs (fixing selectors, assertions, mocks).
- Small product bugfixes where tests prove a regression.
- Small, measurable UX and performance micro-optimizations.
- Adding or tightening smoke tests and improving build scripts.

### Disallowed

- Large refactors, schema/API changes.
- Adding new external services or dependencies without approval.
- Committing secrets.
- Removing tests or masking failures.

## Hardening Workflow

1.  **Inventory & Diagnose**: Check current state, run verification matrix.
2.  **Iterative Remediation**: Fix failures using the allowed policy.
3.  **Proactive Improvement**: Implement small, high-impact improvements.
4.  **Deliver Green PR**: Submit fully-tested changes.

## Windows release assets

Windows installers use the existing manual **Deploy Web App** workflow. Creating
a tag creates a draft release; it does not build or attach an installer.

Before publishing a release that advertises Windows support:

1. Wait for the matching draft GitHub release to exist.
2. Run **Deploy Web App** from the release commit with the matching `tag` input
   (for example, `v1.5.0`) and **build_windows_installer** enabled. Choose the
   deployment environment intended for that release.
3. Verify that `QuestarrSetup-<version>-windows-x64.exe` and its `.sha256` file
   are attached to the matching release. The version comes from `package.json`
   on the workflow's selected ref, so it must match the release.
4. Publish the release only after verifying its assets.

The installer job treats a missing matching release as a skipped attachment.
If that occurs, attach the executable and checksum from the workflow artifact
to the matching draft release before publishing. Tagging, dispatching the
deployment workflow, and publication remain maintainer actions.

## Publishing the stable Docker image

Only a `production` run of **Deploy Web App** moves the `latest` tag; `test` and `dev` runs never do. After tagging a stable release, run the workflow from the release tag (`Use workflow from` the tag, not `main`) with `environment` set to `production` and the `tag` input set to the release tag (for example `v1.7.3`). Production always builds multi-arch (amd64 and arm64) and pushes `latest`, the release tag and `production-sha-<hash>` as the same image to GHCR and Docker Hub. The multi-arch build can take well over half an hour when the layer cache is cold.

The workflow starts with the SCA gate (`scripts/audit-prod.mjs`), which runs against the lockfile of the selected ref and blocks on any high advisory not covered by the VEX feed. The job also installs dependencies and checks licenses, and any of its three steps blocks publication. Read the failed step first. A tag cannot be changed, so if an audit advisory can be fixed by a dependency override or bump, ship a patch release from the tag with that change (as 1.7.3 did for `es-toolkit`); for an install or license failure, fix the cause the same way on a patch release. Never bypass the gate.

Afterwards, check that `latest` and the release tag have the same digest on both registries. Running a stable release as `test` (for example to build the image for the Helm chart, see below) leaves `latest` on the previous release.

## One-button stable release

**Publish Release** (`release-publish.yml`) replaces the manual tag, deploy and publish steps. Merge the version bump and the `docs/CHANGELOG.md` section first, then open **Actions → Publish Release → Run workflow** on `main` (the GitHub mobile app works too), enter the version without the `v` (for example `1.8.0`) and run it. The workflow:

1. Refuses anything that is not `X.Y.Z`, any version older than the newest stable tag (so `latest` cannot go backwards), and any version where `package.json` or the CHANGELOG disagree.
2. Creates the `vX.Y.Z` tag on `main` if it does not exist, then runs **Create Release** on it (a tag pushed with the workflow token does not trigger `release.yml` by itself). An existing tag or draft is reused as it is.
3. Runs **Deploy Web App** from the tag with `environment` set to `production`, `tag` set to the tag and `build_windows_installer` on, and waits for it.
4. Checks that `latest` and the version tag have the same digest on GHCR and Docker Hub, and that the Windows installer and its checksum are attached to the draft.
5. Publishes the draft as the latest release.

The deploy happens before the publication: if a later check fails, Docker `latest` has already moved to the new image while the GitHub release is still a draft. Fix the cause and run again (the image is rebuilt), or move `latest` back to the older image without rebuilding, by pointing it at the older version tag on both registries (`docker buildx imagetools create -t ghcr.io/doezer/questarr:latest ghcr.io/doezer/questarr:vOLD`, and the same for `docker.io/doezer/questarr`). A published release is never modified. Deploy Web App refuses a production run for a stable tag older than the newest one, before `latest` moves (to roll `latest` back on purpose after a bad release, run Deploy Web App by hand with `environment` production, the older `tag` and **allow_rollback** ticked); the publication step checks the same thing again, but only when **publish** is ticked, so before publishing a draft by hand, check the newest stable tag yourself and compare the digests of `latest` and the version tag (`docker buildx imagetools inspect <image>:latest --format '{{.Manifest.Digest}}'`, same for the tag) on both registries right before you publish, because a test deploy in between can replace the version image. The release notes include the exhaustive screenshot gallery (see below); untick **publish** to run every step except publication, review the draft, and publish it yourself. Nothing is published if an earlier step fails: the draft stays a draft. Running the workflow again resumes: it reuses the tag (which must be on `main`), waits for or re-runs the failed jobs of the last Create Release run, and publishes only when the draft has every expected asset. If a draft exists but no Create Release run does (the draft was made by hand), only its assets are checked: when one is missing the workflow stops, so delete the draft and run again. If the tag is on an old commit and the fix is on `main`, first stop any Publish Release run for that tag, then cancel every Create Release and Deploy Web App run for it and wait until each one shows as completed, since a cancelled run can keep going for a few minutes (an old run would otherwise push its image, installer or assets onto the new release), then delete the tag (`git push origin :refs/tags/vX.Y.Z`) and the draft, and run again. Deploy always runs again, which rebuilds the image; if it was queued behind the daily build and got cancelled, just run the workflow again. If a tag ruleset restricts tag creation, the Actions app must be allowed to bypass it. For an audit or license failure in the deploy gate, a patch release is the only fix (see above). Pre-release and `-dev.` tags never go through this workflow; weekly builds keep using `weekly-release.yml`.

## Helm chart publication

`helm-publish.yml` publishes the chart to GHCR when `charts/**` changes on `main`, but only if the chart's default image (`ghcr.io/doezer/questarr:v<appVersion>`) already exists. For a stable release the bump PR usually merges before `deploy.yml` has built that image: the job then skips the chart with a warning. If the image is absent, run **Deploy Web App** from the release commit with `environment` set to `test` (the default; `production` would move `latest`), the matching `tag` input (for example `v1.7.0`; the input is optional, so leaving it empty does not publish that tag) and `build_arm64` set to `true`, so the image covers both architectures without moving `latest`. After the image is published, re-run **Helm chart publish** from the Actions tab (`workflow_dispatch`), selecting a branch or tag that contains the skipped chart version and whose `appVersion` image exists (create a temporary branch at the commit that introduced the skipped chart version if none points to it; this is the release commit only when the chart bump is part of it, otherwise a later chart-only commit). The workflow reads the chart version from the selected ref, so a run from `main` can publish a newer chart instead. The `helm-publish` concurrency group keeps only one pending run, so dispatching a recovery run while another run is active can replace a pending run from `main`: after the recovery run, check the Actions tab for a cancelled **Helm chart publish** run on `main` and, if there is one, re-run it (or dispatch the workflow from `main`).

## Screenshots in stable releases

When a `vX.Y.Z` tag is pushed, `release.yml` runs `scripts/release-screenshots.mjs` between the previous stable tag (weekly `-dev.` tags are skipped) and the new one. It reads the body of every pull request merged in between and appends a **Screenshots** gallery to the draft release notes: one block per pull request that has inline Markdown or HTML images, reference-style images being ignored (links of the form `github.com/…/blob/<sha>/…` are rewritten to commit-pinned `raw.githubusercontent.com` URLs, which survive the removal of the PNGs from the branch; other links, such as GitHub attachments, are kept as they are), then a collapsed list of the pull requests without any.

The gallery is deliberately exhaustive. Delete what should not ship from the draft before publishing it. Pull requests are found from the commit subjects (`(#N)` suffix or merge commit) and, for rebase merges, through the API. If the script fails or cannot resolve a pull request, the release is still created without the gallery (a warning is logged).

## Weekly development pre-releases

`.github/workflows/weekly-release.yml` runs every Monday at 06:00 UTC (and on demand from the Actions tab). If `main` has new commits since the last tag it:

1. tags `main` as `v<next patch>-dev.<YYYYMMDD>` (for example `v1.6.0-dev.20261019`);
2. publishes a GitHub **pre-release** whose notes list the merged pull requests (security and dependency fixes first) any commit pushed straight to `main`, and a closing list of the contributors (PR authors and direct committers, bots excluded);
3. dispatches the Deploy workflow for the `dev` environment, which pushes `ghcr.io/doezer/questarr` and `doezer/questarr` images tagged with the release tag, `weekly` (moves only when a new pre-release is built; follow it to stay on the weekly build) and `dev` (moves with the daily dev build) (multi-arch), built from the tag. `latest` is only moved by production deployments.

These builds are not functionally tested. Stable releases keep using a `vX.Y.Z` tag, which creates a draft release from `docs/CHANGELOG.md` (`release.yml` ignores `-dev.` tags).

The optional Windows installer takes its file name and version from `package.json`, not from the pre-release tag.
A second run on the same day gets a `.2` suffix (`-dev.20261019.2`). A run that fails after pushing the tag resumes on the next run (the tag has no release yet).

The release is published as soon as the image build is dispatched, without waiting for it. If that build fails, run **Deploy Web App** manually with environment `dev` and the pre-release tag (leave `weekly` unchecked unless it is the newest pre-release).

### Registry retention

The daily dev build prunes GHCR (`deploy.yml`): versions tagged only `test-sha-*` and untagged versions older than 15 days are deleted. Weekly images are not affected, because they always carry their dated tag (`v1.6.0-dev.20261019`). The flip side is that those dated tags are never purged automatically and pile up at roughly one multi-arch image per week; delete old ones by hand from the package page when needed. Docker Hub is not pruned by any workflow.
