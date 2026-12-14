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
/** How often a rename of one note is requested before it is given up. */
export const MAX_REQUESTS = 3;

interface TrackedNote {
	file: FileRef;
	/** The note's path when the last rename was requested, while that request may still run. */
	askedAt: string | null;
	/** Every path a rename was requested to; a late request can still put the note there. */
	askedTo: Set<string>;
	requests: number;
	error: string;
}

interface RenamedFolder {
	folder: FileRef;
	/** The names the folder had before; its notes still carry one of them. */
	formerNames: Set<string>;
	/** The notes to rename, found once the folder has arrived. */
	notes: TrackedNote[] | null;
	looks: number;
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

	/** The folders whose notes have not all followed yet. */
	waiting(): string[] {
		return this.folders.map((entry) => entry.folder.path);
	}

	/** Stop for good: nothing is requested after this. A rename already requested may still run. */
	stop(): void {
		this.stopped = true;
		this.folders = [];
	}

	/** Report that a folder went from oldPath to the path it has now. A move alone needs nothing. */
	folderRenamed(folder: FileRef, oldPath: string): void {
		if (this.stopped) return;
		const former = nameOf(oldPath);
		let entry = this.folders.find((candidate) => candidate.folder === folder);
		if (entry === undefined) {
			if (former === nameOf(folder.path)) return;
			entry = { folder, formerNames: new Set(), notes: null, looks: 0 };
			this.folders.push(entry);
		}
		entry.formerNames.add(former);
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
		if (!host.hasArrived(folder)) {
			if (++entry.looks < MAX_LOOKS) return false;
			host.notice(`The folder note of "${folder.path}" was not renamed: the folder did not finish moving.`);
			return true;
		}
		entry.notes ??= this.findNotes(entry);
		const left: TrackedNote[] = [];
		for (const note of entry.notes) {
			if (this.stopped) return true;
			if (!(await this.lookAtNote(entry, note))) left.push(note);
		}
		entry.notes = left;
		return left.length === 0;
	}

	/** The files in the folder that carry one of its former names, one per supported type at most. */
	private findNotes(entry: RenamedFolder): TrackedNote[] {
		const notes: TrackedNote[] = [];
		const current = nameOf(entry.folder.path);
		for (const name of entry.formerNames) {
			if (name === current) continue;
			for (const ext of NOTE_EXTENSIONS) {
				const file = this.host.fileAt(`${entry.folder.path}/${name}.${ext}`);
				if (file !== null) notes.push({ file, askedAt: null, askedTo: new Set(), requests: 0, error: "" });
			}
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
		const to = `${folder.path}/${nameOf(folder.path)}.${extensionOf(from)}`;
		if (from === to) return true;

		// Only a note that is where we left it is ours to rename: in its folder under a former name,
		// or at a place an earlier request of ours put it. Anything else was renamed or moved by
		// someone else and is left alone.
		const inFolder = parentOf(from) === folder.path;
		const ours = inFolder ? entry.formerNames.has(baseOf(from)) : note.askedTo.has(from);
		if (!ours) return true;

		// A request is under way and nothing has happened yet: wait for it instead of asking twice.
		if (note.askedAt === from) {
			if (++entry.looks < MAX_LOOKS) return false;
			host.notice(`Folder note "${from}" was not renamed: Obsidian did not carry out the rename.`);
			return true;
		}
		if (note.requests >= MAX_REQUESTS) {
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
		if (file.path !== from || !host.isLive(folder) || `${folder.path}/${nameOf(folder.path)}.${extensionOf(from)}` !== to) return false;

		note.askedAt = from;
		note.askedTo.add(to);
		note.requests++;
		try {
			await host.rename(file, to);
		} catch (error) {
			// Often because the folder moved on before the request ran: the next look starts afresh.
			note.error = error instanceof Error ? error.message : String(error);
			if (file.path === from) note.askedAt = null;
		}
		return false;
	}
}
