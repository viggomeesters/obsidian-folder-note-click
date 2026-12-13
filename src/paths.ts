// Path rules for folder notes, free of Obsidian so they can be tested on their own.
// A folder note sits inside its folder and has exactly the folder's name:
// "projects/alpha/alpha.md". Paths use "/" and the vault root is "".

/** Supported types, in order of preference when a folder has more than one. */
export const NOTE_EXTENSIONS: readonly string[] = ["md", "canvas", "base"];

/** One folder note that has to follow its folder's new name. */
export interface NoteRename {
	/** Where the note was before the folder was renamed. */
	before: string;
	/** Where the folder's rename carries it, still under the old name. */
	from: string;
	/** The path that carries the folder's new name. */
	to: string;
}

function isRoot(path: string): boolean {
	return path === "" || path === "/";
}

/** The parent folder of a path; "" for something in the vault root. */
export function parentOf(path: string): string {
	const slash = path.lastIndexOf("/");
	return slash < 0 ? "" : path.slice(0, slash);
}

/** The last segment of a path. */
export function nameOf(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1);
}

/** The paths a folder's note can have, in order of preference. The root has none. */
export function folderNoteCandidates(folderPath: string): string[] {
	if (isRoot(folderPath)) return [];
	const name = nameOf(folderPath);
	return NOTE_EXTENSIONS.map((ext) => `${folderPath}/${name}.${ext}`);
}

/** Whether a file path is, by its name alone, the note of the folder it is in. */
export function isFolderNotePath(filePath: string): boolean {
	return folderNoteCandidates(parentOf(filePath)).includes(filePath);
}

/** The first existing candidate for a folder, or null. */
export function findFolderNote(folderPath: string, exists: (path: string) => boolean): string | null {
	return folderNoteCandidates(folderPath).find(exists) ?? null;
}

/**
 * The folder notes to rename after a folder went from oldPath to newPath, one per supported type.
 * A move that keeps the folder's name needs none. Whether a note exists, and whether its target
 * is free, is for the caller to check.
 */
export function folderRenameMoves(oldPath: string, newPath: string): NoteRename[] {
	if (isRoot(oldPath) || isRoot(newPath)) return [];
	const oldName = nameOf(oldPath);
	const newName = nameOf(newPath);
	if (oldName === newName) return [];
	return NOTE_EXTENSIONS.map((ext) => ({
		before: `${oldPath}/${oldName}.${ext}`,
		from: `${newPath}/${oldName}.${ext}`,
		to: `${newPath}/${newName}.${ext}`,
	}));
}

/**
 * Where a file goes when it becomes the note of a new folder with its own name:
 * "a/topic.md" gives folder "a/topic" and note "a/topic/topic.md".
 * Null for a type that cannot be a folder note or a file that already is one.
 */
export function folderForNote(filePath: string): { folder: string; note: string } | null {
	const name = nameOf(filePath);
	const ext = NOTE_EXTENSIONS.find((e) => name.endsWith(`.${e}`) && name.length > e.length + 1);
	if (ext === undefined || isFolderNotePath(filePath)) return null;
	const base = name.slice(0, -(ext.length + 1));
	const parent = parentOf(filePath);
	const folder = parent === "" ? base : `${parent}/${base}`;
	return { folder, note: `${folder}/${name}` };
}

/** The folders above a file, outermost first: "a/b/c.md" gives ["a", "a/b"]. */
export function ancestorFolders(filePath: string): string[] {
	const folders: string[] = [];
	for (let at = filePath.indexOf("/"); at >= 0; at = filePath.indexOf("/", at + 1)) {
		folders.push(filePath.slice(0, at));
	}
	return folders;
}
