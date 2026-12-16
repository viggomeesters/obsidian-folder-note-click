// Makes the notes of a renamed folder follow its new name. Free of Obsidian, so the order of
// events can be tested: the host is the vault, or a fake one in the tests.
//
// Obsidian does not rename at once when asked. The request waits behind its own link updates and
// may run seconds later, after the folder was renamed again or moved. So nothing here trusts a path
// that was worked out earlier: folders and notes are held as the vault's own objects, whose path
// always is the current one, and every look starts again from where things are now.

import { NOTE_EXTENSIONS, nameOf, parentOf } from "./paths.ts";

/** A file or folder object of the vault. The vault keeps the same object when it is renamed or moved. */
export interface FileRef {
	readonly path: string;
}

export interface FollowHost {
	/** Whether this very object is still in the vault, under the path it carries. */
	isLive(ref: FileRef): boolean;
	/** The file the vault knows at a path; null for a folder or nothing. */
	fileAt(path: string): FileRef | null;
	/** Whether the vault knows anything at a path. */
	inIndex(path: string): boolean;
	/** Whether anything is at a path on disk, which can be ahead of what the vault knows. */
	onDisk(path: string): Promise<boolean>;
	/** Whether everything in a folder is known to the vault under its current path. */
	hasArrived(folder: FileRef): boolean;
	/** Ask for a rename that also updates links. May run later than the promise says, or fail. */
	rename(file: FileRef, to: string): Promise<void>;
	notice(message: string): void;
}

/** How often a folder or a requested rename is looked at again before it is given up. */
export const MAX_LOOKS = 240;
/** How often a rename of a note may fail at one place before it is given up. */
export const MAX_REQUESTS = 3;
/**
 * How many looks a note is still watched after the last request for it was answered. A request can
 * be carried out later than its answer, and then with a path from before the folder moved again.
 */
export const GRACE_LOOKS = 12;

interface TrackedNote {
	file: FileRef;
	/** Where the note was when it was last looked at; failures and waits belong to that place. */
	seenAt: string;
	/** The note's path when the last rename was requested, until that request is refused. */
	askedAt: string | null;
	/** Where the last request that was carried out took the note from. */
	leftFrom: string | null;
	/** Every path a rename was requested to; a late request can still put the note there. */
	askedTo: Set<string>;
	/** The names the note may carry because of us: the folder's first name and every name we asked for. */
	names: Set<string>;
	/** Requests that have not been answered yet. */
	open: number;
	/** Looks since a request was last made or answered; null when none was ever made. */
	quiet: number | null;
	/** Requests that were refused while the note was at seenAt. */
	failures: number;
	/** Looks spent waiting for a request made while the note was at seenAt. */
	waits: number;
	error: string;
}

interface RenamedFolder {
	folder: FileRef;
	/** The name the folder had before its first rename: the name its notes still carry. */
	noteName: string;
	/** The notes to rename, found once the folder has arrived. */
	notes: TrackedNote[] | null;
	/** The folder was renamed or moved again and may not have arrived at its new place yet. */
	movedAgain: boolean;
	/** Looks spent waiting for the folder to arrive. */
	looks: number;
}

/** A folder as the vault holds it, for arrived(). */
export interface TreeNode {
	readonly path: string;
	readonly children?: readonly TreeNode[];
}

/**
 * Whether everything in a folder is known under the folder's current path. While Obsidian is still
 * reporting a renamed folder, some of its contents carry their old path. Stops at the first miss.
 */
export function arrived(folder: TreeNode, isKnown: (node: TreeNode) => boolean): boolean {
	const prefix = `${folder.path}/`;
	for (const child of folder.children ?? []) {
		if (!child.path.startsWith(prefix) || !isKnown(child)) return false;
		if (child.children !== undefined && !arrived(child, isKnown)) return false;
	}
	return true;
}

function extensionOf(path: string): string {
	const name = nameOf(path);
	const dot = name.lastIndexOf(".");
	return dot < 0 ? "" : name.slice(dot + 1);
}

function baseOf(path: string): string {
	const name = nameOf(path);
	const dot = name.lastIndexOf(".");
	return dot < 0 ? name : name.slice(0, dot);
}

export class Follower {
	private folders: RenamedFolder[] = [];
	private looking = false;
	private stopped = false;
	private readonly host: FollowHost;

	constructor(host: FollowHost) {
		this.host = host;
	}

	/** Whether there is anything left to look at; the host then calls look() again a little later. */
	get busy(): boolean {
		return !this.stopped && this.folders.length > 0;
	}

	/** The folders whose notes have not all got their folder's name yet. */
	waiting(): string[] {
		return this.folders
			.filter((entry) => entry.notes === null || entry.notes.some((note) => note.file.path !== this.target(entry, note)))
			.map((entry) => entry.folder.path);
	}

	/** The path that gives a note its folder's current name. */
	private target(entry: RenamedFolder, note: TrackedNote): string {
		return `${entry.folder.path}/${nameOf(entry.folder.path)}.${extensionOf(note.file.path)}`;
	}

	/** Stop for good: nothing is requested after this. A rename already requested may still run. */
	stop(): void {
		this.stopped = true;
		this.folders = [];
	}

	/** Report that a folder went from oldPath to the path it has now. A move alone needs nothing. */
	folderRenamed(folder: FileRef, oldPath: string): void {
		if (this.stopped) return;
		// A folder that is waiting already keeps the name its notes still carry.
		const waiting = this.folders.find((entry) => entry.folder === folder);
		if (waiting !== undefined) {
			waiting.movedAgain = true;
			waiting.looks = 0;
			return;
		}
		const noteName = nameOf(oldPath);
		if (noteName === nameOf(folder.path)) return;
		this.folders.push({ folder, noteName, notes: null, movedAgain: false, looks: 0 });
	}

