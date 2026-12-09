import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { EditorLink } from "./editor-link.ts";
import { fileTools } from "./file-tools.ts";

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
