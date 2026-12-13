import { FileView, Notice, Plugin, TFile, TFolder, Vault, debounce } from "obsidian";
import { ancestorFolders, folderForNote, folderNoteCandidates, isFolderNotePath, nameOf, noteRenames, rebase } from "./paths.ts";
import type { NoteRename } from "./paths.ts";

// styles.css gives these classes their meaning; Obsidian removes that sheet when the plugin is disabled.
const HIDDEN = "folder-note-click-hidden";
const LINKED = "folder-note-click-linked";

const EXPLORER = '.workspace-leaf-content[data-type="file-explorer"]';
const TITLES = ".nav-file-title, .nav-folder-title";
const CRUMB = ".view-header-breadcrumb";
/** How long the vault must report no rename before the notes of renamed folders are looked at. */
const SETTLE_MS = 250;
/** How often a folder that Obsidian is still moving is looked at again before its note is left alone. */
const MAX_TRIES = 240;

/** A renamed folder whose notes may still carry the name it had before. */
interface RenamedFolder {
	path: string;
	formerName: string;
	tries: number;
}

/** By node type: the same in every window, also for the SVG of the folding arrow. */
function isElement(node: Node | EventTarget | null): node is Element {
	return node !== null && "nodeType" in node && node.nodeType === 1;
}

export default class FolderNoteClick extends Plugin {
	/** One observer per open file explorer, so marks follow what the explorer renders. */
	private observers = new Map<HTMLElement, MutationObserver>();
	private refresh = debounce(() => this.markAll(), 50, true);
	/** Folder notes that still have to follow a renamed folder, handled once the vault is quiet again. */
	private pending: RenamedFolder[] = [];
	private settling = false;
	private unloaded = false;
	/** The documents of the main window and of every popout window that was handled. */
	private documents = new Set<Document>();
	private settle = debounce(() => void this.renamePending(), SETTLE_MS, true);

	onload(): void {
		this.addCommand({
			id: "create-folder-note",
			name: "Make a folder with this file as its folder note",
			callback: () => void this.makeFolderNote(),
		});

		// Wait for the layout: while a vault loads, "create" fires once for every file in it.
		this.app.workspace.onLayoutReady(() => {
			if (this.unloaded) return;
			this.watchClicks(activeDocument);
			this.app.workspace.iterateAllLeaves((leaf) => this.watchClicks(leaf.view.containerEl.ownerDocument));
			this.registerEvent(this.app.workspace.on("window-open", (win) => this.watchClicks(win.doc)));
			this.registerEvent(this.app.vault.on("create", this.refresh));
			this.registerEvent(this.app.vault.on("delete", this.refresh));
			this.registerEvent(
				this.app.vault.on("rename", (file, oldPath) => {
					if (file instanceof TFolder) this.onFolderRename(file.path, oldPath);
					if (this.pending.length > 0) this.settle();
					this.refresh();
				}),
			);
			this.registerEvent(this.app.workspace.on("layout-change", this.refresh));
			this.registerEvent(this.app.workspace.on("file-open", this.refresh));
			this.markAll();
		});
	}

	onunload(): void {
		this.unloaded = true;
		this.refresh.cancel();
		this.settle.cancel();
		this.pending = [];
		for (const observer of this.observers.values()) observer.disconnect();
		this.observers.clear();
		for (const doc of this.documents) {
			for (const el of Array.from(doc.querySelectorAll(`.${HIDDEN}, .${LINKED}`))) el.classList.remove(HIDDEN, LINKED);
		}
		this.documents.clear();
	}

	/** One click listener per window: the main one and each popout. */
	private watchClicks(doc: Document): void {
		if (this.documents.has(doc)) return;
		this.documents.add(doc);
		this.registerDomEvent(doc, "click", (evt) => this.onClick(evt), { capture: true });
	}

	/** The note of a folder: the first of md, canvas, base that exists. */
	private noteOf(folderPath: string): TFile | null {
		for (const path of folderNoteCandidates(folderPath)) {
			const file = this.app.vault.getAbstractFileByPath(path);
			if (file instanceof TFile) return file;
		}
		return null;
	}

	// --- Marks: only on rows the explorer has rendered, never one per note in the vault. ---

