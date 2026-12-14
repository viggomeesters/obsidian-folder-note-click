import assert from "node:assert/strict";
import { test } from "node:test";
import { Follower, MAX_LOOKS, MAX_REQUESTS } from "../src/follow.ts";
import type { FileRef, FollowHost } from "../src/follow.ts";
import { parentOf } from "../src/paths.ts";

interface Entry {
	path: string;
	folder: boolean;
}

/**
 * A vault in memory that behaves like Obsidian where it matters here: objects keep their identity
 * when renamed, a rename can be held back and run later, and a rename fails when the target's
 * folder is missing or the target exists.
 */
class FakeVault implements FollowHost {
	private index = new Map<string, Entry>();
	/** Paths that exist on disk but that the vault has not reported yet. */
	diskOnly = new Set<string>();
	/** Folders whose contents the vault is still reporting. */
	moving = new Set<Entry>();
	/** "now": rename at once. "queued": rename when flush() is called. "detached": the same, but the promise resolves at once. */
	mode: "now" | "queued" | "detached" = "now";
	private queue: (() => void)[] = [];
	notices: string[] = [];
	requests: [string, string][] = [];
	done: [string, string][] = [];

	constructor(...paths: string[]) {
		for (const path of paths) this.add(path);
	}

	/** Add a file, or a folder when the path ends in "/", with the folders above it. */
	add(path: string): Entry {
		const folder = path.endsWith("/");
		const clean = folder ? path.slice(0, -1) : path;
		const known = this.index.get(clean);
		if (known !== undefined) return known;
		if (parentOf(clean) !== "") this.add(`${parentOf(clean)}/`);
		const entry = { path: clean, folder };
		this.index.set(clean, entry);
		return entry;
	}

	get(path: string): Entry {
		const entry = this.index.get(path);
		assert.ok(entry, `nothing at ${path}`);
		return entry;
	}

	files(): string[] {
		return [...this.index.values()].filter((entry) => !entry.folder).map((entry) => entry.path).sort();
	}

	delete(path: string): void {
		for (const key of [...this.index.keys()]) if (key === path || key.startsWith(`${path}/`)) this.index.delete(key);
	}

	/** What Obsidian does to its index when a folder (or file) is renamed or moved. */
	move(from: string, to: string): Entry {
		const moved = this.get(from);
		for (const [key, entry] of [...this.index]) {
			if (key !== from && !key.startsWith(`${from}/`)) continue;
			this.index.delete(key);
			entry.path = to + key.slice(from.length);
			this.index.set(entry.path, entry);
		}
		return moved;
	}

	/** Rename a folder the way a user does in Obsidian, and report it. */
	renameFolder(follower: Follower, from: string, to: string): Entry {
		const folder = this.move(from, to);
		follower.folderRenamed(folder, from);
		return folder;
	}

	flush(): void {
		for (const run of this.queue.splice(0)) run();
	}

	isLive(ref: FileRef): boolean {
		return this.index.get(ref.path) === ref;
	}

	fileAt(path: string): FileRef | null {
		const entry = this.index.get(path);
		return entry !== undefined && !entry.folder ? entry : null;
	}

	inIndex(path: string): boolean {
		return this.index.has(path);
	}

	onDisk(path: string): Promise<boolean> {
		return Promise.resolve(this.index.has(path) || this.diskOnly.has(path));
	}

	hasArrived(folder: FileRef): boolean {
		return ![...this.moving].some((entry) => entry === folder);
	}

	rename(file: FileRef, to: string): Promise<void> {
		this.requests.push([file.path, to]);
		const run = (): void => {
			const from = file.path;
			if (this.index.get(from) !== file) throw new Error(`ENOENT: no such file, rename '${from}'`);
			if (!this.index.get(parentOf(to))?.folder) throw new Error(`ENOENT: no such directory for '${to}'`);
			if (this.index.has(to) || this.diskOnly.has(to)) throw new Error("Destination file already exists!");
			this.move(from, to);
			this.done.push([from, to]);
		};
		if (this.mode === "now") {
			return new Promise((resolve) => {
				run();
				resolve();
			});
		}
		if (this.mode === "detached") {
			this.queue.push(() => {
				try {
					run();
				} catch {
					// Obsidian reports nothing to the caller on this path.
				}
			});
			return Promise.resolve();
		}
		return new Promise((resolve, reject) => {
			this.queue.push(() => {
				try {
					run();
					resolve();
				} catch (error) {
					reject(error instanceof Error ? error : new Error(String(error)));
				}
			});
		});
	}

	notice(message: string): void {
		this.notices.push(message);
	}
}

/** Let everything that is waiting on a promise run. */
const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Wait for one look, running the renames it has Obsidian hold back as they come. */
async function drain(vault: FakeVault, look: Promise<void>): Promise<void> {
	let done = false;
	const finished = look.then(() => {
		done = true;
	});
	for (let i = 0; !done && i < 1000; i++) {
		await tick();
		vault.flush();
	}
	assert.equal(done, true, "the look did not finish");
	await finished;
}

