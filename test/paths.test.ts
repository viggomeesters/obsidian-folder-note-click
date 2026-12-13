import assert from "node:assert/strict";
import { test } from "node:test";
import {
	ancestorFolders,
	findFolderNote,
	folderForNote,
	folderNoteCandidates,
	isFolderNotePath,
	nameOf,
	noteRenames,
	parentOf,
	rebase,
} from "../src/paths.ts";

const has = (...paths: string[]) => (path: string) => paths.includes(path);

test("parentOf and nameOf split a path", () => {
	assert.equal(parentOf("a/b/c.md"), "a/b");
	assert.equal(parentOf("c.md"), "");
	assert.equal(nameOf("a/b/c.md"), "c.md");
	assert.equal(nameOf("c"), "c");
});

test("candidates are md, canvas, base in that order", () => {
	assert.deepEqual(folderNoteCandidates("a/b"), ["a/b/b.md", "a/b/b.canvas", "a/b/b.base"]);
	assert.deepEqual(folderNoteCandidates("top"), ["top/top.md", "top/top.canvas", "top/top.base"]);
});

test("the vault root has no folder note", () => {
	assert.deepEqual(folderNoteCandidates(""), []);
	assert.deepEqual(folderNoteCandidates("/"), []);
	assert.equal(isFolderNotePath("HOME.md"), false);
	assert.equal(isFolderNotePath(".md"), false);
});

test("a folder note has exactly the name of its folder", () => {
	assert.equal(isFolderNotePath("a/a.md"), true);
	assert.equal(isFolderNotePath("a/b/c/c.canvas"), true);
	assert.equal(isFolderNotePath("a/b/c/c.base"), true);
	assert.equal(isFolderNotePath("a/b/c/b.md"), false);
	assert.equal(isFolderNotePath("a/b/c/c.txt"), false);
	assert.equal(isFolderNotePath("a/b/c/c.MD"), false);
	assert.equal(isFolderNotePath("a/b/c/C.md"), false);
	assert.equal(isFolderNotePath("a/b/c/c"), false);
	assert.equal(isFolderNotePath("a/b/c/c.md.md"), false);
});

test("a folder inside a folder of the same name: each has its own note", () => {
	assert.equal(isFolderNotePath("same/same.md"), true);
	assert.equal(isFolderNotePath("same/same/same.md"), true);
	assert.deepEqual(folderNoteCandidates("same/same")[0], "same/same/same.md");
	assert.equal(findFolderNote("same", has("same/same/same.md")), null);
});

test("dots and special characters in a folder name", () => {
	assert.equal(isFolderNotePath("docs/v1.2/v1.2.md"), true);
	assert.equal(isFolderNotePath("docs/v1.2/v1.md"), false);
	assert.equal(isFolderNotePath("x/a [b] (c)/a [b] (c).md"), true);
	assert.equal(isFolderNotePath("x/été/été.canvas"), true);
});

test("with several notes the fixed order decides: md, then canvas, then base", () => {
	assert.equal(findFolderNote("a", has("a/a.base", "a/a.canvas", "a/a.md")), "a/a.md");
	assert.equal(findFolderNote("a", has("a/a.base", "a/a.canvas")), "a/a.canvas");
	assert.equal(findFolderNote("a", has("a/a.base")), "a/a.base");
	assert.equal(findFolderNote("a", has("a/b.md")), null);
	assert.equal(findFolderNote("", has(".md")), null);
});

test("a renamed folder: one rename per supported type, onto the new name", () => {
	assert.deepEqual(noteRenames("a/new", "old"), [
		{ from: "a/new/old.md", to: "a/new/new.md" },
		{ from: "a/new/old.canvas", to: "a/new/new.canvas" },
		{ from: "a/new/old.base", to: "a/new/new.base" },
	]);
	assert.deepEqual(noteRenames("new", "old")[0], { from: "new/old.md", to: "new/new.md" });
});

test("every planned rename stays in the folder and ends as its folder note", () => {
	for (const move of noteRenames("y/z/new", "old")) {
		assert.equal(isFolderNotePath(move.from), false);
		assert.equal(isFolderNotePath(move.to), true);
		assert.equal(parentOf(move.from), parentOf(move.to));
	}
});

