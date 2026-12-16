import assert from "node:assert/strict";
import { test } from "node:test";
import { Follower, GRACE_LOOKS, MAX_LOOKS, MAX_REQUESTS, arrived } from "../src/follow.ts";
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
	/** A disk that ignores case, as on macOS and Windows. */
	ignoreCase = false;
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

	/** Run only the oldest held-back rename. */
	flushOne(): void {
		this.queue.shift()?.();
	}

	/**
	 * Rename a folder as Obsidian reports it at first: the folder has its new path, what is in it
	 * still has the old one. arrive() reports the rest.
	 */
	renameFolderOnly(follower: Follower, from: string, to: string): () => void {
		const folder = this.get(from);
		this.index.delete(from);
		folder.path = to;
		this.index.set(to, folder);
		this.moving.add(folder);
		follower.folderRenamed(folder, from);
		return () => {
			for (const [key, entry] of [...this.index]) {
				if (!key.startsWith(`${from}/`)) continue;
				this.index.delete(key);
				entry.path = to + key.slice(from.length);
				this.index.set(entry.path, entry);
			}
			this.moving.delete(folder);
		};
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
		return Promise.resolve(this.onDiskNow(path));
	}

	hasArrived(folder: FileRef): boolean {
		// Like the real vault: a folder that is gone has not arrived.
		return this.isLive(folder) && ![...this.moving].some((entry) => entry === folder);
	}

	/** The key under which the disk knows a path. */
	private diskKey(path: string): string {
		return this.ignoreCase ? path.toLowerCase() : path;
	}

	private onDiskNow(path: string): boolean {
		const key = this.diskKey(path);
		return [...this.index.keys(), ...this.diskOnly].some((known) => this.diskKey(known) === key);
	}

	rename(file: FileRef, to: string): Promise<void> {
		this.requests.push([file.path, to]);
		const run = (): void => {
			const from = file.path;
			if (this.index.get(from) !== file) throw new Error(`ENOENT: no such file, rename '${from}'`);
			// The disk decides, as in Obsidian: a folder is found whatever its case where case is
			// ignored, and a target that is the same file under another case is not in the way.
			const folders = [...this.index.values()].filter((entry) => entry.folder).map((entry) => this.diskKey(entry.path));
			if (!folders.includes(this.diskKey(parentOf(to)))) throw new Error(`ENOENT: no such directory for '${to}'`);
			if (this.onDiskNow(to) && this.diskKey(from) !== this.diskKey(to)) throw new Error("Destination file already exists!");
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
async function settle(vault: FakeVault, follower: Follower, max = 4 * GRACE_LOOKS): Promise<number> {
	let looks = 0;
	while (follower.busy && looks < max) {
		await drain(vault, follower.look());
		looks++;
	}
	assert.equal(follower.busy, false, `still busy after ${looks} looks`);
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
	// Still watched for a while, in case the request lands late; then done, with one request made.
	assert.equal(follower.busy, true);
	await settle(vault, follower);
	assert.equal(follower.busy, false);
	assert.equal(vault.requests.length, 1);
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

test("a change of case only, on a disk that ignores case, is not mistaken for a taken name", async () => {
	const vault = new FakeVault("a/topic/topic.md");
	vault.ignoreCase = true;
	const follower = new Follower(vault);
	vault.renameFolder(follower, "a/topic", "a/Topic");
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["a/Topic/Topic.md"]);
	assert.deepEqual(vault.notices, []);
});

test("a tracked note that someone else renames while our request waits is not asked for again", async () => {
	const vault = new FakeVault("old/old.md");
	vault.mode = "detached";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	await follower.look();
	assert.equal(vault.requests.length, 1);
	vault.move("new/old.md", "new/mine.md");
	for (let i = 0; i <= GRACE_LOOKS + 1; i++) await follower.look();
	assert.equal(vault.requests.length, 1);
	assert.equal(follower.busy, false);
	assert.deepEqual(vault.files(), ["new/mine.md"]);
	assert.deepEqual(vault.notices, []);
});

test("a request that Obsidian has accepted cannot be withdrawn: it still renames the note later", async () => {
	// A known limit, written down in docs/how-it-works.md: the follower lets go, Obsidian does not.
	const vault = new FakeVault("old/old.md");
	vault.mode = "detached";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	await follower.look();
	vault.move("new/old.md", "new/mine.md");
	await follower.look();
	vault.flush();
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["new/new.md"]);
	assert.equal(vault.requests.length, 1);
});

test("a tracked note or its folder deleted while our request waits ends the work quietly", async () => {
	const vault = new FakeVault("old/old.md", "gone/gone.md");
	vault.mode = "detached";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	vault.renameFolder(follower, "gone", "away");
	await follower.look();
	assert.equal(vault.requests.length, 2);
	vault.delete("new/old.md");
	vault.delete("away");
	await follower.look();
	vault.flush();
	assert.equal(follower.busy, false);
	assert.equal(vault.requests.length, 2);
	assert.deepEqual(vault.files(), []);
	assert.deepEqual(vault.notices, []);
});

test("the folder moves while the disk is being asked: nothing is requested for the old place", async () => {
	const vault = new FakeVault("p/A/A.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/A", "p/B");
	const ask = vault.onDisk.bind(vault);
	let moved = false;
	vault.onDisk = (path) => {
		if (!moved) {
			moved = true;
			vault.renameFolder(follower, "p/B", "p/C");
		}
		return ask(path);
	};
	await settle(vault, follower);
	assert.deepEqual(vault.requests, [["p/C/A.md", "p/C/C.md"]]);
	assert.deepEqual(vault.files(), ["p/C/C.md"]);
});

test("an ordinary note that has a name the folder passed through is not renamed", async () => {
	// A -> B -> C before the first look: B.md was never the folder's note.
	const vault = new FakeVault("p/A/B.md", "p/A/A.canvas");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/A", "p/B");
	vault.renameFolder(follower, "p/B", "p/C");
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["p/C/B.md", "p/C/C.canvas"]);
	assert.deepEqual(vault.notices, []);
});

