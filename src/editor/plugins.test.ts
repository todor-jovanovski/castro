import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runNeovimStep } from "./plugins.ts";

// A shell script stands in for Neovim: a step is a program that writes its result to the file CASTRO_NEOVIM names.
describe("running one of Castro's Neovim steps", () => {
	let folder: string | undefined;
	afterEach(() => {
		if (!folder) return;
		const holding = join(folder, "holding.pid");
		if (existsSync(holding)) process.kill(Number(readFileSync(holding, "utf8")));
		rmSync(folder, { recursive: true, force: true });
		folder = undefined;
	});

	/** Runs a step whose Neovim is this shell script, with the result file's path in $output. */
	function step(script: string, timeoutMs = 10_000) {
		folder = mkdtempSync(join(tmpdir(), "castro-step-test-"));
		const neovim = join(folder, "nvim");
		writeFileSync(
			neovim,
			`#!/bin/sh\noutput=$(printf '%s' "$CASTRO_NEOVIM" | sed -n 's/.*"output":"\\([^"]*\\)".*/\\1/p')\n${script}\n`,
		);
		chmodSync(neovim, 0o755);
		return runNeovimStep({
			neovim,
			env: process.env,
			folders: { configHome: folder, plugins: folder, editorHome: folder },
			mode: "list-keys",
			timeoutMs,
			what: "Listing keys",
		});
	}

	it("returns the result the step wrote", async () => {
		await expect(step(`printf '["a","b"]' > "$output"`)).resolves.toEqual(["a", "b"]);
	});

	it("returns the result even when Neovim then exits with an error, as its teardown can", async () => {
		await expect(step(`printf 'null' > "$output"; exit 1`)).resolves.toBe(null);
	});

	it("fails with everything the program printed, the last of it included", async () => {
		const failed = step(
			"printf 'first\\n'; printf 'second\\n' >&2; i=0; while [ $i -lt 2000 ]; do printf 'x'; i=$((i+1)); done; printf '\\nlast\\n'; exit 1",
		);
		const { message } = await failed.then(
			() => ({ message: "it did not fail" }),
			(error: Error) => error,
		);
		// Both streams whole, though stderr's line falls wherever it arrived among stdout's.
		expect(message).toContain("second");
		expect(message.replace(/second\n?/, "").trimEnd()).toBe(
			`Listing keys failed (1):\nfirst\n${"x".repeat(2000)}\nlast`,
		);
	});

	it("fails when the program ends without writing the result", async () => {
		await expect(step("exit 0")).rejects.toThrow("Listing keys ended without its result");
	});

	// The program holds the output far longer than the step takes, so a busy Mac slowing the step down fails nothing.
	it("is not held up by a program it started that keeps its output open", { timeout: 30_000 }, async () => {
		const started = Date.now();
		const holding = 'sleep 60 & printf "%s" "$!" > "$(dirname "$0")/holding.pid"';
		await expect(step(`${holding}; printf 'started\\n'; exit 1`)).rejects.toThrow("Listing keys failed (1):\nstarted");
		expect(Date.now() - started).toBeLessThan(20_000);
	});

	it("says when it took too long", async () => {
		await expect(step("exec sleep 30", 300)).rejects.toThrow("Listing keys took longer than 0.3 s");
	});
});
