import { describe, expect, it } from "vitest";
import { runNeovim } from "./plugins.ts";

// A shell stands in for Neovim: runNeovim only runs a program and reports how it ended.
describe("running Castro's Neovim for a step", () => {
	it("fails with everything the program printed, the last of it included", async () => {
		const script =
			"printf 'first\\n'; printf 'second\\n' >&2; i=0; while [ $i -lt 2000 ]; do printf 'x'; i=$((i+1)); done; printf '\\nlast\\n'; exit 1";
		const failed = runNeovim("/bin/sh", process.env, { args: ["-c", script], timeoutMs: 10_000, what: "Listing keys" });
		await expect(failed).rejects.toThrow(/^Listing keys failed \(1\):\n[\s\S]*first[\s\S]*second[\s\S]*\nlast$/);
	});

	it("is not held up by a program it started that keeps its output open", async () => {
		const started = Date.now();
		const failed = runNeovim("/bin/sh", process.env, {
			args: ["-c", "sleep 5 & printf 'started\\n'; exit 1"],
			timeoutMs: 10_000,
			what: "Compiling parsers",
		});
		await expect(failed).rejects.toThrow("Compiling parsers failed (1):\nstarted");
		expect(Date.now() - started).toBeLessThan(4_000);
	});

	it("says when it took too long", async () => {
		const failed = runNeovim("/bin/sh", process.env, {
			args: ["-c", "exec sleep 30"],
			timeoutMs: 300,
			what: "Installing",
		});
		await expect(failed).rejects.toThrow("Installing took longer than 0.3 s");
	});
});