test("a folder that keeps moving while requests wait is not given up for it", async () => {
	const vault = new FakeVault("p/A/A.md");
	vault.mode = "queued";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/A", "p/B");
	for (const [from, to] of [["p/B", "q/B"], ["q/B", "r/B"], ["r/B", "s/B"], ["s/B", "t/B"]] as const) {
		vault.add(`${parentOf(to)}/`);
		const look = follower.look();
		await tick();
		vault.renameFolder(follower, from, to);
		await drain(vault, look);
	}
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["t/B/B.md"]);
	assert.deepEqual(vault.notices, []);
});

test("several notes waiting together each get the full time", async () => {
	const vault = new FakeVault("old/old.md", "old/old.canvas", "old/old.base");
	vault.mode = "detached";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	for (let i = 0; i < MAX_LOOKS - 1; i++) await follower.look();
	assert.deepEqual(vault.notices, []);
	vault.flush();
	await follower.look();
	assert.deepEqual(vault.files(), ["new/new.base", "new/new.canvas", "new/new.md"]);
});

test("once the notes are found, the folder is not walked again", async () => {
	const vault = new FakeVault("old/old.md");
	vault.mode = "detached";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	let walks = 0;
	const real = vault.hasArrived.bind(vault);
	vault.hasArrived = (folder) => {
		walks++;
		return real(folder);
	};
	for (let i = 0; i < 10; i++) await follower.look();
	assert.equal(walks, 1);
});

test("arrived: every child carries the folder's path and is known under it", () => {
	const file = (path: string) => ({ path });
	const tree = { path: "new", children: [file("new/a.md"), { path: "new/sub", children: [file("new/sub/b.md")] }] };
	assert.equal(arrived(tree, () => true), true);
	assert.equal(arrived({ path: "new", children: [] }, () => true), true);
	// Obsidian has renamed the folder but not yet reported what is in it.
	assert.equal(arrived({ path: "new", children: [file("old/a.md")] }, () => true), false);
	assert.equal(arrived({ path: "new", children: [{ path: "new/sub", children: [file("old/sub/b.md")] }] }, () => true), false);
	// The path is right but the vault does not know the object under it yet.
	assert.equal(arrived(tree, (node) => node.path !== "new/sub/b.md"), false);
	// A name that only starts the same is not inside the folder.
	assert.equal(arrived({ path: "new", children: [file("newer/a.md")] }, () => true), false);
});