/** Look until nothing is left to do. */
async function settle(vault: FakeVault, follower: Follower, max = 20): Promise<number> {
	let looks = 0;
	while (follower.busy && looks < max) {
		await drain(vault, follower.look());
		looks++;
	}
	return looks;
}

test("a renamed folder: its note gets the new name", async () => {
	const vault = new FakeVault("p/old/old.md", "p/old/other.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/old", "p/new");
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["p/new/new.md", "p/new/other.md"]);
	assert.deepEqual(vault.notices, []);
	assert.equal(follower.busy, false);
});

test("every supported type follows; other files with the old name do not", async () => {
	const vault = new FakeVault("old/old.md", "old/old.canvas", "old/old.base", "old/old.txt");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["new/new.base", "new/new.canvas", "new/new.md", "new/old.txt"]);
});

test("a move, and subfolders that move along, need nothing", async () => {
	const vault = new FakeVault("a/x/x.md", "a/x/sub/sub.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "a/x", "b/x");
	follower.folderRenamed(vault.get("b/x/sub"), "a/x/sub");
	assert.equal(follower.busy, false);
	assert.deepEqual(vault.requests, []);
});

test("nothing happens before the folder has arrived", async () => {
	const vault = new FakeVault("old/old.md");
	const follower = new Follower(vault);
	const folder = vault.renameFolder(follower, "old", "new");
	vault.moving.add(folder);
	await follower.look();
	await follower.look();
	assert.deepEqual(vault.requests, []);
	assert.equal(follower.busy, true);
	vault.moving.clear();
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["new/new.md"]);
});

test("a folder that never arrives is given up with a notice, and nothing is renamed", async () => {
	const vault = new FakeVault("old/old.md");
	const follower = new Follower(vault);
	vault.moving.add(vault.renameFolder(follower, "old", "new"));
	for (let i = 0; i < MAX_LOOKS; i++) await follower.look();
	assert.equal(follower.busy, false);
	assert.deepEqual(vault.requests, []);
	assert.equal(vault.notices.length, 1);
});

test("the new name is taken in the vault: nothing is renamed, a notice says so", async () => {
	const vault = new FakeVault("old/old.md", "old/new.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["new/new.md", "new/old.md"]);
	assert.deepEqual(vault.requests, []);
	assert.match(vault.notices[0] ?? "", /already exists/);
});

test("the new name is taken on disk only: nothing is requested", async () => {
	const vault = new FakeVault("old/old.md");
	vault.diskOnly.add("new/new.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["new/old.md"]);
	assert.deepEqual(vault.requests, []);
	assert.match(vault.notices[0] ?? "", /already exists/);
});

test("one type is taken, the other follows", async () => {
	const vault = new FakeVault("old/old.md", "old/old.canvas", "old/new.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["new/new.canvas", "new/new.md", "new/old.md"]);
});

test("a change of case only still renames the note", async () => {
	const vault = new FakeVault("a/topic/topic.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "a/topic", "a/Topic");
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["a/Topic/Topic.md"]);
});

test("renamed twice before the first look: the note gets the last name", async () => {
	const vault = new FakeVault("p/A/A.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/A", "p/B");
	vault.renameFolder(follower, "p/B", "p/C");
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["p/C/C.md"]);
	assert.deepEqual(vault.done, [["p/C/A.md", "p/C/C.md"]]);
});

test("renamed and renamed back: nothing to do", async () => {
	const vault = new FakeVault("p/A/A.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/A", "p/B");
	vault.renameFolder(follower, "p/B", "p/A");
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["p/A/A.md"]);
	assert.deepEqual(vault.requests, []);
});

test("a parent renamed while the folder waits: the note is found at the new place", async () => {
	const vault = new FakeVault("p/A/A.md");
	const follower = new Follower(vault);
	const folder = vault.renameFolder(follower, "p/A", "p/B");
	vault.moving.add(folder);
	await follower.look();
	vault.renameFolder(follower, "p", "q");
	vault.moving.clear();
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["q/B/B.md"]);
});

test("the folder is renamed again while the note's rename waits in Obsidian's queue", async () => {
	// The finding of the second review: the request carries "p/B/B.md", runs after B became C,
	// fails, and the note must still end as p/C/C.md.
	const vault = new FakeVault("p/A/A.md");
	vault.mode = "queued";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/A", "p/B");
	const look = follower.look();
	await tick();
	assert.deepEqual(vault.requests, [["p/B/A.md", "p/B/B.md"]]);
	vault.renameFolder(follower, "p/B", "p/C");
	await drain(vault, look);
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["p/C/C.md"]);
	assert.deepEqual(vault.notices, []);
	assert.equal(follower.busy, false);
});

