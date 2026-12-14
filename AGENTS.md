# Agent notes

- Obsidian plugin in TypeScript, bundled with esbuild into `main.js` (not tracked). One purpose: the note named after its folder (`folder/folder.md`, `.canvas` or `.base`) opens on a click on that folder.
- The one check: `./scripts/check.sh` (shared `check-obsidian.sh`: manifest, versions, build, `node --test`, official lint). The pre-push hook runs it too.
- No runtime dependencies and no UI framework: the Obsidian API, plain DOM and CSS only. `dependencies` in `package.json` stays empty.
- Built for vaults with many thousands of folder notes. Never generate CSS or touch the DOM per folder note for the whole vault, and never scan the vault: mark only the rows the file explorer has rendered, and react to vault events. See `docs/how-it-works.md`.
- The plugin changes files in two places only: the note of a renamed folder, and the command. Nothing is ever overwritten; an existing target gives a notice.
- Path rules live in `src/paths.ts` and the rename-follow logic in `src/follow.ts`, both free of Obsidian and tested in `test/` (the latter against a fake vault that can hold renames back). Change the rename logic there, with a test for the order of events, never in `main.ts`.
- No settings, no folder overview, no automatic creation, no templates, no exclusion lists, no deleting. A request for one of those is a new decision for the maintainer, not a small addition.
- The command id `folder-note-click:create-folder-note` is bound to a hotkey by users: do not rename it.
- UI text in English. No network access, no telemetry.
- Work goes Issue → branch → pull request → merge. GitHub Actions is not in use: run `./scripts/check.sh` locally (or `./scripts/ci-local.sh` on the pushed branch, which reports the `ci/local` status) and merge on green. Add no workflows.
- Releases and the community submission only on the maintainer's instruction: `RELEASING.md`.