test("arrived stops at the first miss", () => {
	const children = Array.from({ length: 1000 }, (_, i) => ({ path: i === 0 ? "old/x.md" : `new/${i}.md` }));
	let asked = 0;
	arrived({ path: "new", children }, () => {
		asked++;
		return true;
	});
	assert.equal(asked, 0);
});

// --- Orders of events found by the reviews of 14 December 2026 ---

test("renamed again right after the note followed, before the next look: the note follows again", async () => {
	const vault = new FakeVault("p/A/A.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/A", "p/B");
	await follower.look();
	assert.deepEqual(vault.files(), ["p/B/B.md"]);
	assert.equal(follower.busy, true);
	vault.renameFolder(follower, "p/B", "p/C");
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["p/C/C.md"]);
	assert.deepEqual(vault.notices, []);
});

test("a note that got a name from us and was then renamed by someone else is left alone", async () => {
	const vault = new FakeVault("p/A/A.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/A", "p/B");
	await follower.look();
	vault.move("p/B/B.md", "p/B/mine.md");
	vault.renameFolder(follower, "p/B", "p/C");
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["p/C/mine.md"]);
	assert.equal(vault.requests.length, 1);
});

test("renamed back while a request waits, and the other name exists again: the strayed note comes home", async () => {
	const vault = new FakeVault("p/A/A.md");
	vault.mode = "detached";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/A", "p/B");
	await follower.look();
	vault.renameFolder(follower, "p/B", "p/A");
	vault.add("p/B/");
	await follower.look();
	assert.equal(follower.busy, true);
	vault.flush();
	assert.deepEqual(vault.files(), ["p/B/B.md"]);
	vault.mode = "now";
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["p/A/A.md"]);
	assert.equal(follower.busy, false);
});

test("a request refused while the folder was elsewhere is not waited for when the folder comes back", async () => {
	const vault = new FakeVault("p/A/A.md");
	vault.mode = "queued";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/A", "p/B");
	await follower.look();
	vault.renameFolder(follower, "p/B", "p/C");
	vault.flush();
	await tick();
	vault.renameFolder(follower, "p/C", "p/B");
	vault.mode = "now";
	const looks = await settle(vault, follower);
	assert.deepEqual(vault.files(), ["p/B/B.md"]);
	assert.deepEqual(vault.notices, []);
	assert.ok(looks < 3 * GRACE_LOOKS, `took ${looks} looks`);
});

test("a rename that is never answered does not hold up other folders, and is not watched forever", async () => {
	const vault = new FakeVault("a/a.md", "b/b.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "a", "a2");
	vault.renameFolder(follower, "b", "b2");
	const real = vault.rename.bind(vault);
	vault.rename = (file, to) => {
		if (file.path.startsWith("b2/")) return real(file, to);
		vault.requests.push([file.path, to]);
		return new Promise(() => undefined);
	};
	await follower.look();
	assert.deepEqual(vault.files(), ["a2/a.md", "b2/b2.md"]);
	for (let i = 0; i <= MAX_LOOKS; i++) await follower.look();
	assert.equal(follower.busy, false);
	assert.equal(vault.requests.filter(([from]) => from === "a2/a.md").length, 1);
	assert.equal(vault.notices.length, 1);
});

test("the note itself is renamed by someone else while the disk is asked: nothing is requested", async () => {
	const vault = new FakeVault("old/old.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	vault.onDisk = () => {
		if (vault.inIndex("new/old.md")) vault.move("new/old.md", "new/mine.md");
		return Promise.resolve(false);
	};
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["new/mine.md"]);
	assert.deepEqual(vault.requests, []);
});

test("where case counts, Tuin.md next to tuin.md: a case-only folder rename replaces neither", async () => {
	// The disk is not asked for a case-only change, so here only the vault's own index stands guard.
	const vault = new FakeVault("Tuin/Tuin.md", "Tuin/tuin.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "Tuin", "tuin");
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["tuin/Tuin.md", "tuin/tuin.md"]);
	assert.deepEqual(vault.requests, []);
	assert.match(vault.notices[0] ?? "", /already exists/);
});

