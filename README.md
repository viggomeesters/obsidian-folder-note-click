<p align="center">
  <img src="docs/images/hero.png" alt="Folder Note Click, an Obsidian plugin: a click on the underlined folder garden in the file explorer opens the note Garden" width="820">
</p>

<p align="center">
  An <a href="https://obsidian.md">Obsidian</a> plugin for people who give every folder a note of its own.<br>
  <a href="#get-started"><b>Get started</b></a> · <a href="https://github.com/viggomeesters/obsidian-folder-note-click/releases/latest">Latest release</a> · <a href="LICENSE">MIT license</a>
</p>

## See it

Click a folder and its own note opens in the tab you are in. An underlined folder has such a note; the note is not listed a second time inside the folder.

![The file explorer with underlined folders; a click on the folder tomaten opened the note tomaten](docs/images/click-dark.png)

The same folders are underlined in the path above a note, and open their note there too.

![The path above the note oogst-2026, where the folders folder-note-click, tuin, planten and tomaten are underlined](docs/images/path-light.png)

It looks the same in a light theme.

![The same file explorer in the light theme](docs/images/click-light.png)

## For people

For anyone who gives a folder a page of its own: a note inside the folder with the same name as the folder, like `garden/garden.md`. That note says what the folder is about, and you want to reach it by clicking the folder, not by opening the folder and hunting for it.

- **One click to the page of a folder.** Click the name to read the note; click the arrow to fold the folder open or shut.
- **You see which folders have a page.** Their name is underlined, in the file explorer and in the path above a note. Folders without a note behave as always.
- **Rename a folder and its note follows.** `garden/garden.md` becomes `plants/plants.md`. Nothing is ever overwritten.

It does this one thing. There are no settings to go through.

## Get started

The plugin is in Obsidian's [community directory](https://community.obsidian.md/plugins/folder-note-click), so you install it from inside Obsidian and updates arrive there too:

1. Open *Settings → Community plugins*, turn on community plugins if they are off, choose **Browse** and search for **Folder Note Click**.
2. Choose **Install**, then **Enable**. Turn off other folder-note plugins: two of them would both answer the same click.
3. Click a folder that has a note with its own name. To make one, open a note and run the command **Make a folder with this file as its folder note**.

To install it by hand instead, download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/viggomeesters/obsidian-folder-note-click/releases/latest), put them in `.obsidian/plugins/folder-note-click/` in your vault and turn on **Folder Note Click** under *Settings → Community plugins*.

The command has the id `folder-note-click:create-folder-note`; give it a hotkey under *Settings → Hotkeys* if you use it often.

## Under the hood

The plugin marks only the rows the file explorer has on screen and keeps no list of folder notes, so it costs the same in a vault with ten folder notes as in one with fifteen thousand. It has no runtime dependencies: the Obsidian API, plain DOM and two CSS rules.

- [How it works](docs/how-it-works.md): the naming rule, what happens with two notes in one folder, with a name that is taken, and with changes made outside Obsidian; measurements on a large vault.
- [Screenshots](docs/screenshots.md): how the images on this page were made.
- [Contributing](CONTRIBUTING.md) and [releasing](RELEASING.md).

## Status

Version 0.1.0 is the first release; it is in the [community directory](https://community.obsidian.md/plugins/folder-note-click). See the [changelog](CHANGELOG.md). Desktop only for now, Obsidian 1.15.1 or later: tested in that version on Linux, with the file rules also run on macOS (APFS); not tried on mobile.

**Privacy:** no network access, no telemetry, no settings file. The plugin renames a folder note when its folder is renamed, and moves the active file when you run its command; it changes nothing else.

Report a security problem privately: [SECURITY.md](SECURITY.md). Licensed under [MIT](LICENSE).