test("the same, when a folder with the old name exists again: the strayed note is brought back", async () => {
	const vault = new FakeVault("p/A/A.md");
	vault.mode = "queued";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/A", "p/B");
	const look = follower.look();
	await tick();
	vault.renameFolder(follower, "p/B", "p/C");
	vault.add("p/B/");
	await drain(vault, look);
	assert.deepEqual(vault.files(), ["p/B/B.md"]);
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["p/C/C.md"]);
	assert.equal(follower.busy, false);
});

test("the folder moves while the first of two notes is being renamed", async () => {
	const vault = new FakeVault("p/A/A.md", "p/A/A.canvas");
	vault.mode = "queued";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/A", "p/B");
	const look = follower.look();
	await tick();
	vault.flush();
	vault.renameFolder(follower, "p/B", "q/B");
	await drain(vault, look);
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["q/B/B.canvas", "q/B/B.md"]);
});

test("a rename that Obsidian carries out later is requested once, not on every look", async () => {
	const vault = new FakeVault("old/old.md");
	vault.mode = "detached";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	for (let i = 0; i < 5; i++) await follower.look();
	assert.equal(vault.requests.length, 1);
	assert.equal(follower.busy, true);
	vault.flush();
	await follower.look();
	assert.deepEqual(vault.files(), ["new/new.md"]);
	assert.equal(follower.busy, false);
});

test("a rename that is never carried out is given up with a notice", async () => {
	const vault = new FakeVault("old/old.md");
	vault.mode = "detached";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	for (let i = 0; i <= MAX_LOOKS; i++) await follower.look();
	assert.equal(vault.requests.length, 1);
	assert.equal(follower.busy, false);
	assert.equal(vault.notices.length, 1);
});

test("a rename that keeps failing is requested a few times, then given up with the reason", async () => {
	const vault = new FakeVault("old/old.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	vault.rename = (file, to) => {
		vault.requests.push([file.path, to]);
		return Promise.reject(new Error("EPERM"));
	};
	await settle(vault, follower);
	assert.equal(vault.requests.length, MAX_REQUESTS);
	assert.deepEqual(vault.files(), ["new/old.md"]);
	assert.match(vault.notices[0] ?? "", /EPERM/);
});

test("a note that someone else renamed in the meantime is left alone", async () => {
	const vault = new FakeVault("old/old.md");
	const follower = new Follower(vault);
	const folder = vault.renameFolder(follower, "old", "new");
	vault.moving.add(folder);
	await follower.look();
	vault.moving.clear();
	vault.move("new/old.md", "new/mine.md");
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["new/mine.md"]);
	assert.deepEqual(vault.notices, []);
});

test("a note that someone else moved out of the folder is left alone", async () => {
	const vault = new FakeVault("old/old.md", "old/old.canvas", "elsewhere/x.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	// Moved away while the vault is asked about the first note: the second is no longer ours.
	vault.onDisk = () => {
		if (vault.inIndex("new/old.canvas")) vault.move("new/old.canvas", "elsewhere/old.canvas");
		return Promise.resolve(false);
	};
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["elsewhere/old.canvas", "elsewhere/x.md", "new/new.md"]);
	assert.deepEqual(vault.notices, []);
});

test("a deleted note or folder ends the work quietly", async () => {
	const vault = new FakeVault("old/old.md", "gone/gone.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	vault.renameFolder(follower, "gone", "away");
	vault.delete("new/old.md");
	vault.delete("away");
	await settle(vault, follower);
	assert.deepEqual(vault.files(), []);
	assert.deepEqual(vault.requests, []);
	assert.deepEqual(vault.notices, []);
	assert.equal(follower.busy, false);
});

test("after stop nothing is requested, and waiting() told which folders were left", async () => {
	const vault = new FakeVault("old/old.md", "b/b.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	assert.deepEqual(follower.waiting(), ["new"]);
	follower.stop();
	await follower.look();
	vault.renameFolder(follower, "b", "c");
	await follower.look();
	assert.deepEqual(vault.requests, []);
	assert.deepEqual(vault.files(), ["c/b.md", "new/old.md"]);
});

test("stopped while the disk is being asked: the rename is not requested", async () => {
	const vault = new FakeVault("old/old.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	vault.onDisk = () => {
		follower.stop();
		return Promise.resolve(false);
	};
	await follower.look();
	assert.deepEqual(vault.requests, []);
});

test("many folders renamed at once are all followed", async () => {
	const paths = Array.from({ length: 300 }, (_, i) => `bulk/f${i}/f${i}.md`);
	const vault = new FakeVault(...paths);
	const follower = new Follower(vault);
	for (let i = 0; i < 300; i++) vault.renameFolder(follower, `bulk/f${i}`, `bulk/g${i}`);
	await settle(vault, follower);
	assert.equal(vault.files().filter((path) => /\/g(\d+)\/g\1\.md$/.test(path)).length, 300);
	assert.equal(vault.files().length, 300);
});
