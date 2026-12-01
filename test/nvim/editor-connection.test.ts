import { describe, expect } from "vitest";
import {
	EditorConnectionClosedError,
	EditorHandle,
	EditorRequestAbandonedError,
	EditorRequestError,
} from "../../src/editor/rpc.ts";
import { test } from "./fixtures.ts";

describe("Castro's connection to an editor server", () => {
	test("answers requests and reports Neovim's errors", async ({ editor }) => {
		expect(await editor.request("nvim_eval", ["1 + 1"])).toBe(2);
		await expect(editor.request("nvim_eval", ["NoSuchFunction()"])).rejects.toThrow(EditorRequestError);
	});

	test("passes buffers through as handles", async ({ editor }) => {
		const buffer = await editor.request<EditorHandle>("nvim_get_current_buf");
		expect(buffer).toBeInstanceOf(EditorHandle);
		expect(buffer.kind).toBe("Buffer");
		await editor.request("nvim_buf_set_lines", [buffer, 0, -1, false, ["from Castro"]]);
		expect(await editor.request("nvim_buf_get_lines", [buffer, 0, -1, false])).toEqual(["from Castro"]);
	});

	test("delivers Neovim's notifications", async ({ editor }) => {
		const received = new Promise<unknown[]>((resolve) => editor.onNotification("castro_test", resolve));
		await editor.request("nvim_exec_lua", ["vim.rpcnotify(..., 'castro_test', 1, 'two')", [editor.channel]]);
		expect(await received).toEqual([1, "two"]);
	});

	test("answers Neovim's requests, so Neovim never waits on it", async ({ editor }) => {
		await expect(
			editor.request("nvim_exec_lua", ["return vim.rpcrequest(..., 'castro_test')", [editor.channel]]),
		).rejects.toThrow("Castro does not answer requests from Neovim (castro_test)");
	});

	test("carries on when a notification handler throws", async ({ editor }) => {
		const uncaught = new Promise<unknown>((resolve) => process.once("uncaughtException", resolve));
		editor.onNotification("castro_test", () => {
			throw new Error("handler bug");
		});
		await editor.request("nvim_exec_lua", ["vim.rpcnotify(..., 'castro_test')", [editor.channel]]);
		expect(await uncaught).toMatchObject({ message: "handler bug" });
		expect(await editor.request("nvim_eval", ["1 + 1"])).toBe(2);
	});

	test("closes at once, failing what is pending, even while Neovim is busy", async ({ editor }) => {
		// Busy for two seconds without running its event loop, so it cannot even see the connection close.
		const busy = "local start = vim.uv.hrtime() while vim.uv.hrtime() - start < 2e9 do end";
		const pending = editor.request("nvim_exec_lua", [busy, []]);
		await new Promise((resolve) => setTimeout(resolve, 100));
		const started = Date.now();
		const closing = editor.close();
		await expect(pending).rejects.toThrow(EditorConnectionClosedError);
		await closing;
		expect(Date.now() - started).toBeLessThan(1000);
	});

	test("abandons a request at once while Neovim is busy, drops its late answer, and carries on", async ({ editor }) => {
		const busy = "local start = vim.uv.hrtime() while vim.uv.hrtime() - start < 1e9 do end return 'late'";
		const cancel = new AbortController();
		const pending = editor.request("nvim_exec_lua", [busy, []], { signal: cancel.signal });
		await new Promise((resolve) => setTimeout(resolve, 100));
		const started = Date.now();
		cancel.abort();
		await expect(pending).rejects.toThrow(EditorRequestAbandonedError);
		expect(Date.now() - started).toBeLessThan(500);
		// Answered in order, once the busy request's late answer has been dropped.
		expect(await editor.request("nvim_eval", ["1 + 1"])).toBe(2);
		await expect(editor.request("nvim_eval", ["1"], { signal: AbortSignal.abort() })).rejects.toThrow(
			EditorRequestAbandonedError,
		);
	});

	test("fails a request whose arguments msgpack cannot carry, and carries on", async ({ editor }) => {
		await expect(editor.request("nvim_eval", [() => "1"])).rejects.toThrow();
		expect(await editor.request("nvim_eval", ["1 + 1"])).toBe(2);
	});

	test("fails what is pending when the editor server dies", async ({ editorServer, editor }) => {
		const pending = editor.request("nvim_exec_lua", ["vim.wait(10000, function() return false end)", []]);
		editorServer.kill();
		await expect(pending).rejects.toThrow(EditorConnectionClosedError);
		await expect(editor.request("nvim_eval", ["1"])).rejects.toThrow(EditorConnectionClosedError);
	});
});
