// Bundle the plugin into main.js.
import { build } from "esbuild";

const production = !process.argv.includes("--dev");
await build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  format: "cjs",
  platform: "browser",
  target: "es2020",
  outfile: "main.js",
  external: ["obsidian", "electron", "@codemirror/*", "@lezer/*"],
  minify: production,
  sourcemap: production ? false : "inline",
  logLevel: "info",
});
