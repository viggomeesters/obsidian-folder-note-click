# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-12-14

First release. Requires Obsidian 1.15.1 on desktop.

### Added

- Click a folder in the file explorer to open its folder note (`folder/folder.md`, `.canvas` or `.base`) in the active tab; the arrow still folds the folder (#1).
- The folder note is hidden in the file explorer and its folder is underlined; the arrow keys skip the hidden note (#1, #5).
- Folders in the path above a note are underlined and open their folder note on a click; a pinned tab keeps its file (#1, #3).
- Renaming a folder renames its folder note, also when the folder is renamed again or moved before the note has followed, and also for a change of case only. An existing file is never overwritten (#1, #3, #5).
- Command **Make a folder with this file as its folder note** (`folder-note-click:create-folder-note`) (#1).
- A canvas or base folder note whose core plugin is off gives a notice instead of being handed to another program (#3).
- Turning the plugin off while a folder note still has to follow says so in a notice (#3).
