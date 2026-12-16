# How it works

## The rule

A folder note sits inside its folder and has exactly the folder's name, with the extension `md`, `canvas` or `base`:

```text
projects/garden/garden.md      folder note of projects/garden
projects/garden/harvest.md     an ordinary note
garden/garden/garden.md        folder note of the inner garden; garden/garden.md is that of the outer one
HOME.md                        the vault root has no folder note
```

The comparison is exact, upper and lower case included: `tuin.md` in a folder `Tuin` is an ordinary note. A folder rename that only changes case (`Tuin` to `tuin`) renames the note with it, also on a disk that ignores case (macOS, Windows); a name that differs from an existing file only in case counts as taken there. `test/disk.test.ts` runs these cases on a real disk; it takes the kind of disk it finds, so the case-ignoring half only runs on such a disk (see CONTRIBUTING). Nothing is stored: a file is a folder note because of its path, so renaming a note to its folder's name makes it one at once, and renaming it away makes it an ordinary note again.

## What you see and what a click does

| Where | Effect |
| --- | --- |
| Folder name in the file explorer | Underlined when the folder has a note. A click opens the note in the active tab and leaves the folder folded as it was. |
| Arrow in front of the folder | Folds the folder open or shut, as always. |
| Folder without a note | Not underlined; a click folds it, as always. |
| Folder note in the file explorer | Hidden. |
| Folder in the path above a note | Underlined when it has a note; a click opens the note in that tab. Without a note Obsidian's own action stays. |
| Ctrl, Cmd, Shift or Alt with a click, right-click, a name being edited, a click while several rows are selected | Left to Obsidian. |

**Two notes in one folder.** When `garden` holds both `garden.md` and `garden.canvas`, the click opens the first that exists in the fixed order `md`, `canvas`, `base`. All of them are hidden in the explorer.

## Renaming and moving

- **Rename a folder** in Obsidian and its note gets the new name: `garden/garden.md` becomes `plants/plants.md`. Every supported type in the folder that carries the old name follows. Links are updated by Obsidian according to your own setting for that.
- **Move a folder** and nothing needs to happen: the note moves along inside it and its name is still right. The same holds for the folders inside it.
- **The new name is taken.** If `plants/plants.md` already exists when `garden` becomes `plants`, nothing is overwritten: the old note stays in the folder as `garden.md`, now an ordinary visible note, and a notice says so.
- **Renamed outside Obsidian** (a file manager, a script, a sync tool): Obsidian reports that as a removal and an addition, not as a rename, so the note keeps its old name. Rename the note yourself and it is the folder note again.

Obsidian renames a folder on disk in one step and then reports every file in it, one by one; for a folder with thousands of files that takes seconds. The plugin waits until all of the folder has arrived and then asks Obsidian to rename the note. Obsidian carries that out after its own link updates for the folder, so the note follows a quarter of a second to several seconds later.

In that time the folder may be renamed again or moved, by you or because its parent is renamed. The plugin holds on to the folder and the note themselves, not to their paths, looks again every quarter second, and asks again from where things then are: the note ends up in its own folder with the folder's last name. It does not wait for Obsidian's answer, so one slow rename does not hold up another folder, and it keeps watching a note for a few seconds after the answer, because Obsidian can carry a rename out later than it answers. A note that someone else renamed or moved in the meantime is left alone. So is a note that you rename back to its old name after it followed. This order of events is covered by the tests in `test/follow.test.ts`.

Each note rename is one more pass of Obsidian's link updater, so renaming a folder with a note costs about two such passes where a folder without one costs one. If the plugin is turned off, or Obsidian is closed, before the note has followed, the note keeps its old name; turning the plugin off says so in a notice. A rename that Obsidian had already accepted cannot be withdrawn: it may still be carried out after that, also when another plugin renamed the note in the meantime. When a script renames many folders through Obsidian at once and one note's rename fails, Obsidian can skip the link update of the rename it was waiting behind.

