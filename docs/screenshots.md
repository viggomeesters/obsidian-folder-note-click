# Screenshots

The images in `docs/images/` are captures of the running plugin in a test vault with made-up notes, never of a personal vault. `hero.png` is the one designed image; its source is `hero.svg`.

| Image | Shows |
| --- | --- |
| `click-dark.png`, `click-light.png` | The file explorer after a click on the folder `tomaten`, default theme, 960 px wide |
| `path-dark.png`, `path-light.png` | The path above the note `oogst-2026` |
| `hero.png` | The designed image at the top of the README (1280×640) |

## Make them again

1. Build the plugin and install it in a test vault that has the folders `fixtures/folder-note-click/tuin/planten/tomaten`, each with a note of its own name, and the note `oogst-2026` in the last one. Turn on *Settings → Appearance → Show tab title bar* and use the default theme.
2. Start Obsidian with `--remote-debugging-port=<port>`, unfold the folders, click `tomaten` and capture the window through the DevTools protocol (`Page.captureScreenshot` with a clip of 960 px wide); open `oogst-2026` and capture the view header for the path image. Repeat in the light theme. Rows of the test vault outside the fixture were hidden for the capture with a temporary style, so the images show the fixture only.
3. Render the hero after a change to `hero.svg`:

```bash
google-chrome-stable --headless=new --hide-scrollbars --window-size=1280,640 --screenshot=docs/images/hero.png docs/images/hero.svg
```

Look at the images before committing them: no personal names, paths or notices in the crop.