test("a folder that kept its name needs nothing: a move, or a subfolder that moved along", () => {
	assert.deepEqual(noteRenames("b/c/x", nameOf("a/x")), []);
	assert.deepEqual(noteRenames("new/sub", nameOf("old/sub")), []);
});

test("renaming to the name of the parent folder", () => {
	assert.deepEqual(noteRenames("same/same", "child")[0], { from: "same/same/child.md", to: "same/same/same.md" });
});

test("a rename that only changes case still renames the note", () => {
	assert.deepEqual(noteRenames("a/Topic", "topic")[0], { from: "a/Topic/topic.md", to: "a/Topic/Topic.md" });
	assert.deepEqual(noteRenames("b/Topic", "topic")[0], { from: "b/Topic/topic.md", to: "b/Topic/Topic.md" });
});

test("a folder with a dot or an extension in its name", () => {
	assert.deepEqual(noteRenames("a/v2.0", "v1.2")[0], { from: "a/v2.0/v1.2.md", to: "a/v2.0/v2.0.md" });
	assert.equal(isFolderNotePath("a/c.md/c.md.md"), true);
	assert.deepEqual(ancestorFolders("a/v1.2/v1.2.md"), ["a", "a/v1.2"]);
});

test("the root has no note to rename", () => {
	assert.deepEqual(noteRenames("", "a"), []);
	assert.deepEqual(noteRenames("/", "a"), []);
	assert.deepEqual(noteRenames("a", ""), []);
});

test("rebase follows a renamed folder and leaves other paths alone", () => {
	assert.equal(rebase("a/b", "a/b", "a/c"), "a/c");
	assert.equal(rebase("a/b/d/e", "a/b", "x/c"), "x/c/d/e");
	assert.equal(rebase("a/bb/d", "a/b", "a/c"), "a/bb/d");
	assert.equal(rebase("z/a/b", "a/b", "a/c"), "z/a/b");
});

test("two renames in a row: the note still carries the first name", () => {
	// A -> B, and before the note followed, B -> C: the folder is now C, the note is still A.md.
	const folder = rebase(rebase("p/A", "p/A", "p/B"), "p/B", "p/C");
	assert.deepEqual(noteRenames(folder, "A")[0], { from: "p/C/A.md", to: "p/C/C.md" });
	// The same when a parent is renamed in between.
	assert.deepEqual(noteRenames(rebase("p/B", "p", "q"), "A")[0], { from: "q/B/A.md", to: "q/B/B.md" });
	// Renamed back to the first name: nothing left to do.
	assert.deepEqual(noteRenames(rebase("p/B", "p/B", "p/A"), "A"), []);
});

test("a file becomes the note of a new folder with its name", () => {
	assert.deepEqual(folderForNote("a/topic.md"), { folder: "a/topic", note: "a/topic/topic.md" });
	assert.deepEqual(folderForNote("topic.canvas"), { folder: "topic", note: "topic/topic.canvas" });
	assert.deepEqual(folderForNote("a/v1.2.base"), { folder: "a/v1.2", note: "a/v1.2/v1.2.base" });
});

test("no new folder for a folder note or an unsupported type", () => {
	assert.equal(folderForNote("a/topic/topic.md"), null);
	assert.equal(folderForNote("a/picture.png"), null);
	assert.equal(folderForNote("a/noextension"), null);
	assert.equal(folderForNote("a/.md"), null);
	assert.equal(folderForNote("a/x.MD"), null);
});

test("only the last extension counts", () => {
	assert.deepEqual(folderForNote("a/topic.canvas.md"), { folder: "a/topic.canvas", note: "a/topic.canvas/topic.canvas.md" });
});

test("a note named like its grandparent is not yet a folder note", () => {
	assert.deepEqual(folderForNote("same/other/same.md"), { folder: "same/other/same", note: "same/other/same/same.md" });
});

test("the folders above a file, outermost first", () => {
	assert.deepEqual(ancestorFolders("a/b/c/c.md"), ["a", "a/b", "a/b/c"]);
	assert.deepEqual(ancestorFolders("HOME.md"), []);
	assert.deepEqual(ancestorFolders("same/same/same.md"), ["same", "same/same"]);
});
