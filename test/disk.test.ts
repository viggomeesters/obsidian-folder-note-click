// The follower against a real disk, for what a fake cannot show: a file system that ignores case
// (macOS, Windows). Runs anywhere; each test says what it expects on either kind of disk.
// The folder comes from FNC_TEST_DIR when set, else the system's temporary folder.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { Follower } from "../src/follow.ts";
import type { FileRef, FollowHost } from "../src/follow.ts";

const base = process.env.FNC_TEST_DIR ?? tmpdir();
mkdirSync(base, { recursive: true });
const root = mkdtempSync(join(base, "fnc-disk-"));
after(() => rmSync(root, { recursive: true, force: true }));

writeFileSync(join(root, "CaseProbe"), "");
const ignoresCase = existsSync(join(root, "caseprobe"));
rmSync(join(root, "CaseProbe"));
console.log(`disk under test ${ignoresCase ? "ignores" : "respects"} case (${process.platform})`);

interface Entry {
	path: string;
}

/**
 * A vault on a real folder. Like Obsidian it keeps an index that respects case whatever the disk
 * does, and keeps the same object for a file across renames. `rename` is the bare file system
 * call, without Obsidian's own check of the target, so that in these tests only the follower stands
 * between a request and an overwrite. (For a change of case only the follower asks the index, not
 * the disk; a file there that the vault does not know yet is Obsidian's check to catch.)
 */
class DiskVault implements FollowHost {
	readonly dir: string;
	private index = new Map<string, Entry>();
	notices: string[] = [];
	requests: [string, string][] = [];

	constructor(name: string, files: Record<string, string>) {
		this.dir = join(root, name);
		for (const [path, text] of Object.entries(files)) {
			mkdirSync(dirname(join(this.dir, path)), { recursive: true });
			writeFileSync(join(this.dir, path), text);
		}
		this.scan("");
	}

	private scan(folder: string): void {
		for (const name of readdirSync(join(this.dir, folder))) {
			const path = folder === "" ? name : `${folder}/${name}`;
			this.index.set(path, { path });
			if (statSync(join(this.dir, path)).isDirectory()) this.scan(path);
		}
	}

	/** Every file with the name the disk really gives it, and its text. */
	disk(folder = ""): Record<string, string> {
		const found: Record<string, string> = {};
		for (const name of readdirSync(join(this.dir, folder)).sort()) {
			const path = folder === "" ? name : `${folder}/${name}`;
			if (statSync(join(this.dir, path)).isDirectory()) Object.assign(found, this.disk(path));
			else found[path] = readFileSync(join(this.dir, path), "utf8");
		}
		return found;
	}

	private move(from: string, to: string): Entry {
		const moved = this.index.get(from);
		assert.ok(moved, `nothing at ${from}`);
		renameSync(join(this.dir, from), join(this.dir, to));
		for (const [key, entry] of [...this.index]) {
			if (key !== from && !key.startsWith(`${from}/`)) continue;
			this.index.delete(key);
			entry.path = to + key.slice(from.length);
			this.index.set(entry.path, entry);
		}
		return moved;
	}

	/** Rename a folder on disk and in the index, and report it, as Obsidian does. */
	renameFolder(follower: Follower, from: string, to: string): void {
		follower.folderRenamed(this.move(from, to), from);
	}

	isLive(ref: FileRef): boolean {
		return this.index.get(ref.path) === ref;
	}

	fileAt(path: string): FileRef | null {
		const entry = this.index.get(path);
		return entry !== undefined && statSync(join(this.dir, entry.path)).isFile() ? entry : null;
	}

	inIndex(path: string): boolean {
		return this.index.has(path);
	}

	onDisk(path: string): Promise<boolean> {
		return Promise.resolve(existsSync(join(this.dir, path)));
	}

	hasArrived(): boolean {
		return true;
	}

	rename(file: FileRef, to: string): Promise<void> {
		this.requests.push([file.path, to]);
		this.move(file.path, to);
		return Promise.resolve();
	}

	notice(message: string): void {
		this.notices.push(message);
	}
}

async function settle(follower: Follower): Promise<void> {
	for (let i = 0; follower.busy && i < 20; i++) await follower.look();
	assert.equal(follower.busy, false);
}