Three rare cases give a notice that is not needed. If Obsidian's "Update links?" dialog stays open for more than a minute, the plugin reports that Obsidian did not carry out the rename, although the note is still renamed when the dialog closes; the same happens with the setting "Automatically update internal links" off. A folder rename that only changes how accented letters are composed, on a Mac, reports that the name is already taken. And after a give-up (the name is taken, the rename was refused three times, or a minute passed) the plugin lets the note go even while an older request is still open; if a folder with the note's old place is then made again, the note can end up outside its folder.

The plugin never deletes a note and never creates one on its own. Only one direction is followed: renaming a folder note does not rename its folder.

## The command

**Make a folder with this file as its folder note** (`folder-note-click:create-folder-note`) takes the active file `a/topic.md`, creates the folder `a/topic` and moves the file to `a/topic/topic.md`. If something named `a/topic` exists already, or the file is already a folder note, nothing changes and a notice says why. It works for `md`, `canvas` and `base` files.

## Built for a large vault

The plugin was written for a vault with close to 14,000 folder notes, so no work is done per folder note:

- The file explorer renders only the rows in view. One `MutationObserver` on the explorer marks rows as they are added, while scrolling or unfolding; a file row is judged by its path alone, a folder row by at most three path lookups (one per supported type). Marks therefore come back by themselves after scrolling and folding.
- `styles.css` has two rules, whatever the size of the vault. No CSS is generated.
- There is no index, no vault scan and no settings file. Vault events (create, delete, rename) only cause the rows on screen to be looked at again.
- Disabling the plugin removes the stylesheet and the marks; hidden notes are visible again. No file is touched by enabling or disabling.

Measured on 14 December 2026 in Obsidian 1.15.1 on Linux, in a generated vault of 16,901 files in 6,001 folders that each have a folder note, on an otherwise quiet machine:

| Measurement | Plugin on | Plugin off |
| --- | --- | --- |
| Open the file explorer (three runs on, two off) | 127–167 ms | 132–136 ms |
| Unfold a folder with 1,000 subfolders | 16–18 ms | 17 ms |
| Scroll through 6,000 rows, 814 frames (four runs each) | median 16.7 ms per frame, 95% under 17.9 ms | median 16.7 ms, 95% under 17.9 ms |
| The plugin's own time while scrolling | 0.10–0.11 ms per frame | – |
| Look at all rows on screen again after a vault event | 0.1 ms | – |
| Rows in the page at any moment | about 40–55 of 6,000 | the same |
| Rename a folder of 2,001 files (six runs each) | 4.10–4.57 s | 4.08–4.21 s |
| The note has the new name after that | 75–100 ms | – |
| Work for that rename | one walk of the folder, 14 looks of a quarter second | – |

With the plugin on, the explorer is as fast as without it, and the time for the large rename is Obsidian's own. The first version was measured on 13 December on a busy machine and showed the same picture with wider ranges (explorer 151–348 ms on, 172–261 ms off; rename 5.9–11.3 s on, 6.7–10.8 s off).

## Limits

- No settings, folder overview, automatic creation, templates or exclusion lists.
- A canvas or base folder note opens only when its core plugin is on; otherwise the click gives a notice and opens nothing.
- A hidden folder note is hidden from the mouse, not from the keyboard: the arrow keys walk the file explorer's own list, in which the note still has a row, and can stop on it. Obsidian asks before it deletes and names the file. This is left as it is on purpose: the only way around it is to press keys on the user's behalf, steered by which row Obsidian has in focus and which pane is taking keys, neither of which a plugin can read reliably. A first attempt could send those key presses into the editor.
- Desktop only, Obsidian 1.15.1 or later: that is the version the plugin is tested in and the oldest the manifest accepts. It has not been tried on a phone or tablet, so the manifest does not offer it there.
- The underline in the path above a note is refreshed when a file is opened, the layout changes or a file is created, removed or renamed; the click always works from the current path.
- The path above a note is only there when Obsidian shows the tab title bar.
- Folder trees of other plugins are left alone; only the core file explorer is handled. Popout windows are handled too.
