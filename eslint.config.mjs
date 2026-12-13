// The official Obsidian lint rules; manifest.json and package.json are linted too.
// scripts/check.sh runs it, and any error or warning fails the check.
import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export default defineConfig([
	globalIgnores(["node_modules", "main.js", "scripts", ".claude"]),
	...obsidianmd.configs.recommended,
	{ languageOptions: { parserOptions: { projectService: { allowDefaultProject: ["eslint.config.*"] } } } },
	{
		// Tests are not shipped; node:test registers each test(...) without an await,
		// and outside Obsidian the moment that the obsidian package depends on is imported directly.
		files: ["test/**/*.ts"],
		rules: {
			"@typescript-eslint/no-floating-promises": "off",
			"@typescript-eslint/no-restricted-imports": "off",
			"import/no-extraneous-dependencies": "off",
		},
	},
]);