test("two looks at the same time request once", async () => {
	const vault = new FakeVault("old/old.md");
	// Held back, so that the first request has not changed anything when the second look goes on.
	vault.mode = "queued";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	const releases: (() => void)[] = [];
	vault.onDisk = () => new Promise((resolve) => releases.push(() => resolve(false)));
	const first = follower.look();
	const second = follower.look();
	await tick();
	for (const release of releases) release();
	await Promise.all([first, second]);
	assert.equal(vault.requests.length, 1);
});

test("stopped between two folders of one look: the second is not looked at", async () => {
	// The second folder never arrives and is at its last look: looking at it would give it up with a
	// notice. The first folder arrives in this look and stops the follower while the disk is asked.
	const vault = new FakeVault("a/a.md", "b/b.md");
	const follower = new Follower(vault);
	vault.moving.add(vault.renameFolder(follower, "a", "a2"));
	vault.moving.add(vault.renameFolder(follower, "b", "b2"));
	for (let i = 0; i < MAX_LOOKS - 1; i++) await follower.look();
	vault.moving.delete(vault.get("a2"));
	vault.onDisk = () => {
		follower.stop();
		return Promise.resolve(false);
	};
	await follower.look();
	assert.deepEqual(vault.requests, []);
	assert.deepEqual(vault.notices, []);
});

test("refusals at one place do not count at the next place", async () => {
	const vault = new FakeVault("p/A/A.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/A", "p/B");
	const real = vault.rename.bind(vault);
	let fail = true;
	vault.rename = (file, to) => {
		if (!fail) return real(file, to);
		vault.requests.push([file.path, to]);
		return Promise.reject(new Error("EBUSY"));
	};
	for (let i = 0; i < MAX_REQUESTS - 1; i++) await drain(vault, follower.look());
	vault.add("q/");
	vault.renameFolder(follower, "p/B", "q/B");
	for (let i = 0; i < MAX_REQUESTS - 1; i++) await drain(vault, follower.look());
	fail = false;
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["q/B/B.md"]);
	assert.deepEqual(vault.notices, []);
});

test("a finished note is not looked at again while its sibling waits", async () => {
	const vault = new FakeVault("old/old.md", "old/old.canvas", "old/new.md");
	vault.mode = "detached";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	for (let i = 0; i < 10; i++) await follower.look();
	// The md is in the way of new.md: one notice, not one per look.
	assert.equal(vault.notices.length, 1);
	assert.equal(vault.requests.length, 1);
});

test("a deleted folder is let go at once, not after the full wait", async () => {
	const vault = new FakeVault("old/old.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	vault.delete("new");
	await follower.look();
	assert.equal(follower.busy, false);
	assert.deepEqual(vault.notices, []);
});

test("on a disk that ignores case: a late request into the folder's former case is put right", async () => {
	// X -> tuin, request made for p/tuin/tuin.md, folder then becomes Tuin. Such a disk carries the
	// stale request out; the index then has the note under a folder path that no longer exists.
	const vault = new FakeVault("p/X/X.md");
	vault.ignoreCase = true;
	vault.mode = "queued";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/X", "p/tuin");
	await follower.look();
	assert.deepEqual(vault.requests, [["p/tuin/X.md", "p/tuin/tuin.md"]]);
	vault.renameFolder(follower, "p/tuin", "p/Tuin");
	vault.flush();
	assert.deepEqual(vault.files(), ["p/tuin/tuin.md"]);
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["p/Tuin/Tuin.md"]);
	assert.deepEqual(vault.notices, []);
});

test("waiting() names only folders whose notes do not have their name yet", async () => {
	const vault = new FakeVault("a/a.md", "b/b.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "a", "a2");
	await follower.look();
	vault.renameFolder(follower, "b", "b2");
	assert.equal(follower.busy, true);
	assert.deepEqual(follower.waiting(), ["b2"]);
});

// --- Guards the review of the final state found unproven ---

test("the folder is renamed again while the disk is asked, and is only half reported: the note still follows", async () => {
	const vault = new FakeVault("p/A/A.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/A", "p/B");
	const ask = vault.onDisk.bind(vault);
	let arrive = (): void => undefined;
	let moved = false;
	vault.onDisk = (path) => {
		if (!moved) {
			moved = true;
			// B -> C: the folder has its new path, the note is still known as p/B/A.md.
			arrive = vault.renameFolderOnly(follower, "p/B", "p/C");
		}
		return ask(path);
	};
	await follower.look();
	await follower.look();
	await follower.look();
	assert.deepEqual(vault.requests, []);
	assert.equal(follower.busy, true);
	arrive();
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["p/C/C.md"]);
	assert.deepEqual(vault.requests, [["p/C/A.md", "p/C/C.md"]]);
	assert.deepEqual(vault.notices, []);
});

