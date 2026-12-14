# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Click a folder in the file explorer to open its folder note (`folder/folder.md`, `.canvas` or `.base`) in the active tab; the arrow still folds the folder (#1).
- The folder note is hidden in the file explorer and its folder is underlined (#1).
- Folders in the path above a note are underlined and open their folder note on a click (#1).
- Renaming a folder renames its folder note; an existing file is never overwritten (#1).
- Command **Make a folder with this file as its folder note** (`folder-note-click:create-folder-note`) (#1).

### Fixed

- A folder renamed again or moved while Obsidian still had its note's rename waiting no longer leaves the note under the old name or outside its folder (#3).
- A plain click while several rows are selected, and a click on a control another plugin put in a folder's row, are left to Obsidian (#3).
- A click in the path of a pinned tab opens the folder note in another tab (#3).
- A canvas or base folder note whose core plugin is off gives a notice and is no longer handed to another program (#3).
- Turning the plugin off while a folder note still has to follow says so in a notice (#3).
- The arrow keys in the file explorer no longer stop on the row of a hidden folder note (#5).

### Changed

- Requires Obsidian 1.15.1, the version the plugin is tested in (#5).