	private markAll(): void {
		const open = new Set<HTMLElement>();
		for (const leaf of this.app.workspace.getLeavesOfType("file-explorer")) {
			const el = leaf.view.containerEl;
			open.add(el);
			if (!this.observers.has(el)) {
				// The explorer renders only the rows in view and adds the rest while scrolling or unfolding.
				const observer = new MutationObserver((records) => this.onMutations(records));
				observer.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-path"] });
				this.observers.set(el, observer);
			}
			this.markWithin(el);
		}
		for (const [el, observer] of this.observers) {
			if (open.has(el)) continue;
			observer.disconnect();
			this.observers.delete(el);
		}
		this.markBreadcrumbs();
	}

	private onMutations(records: MutationRecord[]): void {
		for (const record of records) {
			if (record.type === "attributes") {
				if (isElement(record.target)) this.markTitle(record.target);
				continue;
			}
			for (const node of Array.from(record.addedNodes)) {
				if (!isElement(node)) continue;
				if (node.matches(TITLES)) this.markTitle(node);
				else this.markWithin(node);
			}
		}
	}

	private markWithin(root: Element): void {
		for (const el of Array.from(root.querySelectorAll(TITLES))) this.markTitle(el);
	}

	private markTitle(el: Element): void {
		const path = el.getAttribute("data-path");
		if (path === null) return;
		if (el.classList.contains("nav-file-title")) {
			el.parentElement?.classList.toggle(HIDDEN, isFolderNotePath(path));
		} else if (el.classList.contains("nav-folder-title")) {
			el.classList.toggle(LINKED, this.noteOf(path) !== null);
		}
	}

