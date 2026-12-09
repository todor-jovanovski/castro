import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { EditorLink } from "./editor-link.ts";
import { type EditAnswer, type EditAsker, fileTools, type ProposedEdit } from "./file-tools.ts";

let folder: string;
beforeEach(() => {
	folder = mkdtempSync(join(tmpdir(), "castro-file-tools-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** An editor server's answers to the file requests, by request, with the requests it was asked. */
function fakeLink(answer: (name: string, args: unknown[]) => unknown) {
	const asked: [string, unknown[]][] = [];
	const link = {
		fileRequest: async (name: string, args: unknown[]) => {
			asked.push([name, args]);
			return answer(name, args);
		},
	} as unknown as EditorLink;
	return { link, asked };
}

const b64 = (text: string) => Buffer.from(text).toString("base64");

const ctx = () => ({ cwd: folder }) as ExtensionToolContext;

function tools(link: EditorLink | undefined) {
	return fileTools(folder, { link: () => link, autoResizeImages: () => true });
}

const editCall = (link: EditorLink | undefined, oldText: string, newText: string) =>
	tools(link).edit.execute("edit", { path: "file.txt", edits: [{ oldText, newText }] }, undefined, undefined, ctx());

const textOf = (result: { content: { type: string; text?: string }[] }) =>
	result.content.flatMap((part) => (part.type === "text" && part.text ? [part.text] : [])).join("");

describe("the file tools", () => {
	test("work on disk while no editor server runs", async () => {
		const file = join(folder, "file.txt");
		writeFileSync(file, "before\n");
		await editCall(undefined, "before", "after");
		expect(readFileSync(file, "utf8")).toBe("after\n");
		await tools(undefined).write.execute("write", { path: "file.txt", content: "new\n" }, undefined, undefined, ctx());
		expect(readFileSync(file, "utf8")).toBe("new\n");
		const read = await tools(undefined).read.execute("read", { path: "file.txt" }, undefined, undefined, ctx());
		expect(textOf(read)).toBe("new\n");
	});

	test("edit the loaded copy's text, and write it with the changedtick it was read at", async () => {
		const file = join(folder, "file.txt");
		writeFileSync(file, "on disk\n");
		const { link, asked } = fakeLink((name) =>
			name === "read" ? { bytes: b64("in the editor\n"), tick: 7 } : { written: true },
		);
		await editCall(link, "in the editor", "edited");
		expect(asked).toEqual([
			["read", [file, "edit"]],
			["write", [file, b64("edited\n"), 7]],
		]);
		expect(readFileSync(file, "utf8")).toBe("on disk\n");
	});

	test("read the loaded copy while it holds unsaved changes", async () => {
		writeFileSync(join(folder, "file.txt"), "on disk\n");
		const { link } = fakeLink(() => ({ bytes: b64("unsaved\n"), tick: 3 }));
		const read = await tools(link).read.execute("read", { path: "file.txt" }, undefined, undefined, ctx());
		expect(textOf(read)).toBe("unsaved\n");
	});

	test("make an edit again while the loaded copy changes under it, and give up after three tries", async () => {
		writeFileSync(join(folder, "file.txt"), "text\n");
		const { link, asked } = fakeLink((name) =>
			name === "read" ? { bytes: b64("text\n"), tick: 1 } : { changed: true },
		);
		await expect(editCall(link, "text", "edited")).rejects.toThrow(
			"file.txt kept changing in the editor while it was edited, so it was not changed",
		);
		expect(asked.filter(([name]) => name === "write")).toHaveLength(3);
	});

	test("make an edit of the loaded copy again on disk when the editor server stops answering", async () => {
		const file = join(folder, "file.txt");
		writeFileSync(file, "disk text\n");
		const { link, asked } = fakeLink((name) => {
			if (name === "read") return { bytes: b64("copy text\n"), tick: 1 };
			throw new Error("not answering");
		});
		await editCall(link, "text", "words");
		expect(readFileSync(file, "utf8")).toBe("disk words\n");
		// The try on disk never asks the editor server again.
		expect(asked.map(([name]) => name)).toEqual(["read", "write"]);
	});

	test("never make an edit twice that the editor server saved, but answered too late", async () => {
		const file = join(folder, "file.txt");
		writeFileSync(file, "foo\n");
		const { link } = fakeLink((name, args) => {
			if (name === "read") return { bytes: b64("foo\n"), tick: 1 };
			writeFileSync(file, Buffer.from(args[1] as string, "base64"));
			throw new Error("not answering");
		});
		// Made again on disk, foo would become foo bar bar.
		await editCall(link, "foo", "foo bar");
		expect(readFileSync(file, "utf8")).toBe("foo bar\n");
	});

	test("stop waiting on the editor server when the call is stopped", async () => {
		writeFileSync(join(folder, "file.txt"), "text\n");
		const stop = new AbortController();
		const link = {
			fileRequest: (_name: string, _args: unknown[], _deadline: number, signal: AbortSignal) =>
				new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("abandoned")))),
		} as unknown as EditorLink;
		const call = tools(link).edit.execute(
			"edit",
			{ path: "file.txt", edits: [{ oldText: "text", newText: "edited" }] },
			stop.signal,
			undefined,
			ctx(),
		);
		setTimeout(() => stop.abort(), 50);
		await expect(call).rejects.toThrow("Operation aborted");
		expect(readFileSync(join(folder, "file.txt"), "utf8")).toBe("text\n");
	});

	test("write back the bytes of the lines that are not UTF-8 which an edit left as they were", async () => {
		const file = join(folder, "file.txt");
		const latin1 = Buffer.from("caf\xe9\r\nplain\r\n", "latin1");
		writeFileSync(file, latin1);
		await editCall(undefined, "plain", "edited");
		expect(readFileSync(file)).toEqual(Buffer.from("caf\xe9\r\nedited\r\n", "latin1"));

		const { link, asked } = fakeLink((name) =>
			name === "read" ? { bytes: latin1.toString("base64"), tick: 2 } : { written: true },
		);
		await editCall(link, "plain", "edited");
		expect(Buffer.from(asked[1]?.[1][1] as string, "base64")).toEqual(Buffer.from("caf\xe9\r\nedited\r\n", "latin1"));
	});

	test("use the disk when the editor server is stopping or answers that the file is not loaded", async () => {
		const file = join(folder, "file.txt");
		writeFileSync(file, "text\n");
		const stopping = fakeLink(() => ({ stopping: true }));
		await editCall(stopping.link, "text", "first");
		expect(readFileSync(file, "utf8")).toBe("first\n");
		const notLoaded = fakeLink(() => ({ disk: true }));
		await editCall(notLoaded.link, "first", "second");
		expect(readFileSync(file, "utf8")).toBe("second\n");
		expect(notLoaded.asked.map(([name, args]) => [name, args.at(-1)])).toEqual([
			["read", "edit"],
			["write", "disk"],
		]);
	});

	test("pass on why the editor server refused an edit", async () => {
		writeFileSync(join(folder, "file.txt"), "text\n");
		const { link } = fakeLink(() => ({ refused: "file.txt holds unsaved changes in the editor" }));
		await expect(editCall(link, "text", "edited")).rejects.toThrow("file.txt holds unsaved changes in the editor");
	});
});

/** An asker that answers each proposed edit as answer does, keeping what it was asked and told. */
function fakeAsker(answer: (edit: ProposedEdit) => EditAnswer | Promise<EditAnswer>) {
	const proposed: ProposedEdit[] = [];
	const told: string[] = [];
	const asker: EditAsker = {
		propose: async (edit) => {
			proposed.push(edit);
			return answer(edit);
		},
		tell: (message) => told.push(message),
	};
	return { asker, proposed, told };
}

function askingTools(asker: EditAsker) {
	return fileTools(folder, { link: () => undefined, autoResizeImages: () => true, asker: () => asker });
}

describe("the file tools while ask before editing is on", () => {
	test("make an edit you accept as it is, as the agent made it", async () => {
		const file = join(folder, "file.txt");
		writeFileSync(file, "one\ntwo\n");
		const { asker, proposed } = fakeAsker((edit) => ({ accepted: edit.after }));
		const result = await askingTools(asker).edit.execute(
			"edit",
			{ path: "file.txt", edits: [{ oldText: "two", newText: "TWO" }] },
			undefined,
			undefined,
			ctx(),
		);
		expect(proposed).toEqual([
			{
				tool: "edit",
				path: file,
				shown: "file.txt",
				before: Buffer.from("one\ntwo\n"),
				after: Buffer.from("one\nTWO\n"),
			},
		]);
		expect(readFileSync(file, "utf8")).toBe("one\nTWO\n");
		expect(textOf(result)).toBe("Successfully replaced 1 block(s) in file.txt.");
	});

	test("make it as you changed it, telling the agent the diff it ended as", async () => {
		const file = join(folder, "file.txt");
		writeFileSync(file, "one\ntwo\n");
		const { asker } = fakeAsker(() => ({ accepted: Buffer.from("one\nTwo!\n") }));
		const result = await askingTools(asker).edit.execute(
			"edit",
			{ path: "file.txt", edits: [{ oldText: "two", newText: "TWO" }] },
			undefined,
			undefined,
			ctx(),
		);
		expect(readFileSync(file, "utf8")).toBe("one\nTwo!\n");
		expect(textOf(result)).toContain(
			"The user changed this edit before accepting it, so file.txt changed as follows instead:",
		);
		expect(textOf(result)).toContain("-two\n+Two!");
		expect((result.details as { diff: string }).diff).toContain("Two!");
	});

	test("leave the file as it is when you reject the edit, telling the agent what you said", async () => {
		const file = join(folder, "file.txt");
		writeFileSync(file, "one\n");
		const { asker } = fakeAsker(() => ({ rejected: "Keep it lowercase" }));
		await expect(
			askingTools(asker).edit.execute(
				"edit",
				{ path: "file.txt", edits: [{ oldText: "one", newText: "ONE" }] },
				undefined,
				undefined,
				ctx(),
			),
		).rejects.toThrow("The user rejected this edit, so file.txt is unchanged. They said: Keep it lowercase");
		expect(readFileSync(file, "utf8")).toBe("one\n");
		// A write you reject makes no folder for its file either.
		await expect(
			askingTools(asker).write.execute("write", { path: "new/file.txt", content: "x\n" }, undefined, undefined, ctx()),
		).rejects.toThrow("The user rejected this edit, so new/file.txt is unchanged.");
		expect(existsSync(join(folder, "new"))).toBe(false);
	});

	test("propose a write against the file it replaces, or none for a new one", async () => {
		writeFileSync(join(folder, "old.txt"), "old\n");
		const { asker, proposed } = fakeAsker((edit) => ({ accepted: edit.after }));
		const tools = askingTools(asker);
		await tools.write.execute("write", { path: "old.txt", content: "new\n" }, undefined, undefined, ctx());
		await tools.write.execute("write", { path: "sub/fresh.txt", content: "fresh\n" }, undefined, undefined, ctx());
		expect(proposed.map(({ shown, before, after }) => ({ shown, before, after }))).toEqual([
			{ shown: "old.txt", before: Buffer.from("old\n"), after: Buffer.from("new\n") },
			{ shown: "sub/fresh.txt", before: undefined, after: Buffer.from("fresh\n") },
		]);
		expect(readFileSync(join(folder, "old.txt"), "utf8")).toBe("new\n");
		expect(readFileSync(join(folder, "sub", "fresh.txt"), "utf8")).toBe("fresh\n");
	});

	test("merge an edit you accept into a file changed meanwhile, or fail where both changed the same lines", async () => {
		const file = join(folder, "file.txt");
		writeFileSync(file, "one\ntwo\nthree\nfour\nfive\n");
		const changedMeanwhile = (text: string) =>
			fakeAsker((edit) => {
				writeFileSync(file, text);
				return { accepted: edit.after };
			});
		const merging = changedMeanwhile("ONE\ntwo\nthree\nfour\nfive\n");
		const merged = await askingTools(merging.asker).edit.execute(
			"edit",
			{ path: "file.txt", edits: [{ oldText: "five", newText: "FIVE" }] },
			undefined,
			undefined,
			ctx(),
		);
		expect(readFileSync(file, "utf8")).toBe("ONE\ntwo\nthree\nfour\nFIVE\n");
		expect(textOf(merged)).toContain(
			"file.txt changed while the user looked at the edit, and the edit was merged into it",
		);

		const clashing = changedMeanwhile("ONE\ntwo\nthree\nfour\nfive?\n");
		await expect(
			askingTools(clashing.asker).edit.execute(
				"edit",
				{ path: "file.txt", edits: [{ oldText: "FIVE", newText: "5" }] },
				undefined,
				undefined,
				ctx(),
			),
		).rejects.toThrow("file.txt changed while the user looked at this edit, where the edit changes it");
		expect(readFileSync(file, "utf8")).toBe("ONE\ntwo\nthree\nfour\nfive?\n");
		expect(clashing.told).toEqual([
			"Did not make the edit you accepted to file.txt: it changed meanwhile where the edit changes it",
		]);
	});

	test("ask about one call at a time, in the order the agent made them", async () => {
		writeFileSync(join(folder, "a.txt"), "a\n");
		writeFileSync(join(folder, "b.txt"), "b\n");
		const answers: (() => void)[] = [];
		const { asker, proposed } = fakeAsker(
			(edit) => new Promise((resolve) => answers.push(() => resolve({ accepted: edit.after }))),
		);
		const tools = askingTools(asker);
		const first = tools.write.execute("write", { path: "a.txt", content: "A\n" }, undefined, undefined, ctx());
		const second = tools.write.execute("write", { path: "b.txt", content: "B\n" }, undefined, undefined, ctx());
		await vi.waitFor(() => expect(proposed).toHaveLength(1));
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(proposed.map((edit) => edit.shown)).toEqual(["a.txt"]);
		answers[0]?.();
		await first;
		await vi.waitFor(() => expect(proposed).toHaveLength(2));
		answers[1]?.();
		await second;
		expect(proposed.map((edit) => edit.shown)).toEqual(["a.txt", "b.txt"]);
	});
});
