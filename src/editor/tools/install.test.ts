import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureTool } from "./install.ts";
import type { ArchiveFile, ArchiveTool, GoTool } from "./lockfile.ts";
import { toolFolderName } from "./lockfile.ts";

let root: string;
let toolsDir: string;

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "castro-tools-")));
	toolsDir = join(root, "tools");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const installer = () => ({ toolsDir, node: process.execPath });
const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

/** A program that prints its name, in a folder of its own, packed as a release would pack it. */
function release(format: ArchiveFile["format"]): Omit<ArchiveFile, "root"> & { root: string } {
	const build = join(root, "build", "tool-1.0");
	mkdirSync(build, { recursive: true });
	writeFileSync(join(build, "tool"), "#!/bin/sh\necho tool\n");
	const archive = join(root, `tool.${format}`);
	if (format === "tar.gz") spawnSync("/usr/bin/tar", ["-czf", archive, "-C", join(root, "build"), "tool-1.0"]);
	if (format === "zip") spawnSync("/usr/bin/zip", ["-qr", archive, "tool-1.0"], { cwd: join(root, "build") });
	if (format === "gz") writeFileSync(archive, gzipSync(readFileSync(join(build, "tool"))));
	return {
		url: pathToFileURL(archive).href,
		sha256: sha256(archive),
		format,
		root: format === "gz" ? "tool" : "tool-1.0",
	};
}

function archiveTool(file: ArchiveFile): ArchiveTool {
	return {
		source: "archive",
		version: "1.0",
		commands: { tool: { path: "tool" } },
		files: { "darwin-arm64": file, "darwin-x64": file },
	};
}