test("the folder is deleted while the disk is asked: nothing is requested for its note", async () => {
	const vault = new FakeVault("old/old.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	vault.onDisk = () => {
		vault.delete("new");
		return Promise.resolve(false);
	};
	await settle(vault, follower);
	assert.deepEqual(vault.requests, []);
});

test("a note someone else renamed stays watched while our request is open, and a stray is brought home", async () => {
	const vault = new FakeVault("p/A/A.md");
	vault.mode = "queued";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/A", "p/B");
	await follower.look();
	vault.move("p/B/A.md", "p/B/mine.md");
	vault.renameFolder(follower, "p/B", "p/C");
	vault.add("p/B/");
	for (let i = 0; i < 3; i++) await follower.look();
	assert.equal(follower.busy, true);
	// The late request lands in the folder that has the old name again.
	vault.flush();
	assert.deepEqual(vault.files(), ["p/B/B.md"]);
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["p/C/C.md"]);
});

test("a note is watched for the full time while a request is unanswered, also when it looks done", async () => {
	const vault = new FakeVault("old/old.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	// Carried out, but never answered.
	vault.rename = (file, to) => {
		vault.requests.push([file.path, to]);
		vault.move(file.path, to);
		return new Promise(() => undefined);
	};
	for (let i = 0; i < 3 * GRACE_LOOKS; i++) await follower.look();
	assert.deepEqual(vault.files(), ["new/new.md"]);
	assert.equal(follower.busy, true);
	for (let i = 0; i <= MAX_LOOKS; i++) await follower.look();
	assert.equal(follower.busy, false);
	assert.deepEqual(vault.notices, []);
});

test("the watch after a request counts from its answer, not from the request", async () => {
	const vault = new FakeVault("old/old.md");
	vault.mode = "queued";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	for (let i = 0; i < 2 * GRACE_LOOKS; i++) await follower.look();
	vault.flush();
	await tick();
	for (let i = 0; i < GRACE_LOOKS; i++) await follower.look();
	assert.deepEqual(vault.files(), ["new/new.md"]);
	assert.equal(follower.busy, true);
	for (let i = 0; i < 2; i++) await follower.look();
	assert.equal(follower.busy, false);
});

test("waiting starts again at a new place, and is still given up there", async () => {
	const vault = new FakeVault("p/A/A.md");
	vault.mode = "detached";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/A", "p/B");
	for (let i = 0; i < MAX_LOOKS - 5; i++) await follower.look();
	vault.add("q/");
	vault.renameFolder(follower, "p/B", "q/B");
	// Ten more looks would pass the limit if the waiting at the old place still counted.
	for (let i = 0; i < 10; i++) await follower.look();
	assert.deepEqual(vault.notices, []);
	assert.equal(follower.busy, true);
	// And the new place has its own limit.
	for (let i = 0; i < MAX_LOOKS; i++) await follower.look();
	assert.equal(vault.notices.length, 1);
	assert.equal(follower.busy, false);
	assert.equal(vault.requests.length, 2);
});

test("a late refusal of an old request does not make us ask again at the new place", async () => {
	const vault = new FakeVault("p/A/A.md");
	vault.mode = "queued";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/A", "p/B");
	await follower.look();
	vault.renameFolder(follower, "p/B", "p/C");
	await follower.look();
	assert.equal(vault.requests.length, 2);
	// The first request is refused now: its folder is gone. The second is still waiting.
	vault.flushOne();
	await tick();
	await follower.look();
	await follower.look();
	assert.equal(vault.requests.length, 2);
	vault.flush();
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["p/C/C.md"]);
	assert.equal(vault.requests.length, 2);
});

// --- Mutants that survived the review of the final state (#7) ---

