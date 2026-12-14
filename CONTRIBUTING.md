# Contributing

Open an issue first for anything larger than a small fix, so we can agree on the approach. This plugin does one thing on purpose; see the limits in [how it works](docs/how-it-works.md).

By taking part you agree to the [code of conduct](CODE_OF_CONDUCT.md).

## Check

One command runs everything a change must pass: the manifest and version rules, the build, the tests and the official Obsidian lint.

```bash
npm ci
./scripts/check.sh
```

Enable the pre-push hook once per clone so the check runs before every push:

```bash
git config core.hooksPath .githooks
```

GitHub Actions is not in use for this repository. A pull request merges on a green local run of `./scripts/check.sh`, stated in the pull request. The maintainer can also run `./scripts/ci-local.sh` after pushing a branch: it checks the pushed commit in a clean clone under `~/.cache/obsidian-folder-note-click/ci/` and reports the result on the commit as the status `ci/local`.

`test/disk.test.ts` runs the rename logic on a real disk and reports whether that disk ignores case. To cover macOS or Windows behaviour, run the tests there or point `FNC_TEST_DIR` at a folder on such a disk:

```bash
FNC_TEST_DIR=/path/on/a/case-ignoring/disk npm test
```

## Rules

- No runtime dependencies: the Obsidian API, plain DOM and CSS only.
- No work per folder note for the whole vault: mark only the rows the file explorer has rendered (see [how it works](docs/how-it-works.md)).
- Path rules live in `src/paths.ts`, free of Obsidian, with tests in `test/`.
- Never overwrite a file. UI text is English. No network access, no telemetry.

## Screenshots

The images in `docs/images/` are real captures from a test vault with made-up notes; see [docs/screenshots.md](docs/screenshots.md).