test("a folder rename that changes case only: the note follows, under the new case on disk", async () => {
	const vault = new DiskVault("case-only", { "Tuin/Tuin.md": "note", "Tuin/zaaien.md": "other" });
	const follower = new Follower(vault);
	vault.renameFolder(follower, "Tuin", "tuin");
	await settle(follower);
	assert.deepEqual(vault.disk(), { "tuin/tuin.md": "note", "tuin/zaaien.md": "other" });
	assert.deepEqual(vault.notices, []);
});

test("the same in the other direction, with a canvas next to the note", async () => {
	const vault = new DiskVault("case-up", { "a/tuin/tuin.md": "note", "a/tuin/tuin.canvas": "{}" });
	const follower = new Follower(vault);
	vault.renameFolder(follower, "a/tuin", "a/TUIN");
	await settle(follower);
	assert.deepEqual(vault.disk(), { "a/TUIN/TUIN.canvas": "{}", "a/TUIN/TUIN.md": "note" });
});

test("a note tuin.md in a folder Tuin is not that folder's note: a rename leaves it alone", async () => {
	const vault = new DiskVault("other-case-note", { "Tuin/tuin.md": "lower" });
	const follower = new Follower(vault);
	vault.renameFolder(follower, "Tuin", "Moestuin");
	await settle(follower);
	assert.deepEqual(vault.disk(), { "Moestuin/tuin.md": "lower" });
	assert.deepEqual(vault.requests, []);
	assert.deepEqual(vault.notices, []);
});

test("a note tuin.md in a folder Tuin, folder renamed to tuin: the file is not touched", async () => {
	// By accident the note now is the folder's note; nothing had to be renamed for that.
	const vault = new DiskVault("becomes-note", { "Tuin/tuin.md": "lower" });
	const follower = new Follower(vault);
	vault.renameFolder(follower, "Tuin", "tuin");
	await settle(follower);
	assert.deepEqual(vault.disk(), { "tuin/tuin.md": "lower" });
	assert.deepEqual(vault.requests, []);
});

test("the new name differs from an existing file only in case: that file is never replaced", async () => {
	const vault = new DiskVault("case-clash", { "oud/oud.md": "the folder note", "oud/NIEUW.md": "an ordinary note" });
	const follower = new Follower(vault);
	vault.renameFolder(follower, "oud", "nieuw");
	await settle(follower);
	if (ignoresCase) {
		// nieuw.md and NIEUW.md are one file here, so the name is taken: nothing is renamed.
		assert.deepEqual(vault.disk(), { "nieuw/NIEUW.md": "an ordinary note", "nieuw/oud.md": "the folder note" });
		assert.deepEqual(vault.requests, []);
		assert.match(vault.notices[0] ?? "", /already exists/);
	} else {
		// Two different files here: the note takes the new name next to the other one.
		assert.deepEqual(vault.disk(), { "nieuw/NIEUW.md": "an ordinary note", "nieuw/nieuw.md": "the folder note" });
		assert.deepEqual(vault.notices, []);
	}
});

test("a case-only folder rename with a file that differs in case from the note's new name", async () => {
	// Only possible where case counts: Tuin.md and tuin.md side by side.
	if (ignoresCase) return;
	const vault = new DiskVault("case-both", { "Tuin/Tuin.md": "upper", "Tuin/tuin.md": "lower" });
	const follower = new Follower(vault);
	vault.renameFolder(follower, "Tuin", "tuin");
	await settle(follower);
	assert.deepEqual(vault.disk(), { "tuin/Tuin.md": "upper", "tuin/tuin.md": "lower" });
	assert.deepEqual(vault.requests, []);
	assert.match(vault.notices[0] ?? "", /already exists/);
});

test("an exact name that is taken on disk only is never replaced", async () => {
	const vault = new DiskVault("disk-only", { "oud/oud.md": "the folder note" });
	const follower = new Follower(vault);
	vault.renameFolder(follower, "oud", "nieuw");
	writeFileSync(join(vault.dir, "nieuw/nieuw.md"), "arrived by sync");
	await settle(follower);
	assert.deepEqual(vault.disk(), { "nieuw/nieuw.md": "arrived by sync", "nieuw/oud.md": "the folder note" });
	assert.deepEqual(vault.requests, []);
});
