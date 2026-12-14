import { FileView, Notice, Plugin, TAbstractFile, TFile, TFolder, debounce } from "obsidian";
import { Follower, arrived } from "./follow.ts";
import type { FileRef, FollowHost } from "./follow.ts";
import { NOTE_EXTENSIONS, ancestorFolders, folderForNote, folderNoteCandidates, isFolderNotePath, nameOf } from "./paths.ts";

// styles.css gives these classes their meaning; Obsidian removes that sheet when the plugin is disabled.
const HIDDEN = "folder-note-click-hidden";
const LINKED = "folder-note-click-linked";

const EXPLORER = '.workspace-leaf-content[data-type="file-explorer"]';
const TITLES = ".nav-file-title, .nav-folder-title";
const CRUMB = ".view-header-breadcrumb";
/** The pause between two looks at the folders whose notes still have to follow a rename. */
const LOOK_MS = 250;
/** After an arrow key the focused row is looked at this often, this far apart. */
const KEY_LOOKS = 4;
const KEY_LOOK_MS = 25;
/** Controls another plugin may put in a folder's row: a click on one is not a click on the folder. */
const CONTROLS = "button, a, input, select, textarea, .clickable-icon";

/** What Obsidian keeps to itself but tells us whether a file type can be opened inside the app. */
interface ViewRegistry {
	getTypeByExtension?: (extension: string) => string | undefined;
}

/** By node type: the same in every window, also for the SVG of the folding arrow. */
function isElement(node: Node | EventTarget | null): node is Element {
	return node !== null && "nodeType" in node && node.nodeType === 1;
}

export default class FolderNoteClick extends Plugin {
	/** One observer per open file explorer, so marks follow what the explorer renders. */
	private observers = new Map<HTMLElement, MutationObserver>();
	/** Runs shortly after the first of a burst of events, also when the burst goes on. */
	private refresh = debounce(() => this.markAll(), 50, false);
	/** Renames the notes of renamed folders; see follow.ts. */
	private follower = new Follower(this.followHost());
	private lookSoon = debounce(() => void this.look(), LOOK_MS, false);
	private unloaded = false;
	private keyTurn = 0;
	/** The documents of the main window and of every popout window that was handled. */
	private documents = new Set<Document>();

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
			this.registerEvent(this.app.workspace.on("window-close", (win) => this.documents.delete(win.doc)));
			this.registerEvent(this.app.vault.on("create", this.refresh));
			this.registerEvent(this.app.vault.on("delete", this.refresh));
			this.registerEvent(
				this.app.vault.on("rename", (file, oldPath) => {
					if (file instanceof TFolder) this.follower.folderRenamed(file, oldPath);
					if (this.follower.busy) this.lookSoon();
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
		this.lookSoon.cancel();
		const left = this.follower.waiting();
		this.follower.stop();
		if (left.length > 0) {
			new Notice(`Folder Note Click was turned off before the folder note followed its folder's new name in: ${left.join(", ")}. A rename that was already under way may still be carried out.`, 15000);
		}
		for (const observer of this.observers.values()) observer.disconnect();
		this.observers.clear();
		for (const doc of this.documents) {
			for (const el of Array.from(doc.querySelectorAll(`.${HIDDEN}, .${LINKED}`))) el.classList.remove(HIDDEN, LINKED);
		}
		this.documents.clear();
	}

	/** One click and one key listener per window: the main one and each popout. */
	private watchClicks(doc: Document): void {
		if (this.documents.has(doc)) return;
		this.documents.add(doc);
		this.registerDomEvent(doc, "click", (evt) => this.onClick(evt), { capture: true });
		this.registerDomEvent(doc, "keydown", (evt) => this.onKey(evt, doc), { capture: true });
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
		const explorer = title?.closest(EXPLORER) ?? null;
		if (title === null || explorer === null) return;
		// The arrow keeps folding the folder; a name that is being edited is not a link; a control
		// that another plugin put in the row is not ours.
		if (target.closest(".collapse-icon") !== null || title.classList.contains("is-being-renamed")) return;
		if (target.closest(CONTROLS) !== null) return;
		// With other rows selected, the click is Obsidian's: it ends the selection.
		const selected = Array.from(explorer.querySelectorAll(".tree-item-self.is-selected"));
		if (selected.some((row) => row !== title)) return;
		const note = this.noteOf(title.getAttribute("data-path") ?? "");
		if (note === null || !this.canOpen(note)) return;
		// Obsidian's own handler leaves a prevented click alone, so the folder does not fold.
		evt.preventDefault();
		void this.app.workspace.getLeaf(false).openFile(note);
	}

	// --- Keys: the arrow keys walk the explorer's own list, in which a hidden note still has a row. ---

	private onKey(evt: KeyboardEvent, doc: Document): void {
		if (!evt.isTrusted || (evt.key !== "ArrowDown" && evt.key !== "ArrowUp")) return;
		if (evt.ctrlKey || evt.metaKey || evt.altKey) return;
		const win = doc.defaultView;
		if (win === null || doc.querySelector(`${EXPLORER} .has-focus`) === null) return;
		// A newer key press takes over from one that is still being looked at.
		const turn = ++this.keyTurn;
		const key = evt.key;
		const back = key === "ArrowDown" ? "ArrowUp" : "ArrowDown";
		let presses = 0;
		let looks = 0;
		// Looked at after Obsidian has moved the focus, a few times because it renders a row late.
		// On the row of a hidden folder note the same arrow is pressed again, so the focus goes on
		// to the next row one can see; at the end of the list it goes back instead.
		const look = (): void => {
			if (this.unloaded || turn !== this.keyTurn) return;
			const path = doc.querySelector(`${EXPLORER} .nav-file-title.has-focus`)?.getAttribute("data-path") ?? null;
			if (path !== null && isFolderNotePath(path)) {
				if (presses >= 2 * NOTE_EXTENSIONS.length + 1) return;
				const press = presses++ < NOTE_EXTENSIONS.length ? key : back;
				(doc.activeElement ?? doc.body).dispatchEvent(
					new KeyboardEvent("keydown", { key: press, code: press, shiftKey: evt.shiftKey, bubbles: true, cancelable: true }),
				);
				looks = 0;
			}
			if (++looks <= KEY_LOOKS) win.setTimeout(look, KEY_LOOK_MS);
		};
		win.setTimeout(look, 0);
	}

	private onCrumbClick(evt: MouseEvent, crumb: HTMLElement): void {
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (evt.defaultPrevented || !leaf.view.containerEl.contains(crumb)) return;
			const crumbs = Array.from(leaf.view.containerEl.querySelectorAll<HTMLElement>(CRUMB));
			const folder = this.crumbFolder(leaf.view, crumbs, crumbs.indexOf(crumb));
			const note = folder === null ? null : this.noteOf(folder);
			// The note that is open already: nothing to do, the click stays Obsidian's.
			if (note === null || !this.canOpen(note) || (leaf.view instanceof FileView && leaf.view.file === note)) return;
			evt.preventDefault();
			evt.stopImmediatePropagation();
			// A pinned tab keeps its file: getLeaf(false) then gives another tab.
			const pinned = leaf.getViewState().pinned === true;
			void (pinned ? this.app.workspace.getLeaf(false) : leaf).openFile(note);
		});
	}