	/** Look at every waiting folder once and request the renames that can be requested now. */
	async look(): Promise<void> {
		if (this.looking || this.stopped) return;
		this.looking = true;
		try {
			for (const entry of [...this.folders]) {
				if (this.stopped) return;
				if (await this.lookAt(entry)) this.folders = this.folders.filter((other) => other !== entry);
			}
		} finally {
			this.looking = false;
		}
	}

	/** True when the folder needs no further look. */
	private async lookAt(entry: RenamedFolder): Promise<boolean> {
		const { host } = this;
		const { folder } = entry;
		if (!host.isLive(folder)) return true;
		// Asked until the notes are found, and again after the folder moved once more: while Obsidian
		// is still reporting a folder, its notes carry their old path and cannot be judged.
		if (entry.notes === null || entry.movedAgain) {
			if (!host.hasArrived(folder)) {
				if (++entry.looks < MAX_LOOKS) return false;
				host.notice(`The folder note of "${folder.path}" was not renamed: the folder did not finish moving.`);
				return true;
			}
			entry.movedAgain = false;
			entry.notes ??= this.findNotes(entry);
		}
		const left: TrackedNote[] = [];
		for (const note of entry.notes) {
			if (this.stopped) return true;
			if (!(await this.lookAtNote(entry, note))) left.push(note);
		}
		entry.notes = left;
		return left.length === 0;
	}

	/** The files in the folder that carry the name it had, one per supported type. */
	private findNotes(entry: RenamedFolder): TrackedNote[] {
		const notes: TrackedNote[] = [];
		if (entry.noteName === nameOf(entry.folder.path)) return notes;
		for (const ext of NOTE_EXTENSIONS) {
			const file = this.host.fileAt(`${entry.folder.path}/${entry.noteName}.${ext}`);
			if (file === null) continue;
			notes.push({
				file,
				seenAt: file.path,
				askedAt: null,
				leftFrom: null,
				askedTo: new Set(),
				names: new Set([entry.noteName]),
				open: 0,
				quiet: null,
				failures: 0,
				waits: 0,
				error: "",
			});
		}
		return notes;
	}

	/** True when the note needs no further look. */
	private async lookAtNote(entry: RenamedFolder, note: TrackedNote): Promise<boolean> {
		const { host } = this;
		const { folder } = entry;
		const { file } = note;
		if (!host.isLive(file)) return true;
		const from = file.path;
		const to = this.target(entry, note);
		if (note.seenAt !== from) {
			// It moved, with its folder or by a request of ours: what was counted belongs to the old place.
			note.seenAt = from;
			note.failures = 0;
			note.waits = 0;
		}
		// While a request of ours may still be carried out, the note is watched even when it looks
		// done: that request may carry a path from before the folder moved again.
		if (note.quiet !== null) note.quiet++;
		const settled = note.quiet === null || note.quiet > (note.open === 0 ? GRACE_LOOKS : MAX_LOOKS);
		if (from === to) return settled;

		// Only a note that is where we left it is ours to rename: in its folder under the name the
		// folder had or one we gave it, or at a place a request of ours put it. Anything else was
		// renamed or moved by someone else and is left alone.
		const inFolder = parentOf(from) === folder.path;
		const ours = inFolder ? note.names.has(baseOf(from)) : note.askedTo.has(from);
		if (!ours) return settled;
		// Back where our last carried-out request took it from: someone renamed it back. Left alone.
		if (note.leftFrom === from) return settled;

		// A request is under way and nothing has happened yet: wait for it instead of asking twice.
		if (note.askedAt === from) {
			if (++note.waits < MAX_LOOKS) return false;
			host.notice(`Folder note "${from}" was not renamed: Obsidian did not carry out the rename.`);
			return true;
		}
		if (note.failures >= MAX_REQUESTS) {
			host.notice(`Folder note "${from}" could not be renamed${note.error === "" ? "" : `: ${note.error}`}.`);
			return true;
		}

		// Nothing is ever overwritten. The disk is asked as well, because it can be ahead of the vault;
		// a change of case only is the same file on a file system that ignores case.
		const sameFile = from.toLowerCase() === to.toLowerCase();
		if (host.inIndex(to) || (!sameFile && (await host.onDisk(to)))) {
			host.notice(`Folder note not renamed: "${to}" already exists. "${nameOf(from)}" keeps its name.`);
			return true;
		}
		// The check above took a moment: start again if anything moved or we were stopped meanwhile.
		if (this.stopped) return true;
		if (file.path !== from || !host.isLive(folder) || this.target(entry, note) !== to) return false;

		note.askedAt = from;
		note.askedTo.add(to);
		note.names.add(baseOf(to));
		note.open++;
		note.quiet = 0;
		// Not waited for: Obsidian answers only after its link update, which can take long, and other
		// folders must not wait for that. The next looks see what became of it.
		void host.rename(file, to).then(
			() => {
				note.open--;
				note.quiet = 0;
				// Carried out: nothing is waited for at the old place any more.
				if (file.path !== from) {
					note.leftFrom = from;
					if (note.askedAt === from) note.askedAt = null;
				}
			},
			(error: unknown) => {
				// Often because the folder moved on before the request ran: the next look starts afresh.
				note.open--;
				note.quiet = 0;
				note.error = error instanceof Error ? error.message : String(error);
				if (note.askedAt === from) note.askedAt = null;
				if (file.path === from) note.failures++;
			},
		);
		return false;
	}
}
