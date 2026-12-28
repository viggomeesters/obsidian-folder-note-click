# Releasing

A release is made only by the maintainer, or by an agent the maintainer asked to release.

GitHub Actions is not in use, so a release is built locally from a clean clone of `origin/main`:

1. Set the same version in `manifest.json` and `package.json`, add it to `versions.json` with its `minAppVersion`, and move the `[Unreleased]` notes in `CHANGELOG.md` under the new version and date.
2. Run `./scripts/check.sh` and merge the change through a pull request on a green local check (see [CONTRIBUTING.md](CONTRIBUTING.md)).
3. Release:

```bash
./scripts/release-local.sh 0.1.0 --dry-run   # everything except tagging and publishing
./scripts/release-local.sh 0.1.0
```

The script clones `origin/main` into `~/.cache/obsidian-folder-note-click/release/`, checks that `manifest.json` has that version and `CHANGELOG.md` a section for it, runs `scripts/check.sh`, writes `SHA256SUMS.txt`, tags (exactly the version, no `v`) and pushes the tag, creates the release with `main.js`, `manifest.json`, `styles.css` and the checksums, and reads it back with `scripts/check.sh --release`. Nothing from your working tree is published, and there is no build attestation. If publishing fails after the tag was pushed, the script removes the tag and any draft, so it can be run again. It never removes a release that is already public, or one whose state it cannot read; once a release exists it stays as it is and a fix gets a new version.

Verify downloaded assets with `shasum -a 256 -c SHA256SUMS.txt`.

## Community plugins

The plugin is in the community directory as [Folder Note Click](https://community.obsidian.md/plugins/folder-note-click), listed since 14 December 2026; the first submission is done. A later release needs no submission: Obsidian picks up a new release when the root `manifest.json` changes.