	/**
	 * Whether Obsidian can show this file itself. A canvas or base whose core plugin is off would
	 * be handed to another program, which a click on a folder should never do.
	 */
	private canOpen(note: TFile): boolean {
		const registry = (this.app as unknown as { viewRegistry?: ViewRegistry }).viewRegistry;
		if (typeof registry?.getTypeByExtension !== "function") return true;
		if (registry.getTypeByExtension(note.extension) !== undefined) return true;
		new Notice(`Obsidian cannot open "${note.name}" itself: turn on the core plugin for .${note.extension} files.`);
		return false;
	}

	// --- Changes to files: only on a folder rename and on the command. ---

	private async look(): Promise<void> {
		try {
			await this.follower.look();
		} finally {
			if (this.follower.busy && !this.unloaded) this.lookSoon();
		}
	}

	/**
	 * The vault as follow.ts sees it. Obsidian renames a folder on disk in one step and then reports
	 * every file in it, one by one, which takes seconds for a large folder; hasArrived tells when
	 * that is over.
	 */
	private followHost(): FollowHost {
		const { vault, fileManager } = this.app;
		const live = (ref: FileRef): TAbstractFile | null => {
			const found = vault.getAbstractFileByPath(ref.path);
			return found === ref ? found : null;
		};
		return {
			isLive: (ref) => live(ref) !== null,
			fileAt: (path) => {
				const file = vault.getAbstractFileByPath(path);
				return file instanceof TFile ? file : null;
			},
			inIndex: (path) => vault.getAbstractFileByPath(path) !== null,
			onDisk: (path) => vault.adapter.exists(path),
			hasArrived: (ref) => {
				const folder = live(ref);
				return folder instanceof TFolder && arrived(folder, (node) => vault.getAbstractFileByPath(node.path) === node);
			},
			rename: async (ref, to) => {
				const file = live(ref);
				if (!(file instanceof TFile)) throw new Error(`"${ref.path}" is gone`);
				await fileManager.renameFile(file, to);
			},
			notice: (message) => void new Notice(message, 10000),
		};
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
				// Do not leave the folder that was made for it behind. Asked of the disk, and without
				// its contents: a folder that got a file from elsewhere in the meantime stays.
				await vault.adapter.rmdir(folder.path, false).catch(() => undefined);
				throw error;
			}
		} catch (error) {
			new Notice(`Could not make the folder note: ${error instanceof Error ? error.message : String(error)}`, 10000);
		}
	}
}