	private markBreadcrumbs(): void {
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (!(leaf.view instanceof FileView)) return;
			const crumbs = Array.from(leaf.view.containerEl.querySelectorAll<HTMLElement>(CRUMB));
			crumbs.forEach((crumb, index) => {
				const folder = this.crumbFolder(leaf.view, crumbs, index);
				crumb.classList.toggle(LINKED, folder !== null && this.noteOf(folder) !== null);
			});
		});
	}

	/** The folder a breadcrumb stands for, or null when the header does not match the file's path. */
	private crumbFolder(view: unknown, crumbs: HTMLElement[], index: number): string | null {
		if (!(view instanceof FileView) || view.file === null) return null;
		const folders = ancestorFolders(view.file.path);
		const folder = folders[index];
		if (folders.length !== crumbs.length || folder === undefined) return null;
		return crumbs[index]?.textContent === nameOf(folder) ? folder : null;
	}

	// --- Clicks ---

	private onClick(evt: MouseEvent): void {
		// Modified clicks keep their own meaning in Obsidian.
		if (evt.button !== 0 || evt.ctrlKey || evt.metaKey || evt.shiftKey || evt.altKey) return;
		const target = evt.target;
		if (!isElement(target)) return;
		const crumb = target.closest<HTMLElement>(CRUMB);
		if (crumb !== null) return this.onCrumbClick(evt, crumb);

		const title = target.closest<HTMLElement>(".nav-folder-title");
		if (title === null || title.closest(EXPLORER) === null) return;
		// The arrow keeps folding the folder; a name that is being edited is not a link.
		if (target.closest(".collapse-icon") !== null || title.classList.contains("is-being-renamed")) return;
		const note = this.noteOf(title.getAttribute("data-path") ?? "");
		if (note === null) return;
		evt.preventDefault();
		evt.stopImmediatePropagation();
		void this.app.workspace.getLeaf(false).openFile(note);
	}

	private onCrumbClick(evt: MouseEvent, crumb: HTMLElement): void {
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (evt.defaultPrevented || !leaf.view.containerEl.contains(crumb)) return;
			const crumbs = Array.from(leaf.view.containerEl.querySelectorAll<HTMLElement>(CRUMB));
			const folder = this.crumbFolder(leaf.view, crumbs, crumbs.indexOf(crumb));
			const note = folder === null ? null : this.noteOf(folder);
			if (note === null) return;
			evt.preventDefault();
			evt.stopImmediatePropagation();
			void leaf.openFile(note);
		});
	}

	// --- Changes to files: only on a folder rename and on the command. ---

	/**
	 * After a folder was renamed, its note gets the new name. Moving a folder needs nothing.
	 * Obsidian renames the folder on disk in one step and then reports every file in it, one by one,
	 * which takes seconds for a large folder. The note is renamed only once all of the folder has
	 * arrived, so it is never renamed in the middle of that.
	 */
	private onFolderRename(newPath: string, oldPath: string): void {
		// Folders that are still waiting moved along, or were renamed once more.
		for (const folder of this.pending) folder.path = rebase(folder.path, oldPath, newPath);
		// A folder that is already waiting keeps the name its note still has.
		if (nameOf(oldPath) !== nameOf(newPath) && !this.pending.some((folder) => folder.path === newPath)) {
			this.pending.push({ path: newPath, formerName: nameOf(oldPath), tries: 0 });
		}
	}

	private async renamePending(): Promise<void> {
		if (this.settling) {
			this.settle();
			return;
		}
		this.settling = true;
		try {
			// Taken one at a time and looked at afresh: a rename in the meantime changes the paths.
			const waiting: RenamedFolder[] = [];
			for (let folder = this.pending.shift(); folder !== undefined && !this.unloaded; folder = this.pending.shift()) {
				const arrived = this.hasArrived(folder.path);
				if (arrived === null) continue;
				if (arrived) {
					for (const move of noteRenames(folder.path, folder.formerName)) await this.renameNote(move);
				} else if (++folder.tries < MAX_TRIES) {
					waiting.push(folder);
				} else {
					new Notice(`The folder note of "${folder.path}" was not renamed: the folder did not finish moving.`, 10000);
				}
			}
			if (!this.unloaded) this.pending.push(...waiting);
		} finally {
			this.settling = false;
		}
		if (this.pending.length > 0 && !this.unloaded) this.settle();
	}

	/** Whether everything in a folder is known to the vault under its current path; null when the folder is gone. */
	private hasArrived(folderPath: string): boolean | null {
		const { vault } = this.app;
		const folder = vault.getAbstractFileByPath(folderPath);
		if (!(folder instanceof TFolder)) return null;
		const prefix = `${folder.path}/`;
		let arrived = true;
		Vault.recurseChildren(folder, (file) => {
			if (file !== folder && (!file.path.startsWith(prefix) || vault.getAbstractFileByPath(file.path) !== file)) arrived = false;
		});
		return arrived;
	}

	/** Rename one folder note. An existing target is never overwritten. */
	private async renameNote(move: NoteRename): Promise<void> {
		const { vault, fileManager } = this.app;
		const note = vault.getAbstractFileByPath(move.from);
		if (this.unloaded || !(note instanceof TFile)) return;
		// Asked of the disk as well, which is ahead of what Obsidian has reported.
		// A change of case only is the same file on a file system that ignores case.
		const sameFile = move.from.toLowerCase() === move.to.toLowerCase();
		const taken = vault.getAbstractFileByPath(move.to) !== null || (!sameFile && (await vault.adapter.exists(move.to)));
		if (taken) {
			new Notice(`Folder note not renamed: "${move.to}" already exists. "${nameOf(move.from)}" keeps its name.`, 10000);
			return;
		}
		try {
			await fileManager.renameFile(note, move.to);
		} catch (error) {
			new Notice(`Folder note "${move.from}" could not be renamed: ${error instanceof Error ? error.message : String(error)}`, 10000);
		}
	}

	private async makeFolderNote(): Promise<void> {
		const { vault, workspace, fileManager } = this.app;
		const file = workspace.getActiveFile();
		if (file === null) {
			new Notice("Open a note first.");
			return;
		}
		if (isFolderNotePath(file.path)) {
			new Notice("This file is already the note of its folder.");
			return;
		}
		const target = folderForNote(file.path);
		if (target === null) {
			new Notice("Only Markdown, canvas and base files can be folder notes.");
			return;
		}
		if (vault.getAbstractFileByPath(target.folder) !== null) {
			new Notice(`"${target.folder}" already exists. Nothing was changed.`);
			return;
		}
		try {
			const folder = await vault.createFolder(target.folder);
			try {
				await fileManager.renameFile(file, target.note);
			} catch (error) {
				// Do not leave the folder that was made for it behind, if it is still empty.
				if (folder.children.length === 0) await fileManager.trashFile(folder);
				throw error;
			}
		} catch (error) {
			new Notice(`Could not make the folder note: ${error instanceof Error ? error.message : String(error)}`, 10000);
		}
	}
}