// Each install spawns tar, zip or unzip, which a busy machine running the other test levels can slow past vitest's
// default of five seconds.
describe("ensureTool", { timeout: 30_000 }, () => {
	for (const format of ["tar.gz", "zip", "gz"] as const) {
		it(`installs a tool from a ${format} release, its commands runnable`, async () => {
			const tool = archiveTool(release(format));
			const folder = await ensureTool(installer(), "tool", tool);
			expect(folder).toBe(join(toolsDir, toolFolderName("tool", tool)));
			expect(spawnSync(join(folder, "tool"), { encoding: "utf8" }).stdout).toBe("tool\n");
			expect(readdirSync(toolsDir)).toEqual([toolFolderName("tool", tool)]);
		});
	}

	it("makes every macOS program in a zip release executable, since zip keeps no permissions", async () => {
		const build = join(root, "build", "tool-1.0");
		mkdirSync(build, { recursive: true });
		writeFileSync(join(build, "tool"), "#!/bin/sh\necho tool\n");
		// A program the tool starts itself, as Roslyn starts its daemon: a copy of a real one, packed without its
		// executable permission, as NuGet packs it.
		writeFileSync(join(build, "helper"), readFileSync("/bin/echo"), { mode: 0o644 });
		writeFileSync(join(build, "notes.txt"), "not a program\n");
		const archive = join(root, "tool.zip");
		spawnSync("/usr/bin/zip", ["-qr", "-X", archive, "tool-1.0"], { cwd: join(root, "build") });
		const tool = archiveTool({
			url: pathToFileURL(archive).href,
			sha256: sha256(archive),
			format: "zip",
			root: "tool-1.0",
		});
		const folder = await ensureTool(installer(), "tool", tool);
		expect(statSync(join(folder, "helper")).mode & 0o111).toBe(0o111);
		expect(statSync(join(folder, "notes.txt")).mode & 0o111).toBe(0);
	});

	it("runs a Node tool's scripts as CommonJS, whatever package.json sits above its folder", async () => {
		const build = join(root, "build", "tool-1.0");
		mkdirSync(build, { recursive: true });
		writeFileSync(join(build, "server.js"), "console.log(typeof require);\n");
		const archive = join(root, "tool.tar.gz");
		spawnSync("/usr/bin/tar", ["-czf", archive, "-C", join(root, "build"), "tool-1.0"]);
		// The tools folder sits in a checkout of an ES module package, as Castro's own tests keep theirs.
		writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
		const tool: ArchiveTool = {
			...archiveTool({ url: pathToFileURL(archive).href, sha256: sha256(archive), format: "tar.gz", root: "tool-1.0" }),
			commands: { server: { path: "server.js", runtime: "node" } },
		};
		const folder = await ensureTool(installer(), "tool", tool);
		expect(spawnSync(process.execPath, [join(folder, "server.js")], { encoding: "utf8" }).stdout).toBe("function\n");
	});

	it("builds a Go tool with your go at its pinned version, without settings that skip go's checksum check", async () => {
		// A stand-in for go, which says how it was run and builds the program into GOBIN.
		const bin = join(root, "bin");
		mkdirSync(bin);
		writeFileSync(
			join(bin, "go"),
			`#!/bin/sh\necho "$@ GONOSUMDB=[$GONOSUMDB] GOFLAGS=[$GOFLAGS]" > "${join(root, "go-ran")}"\nprintf '#!/bin/sh\\necho dlv\\n' > "$GOBIN/dlv"\nchmod +x "$GOBIN/dlv"\n`,
			{ mode: 0o755 },
		);
		const tool: GoTool = {
			source: "go",
			version: "1.27.2",
			package: "github.com/go-delve/delve/cmd/dlv",
			commands: { dlv: { path: "dlv" } },
		};
		const path = process.env.PATH;
		const sums = process.env.GONOSUMDB;
		process.env.PATH = `${bin}:${path}`;
		process.env.GONOSUMDB = "github.com";
		try {
			const folder = await ensureTool(installer(), "delve", tool);
			expect(spawnSync(join(folder, "dlv"), { encoding: "utf8" }).stdout).toBe("dlv\n");
			expect(readFileSync(join(root, "go-ran"), "utf8")).toBe(
				"install github.com/go-delve/delve/cmd/dlv@v1.27.2 GONOSUMDB=[] GOFLAGS=[]\n",
			);
		} finally {
			process.env.PATH = path;
			if (sums === undefined) delete process.env.GONOSUMDB;
			else process.env.GONOSUMDB = sums;
		}
	});

	it("refuses a download that does not match its pinned hash, and installs nothing", async () => {
		const tool = archiveTool({ ...release("tar.gz"), sha256: "0".repeat(64) });
		await expect(ensureTool(installer(), "tool", tool)).rejects.toThrow(/has SHA-256 [0-9a-f]{64}, not the 0{64}/);
		expect(readdirSync(toolsDir)).toEqual([]);
	});

	it("refuses a release without a command the lockfile names", async () => {
		const tool = { ...archiveTool(release("tar.gz")), commands: { other: { path: "other" } } };
		await expect(ensureTool(installer(), "tool", tool)).rejects.toThrow("tool 1.0 has no other");
		expect(readdirSync(toolsDir)).toEqual([]);
	});

	it("installs a tool once when two ask for it at the same time, and keeps it", async () => {
		const tool = archiveTool(release("tar.gz"));
		const [first, second] = await Promise.all([
			ensureTool(installer(), "tool", tool),
			ensureTool(installer(), "tool", tool),
		]);
		expect(first).toBe(second);
		const installedAt = statSync(first as string).birthtimeMs;
		await ensureTool(installer(), "tool", tool);
		expect(statSync(first as string).birthtimeMs).toBe(installedAt);
		expect(readdirSync(toolsDir)).toEqual([toolFolderName("tool", tool)]);
	});

	it("puts a tool locked again with other files at the same version in a folder of its own", async () => {
		const first = archiveTool(release("tar.gz"));
		const second = archiveTool(release("gz"));
		expect(toolFolderName("tool", first)).not.toBe(toolFolderName("tool", second));
		await ensureTool(installer(), "tool", first);
		await ensureTool(installer(), "tool", second);
		expect(existsSync(join(toolsDir, toolFolderName("tool", first)))).toBe(true);
		expect(existsSync(join(toolsDir, toolFolderName("tool", second)))).toBe(true);
	});

	it("lays the files of Castro's package an overlay names over the tool, in a folder for each version of them", async () => {
		const configHome = join(root, "castro");
		mkdirSync(join(configHome, "debugger", "meteor"), { recursive: true });
		writeFileSync(join(configHome, "debugger", "meteor", "tool"), "#!/bin/sh\necho patched\n");
		writeFileSync(join(configHome, "debugger", "meteor", "Extra.dll"), "extra");
		const tool = { ...archiveTool(release("tar.gz")), overlay: "debugger/meteor" };
		await expect(ensureTool(installer(), "tool", tool)).rejects.toThrow("tool needs the files of Castro's package");

		const folder = await ensureTool({ ...installer(), configHome }, "tool", tool);
		const base = join(toolsDir, toolFolderName("tool", tool));
		expect(folder.startsWith(`${base}+`)).toBe(true);
		expect(readFileSync(join(folder, "tool"), "utf8")).toContain("patched");
		expect(readFileSync(join(folder, "Extra.dll"), "utf8")).toBe("extra");
		expect(readFileSync(join(base, "tool"), "utf8")).toContain("echo tool");

		writeFileSync(join(configHome, "debugger", "meteor", "Extra.dll"), "extra, built again");
		const next = await ensureTool({ ...installer(), configHome }, "tool", tool);
		expect(next).not.toBe(folder);
		expect(readFileSync(join(next, "Extra.dll"), "utf8")).toBe("extra, built again");
	});
});