test("a folder that moves again while it is still arriving gets a fresh wait", async () => {
	const vault = new FakeVault("p/A/A.md");
	const follower = new Follower(vault);
	const folder = vault.renameFolder(follower, "p/A", "p/B");
	vault.moving.add(folder);
	for (let i = 0; i < MAX_LOOKS - 5; i++) await follower.look();
	vault.add("q/");
	vault.renameFolder(follower, "p/B", "q/B");
	// Ten more looks would pass the limit if the wait before the move still counted.
	for (let i = 0; i < 10; i++) await follower.look();
	assert.deepEqual(vault.notices, []);
	assert.equal(follower.busy, true);
	vault.moving.clear();
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["q/B/B.md"]);
});

test("after the folder moved again, it is walked once, not on every look", async () => {
	const vault = new FakeVault("old/old.md");
	vault.mode = "detached";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	await follower.look();
	vault.add("elsewhere/");
	vault.renameFolder(follower, "new", "elsewhere/new");
	let walks = 0;
	const real = vault.hasArrived.bind(vault);
	vault.hasArrived = (folder) => {
		walks++;
		return real(folder);
	};
	for (let i = 0; i < 10; i++) await follower.look();
	assert.equal(walks, 1);
});

test("a late refusal of an old request does not count as a refusal at the new place", async () => {
	const vault = new FakeVault("p/A/A.md");
	vault.mode = "queued";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/A", "p/B");
	await follower.look();
	vault.renameFolder(follower, "p/B", "p/C");
	// From here on every new request is refused.
	vault.rename = (file, to) => {
		vault.requests.push([file.path, to]);
		return Promise.reject(new Error("EBUSY"));
	};
	await drain(vault, follower.look());
	// The old request for p/B is refused now, while the note is at p/C.
	vault.flushOne();
	await tick();
	await settle(vault, follower);
	assert.equal(vault.requests.filter(([from]) => from === "p/C/A.md").length, MAX_REQUESTS);
	assert.match(vault.notices[0] ?? "", /EBUSY/);
});

test("a second request restarts the watch", async () => {
	const vault = new FakeVault("p/A/A.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/A", "p/B");
	for (let i = 0; i < GRACE_LOOKS; i++) await follower.look();
	assert.deepEqual(vault.files(), ["p/B/B.md"]);
	vault.renameFolder(follower, "p/B", "p/C");
	// Carried out, but never answered.
	vault.rename = (file, to) => {
		vault.requests.push([file.path, to]);
		vault.move(file.path, to);
		return new Promise(() => undefined);
	};
	await follower.look();
	assert.deepEqual(vault.files(), ["p/C/C.md"]);
	for (let i = 0; i < MAX_LOOKS - 1; i++) await follower.look();
	assert.equal(follower.busy, true);
	for (let i = 0; i < 2; i++) await follower.look();
	assert.equal(follower.busy, false);
});

test("a stray in another folder with the target's name: a target on disk only is not overwritten", async () => {
	const vault = new FakeVault("p/A/A.md");
	vault.mode = "queued";
	const follower = new Follower(vault);
	vault.renameFolder(follower, "p/A", "p/C");
	await follower.look();
	vault.add("q/");
	vault.renameFolder(follower, "p/C", "q/C");
	vault.add("p/C/");
	// The late request lands in the folder that has the old place again: p/C/C.md, next to q/C/C.md.
	vault.flush();
	assert.deepEqual(vault.files(), ["p/C/C.md"]);
	vault.diskOnly.add("q/C/C.md");
	await settle(vault, follower);
	assert.deepEqual(vault.files(), ["p/C/C.md"]);
	assert.equal(vault.requests.length, 1);
	assert.match(vault.notices[0] ?? "", /already exists/);
});

test("a note renamed back by hand after it followed is left alone, without a notice", async () => {
	const vault = new FakeVault("old/old.md");
	const follower = new Follower(vault);
	vault.renameFolder(follower, "old", "new");
	await follower.look();
	assert.deepEqual(vault.files(), ["new/new.md"]);
	vault.move("new/new.md", "new/old.md");
	for (let i = 0; i <= MAX_LOOKS; i++) await follower.look();
	assert.equal(follower.busy, false);
	assert.deepEqual(vault.files(), ["new/old.md"]);
	assert.equal(vault.requests.length, 1);
	assert.deepEqual(vault.notices, []);
});
