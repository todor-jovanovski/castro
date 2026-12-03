import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installLayout } from "./install-layout.ts";
import {
	installedNodeMajors,
	packageFolderMajor,
	packageFolderSuffix,
	prunePackageFolders,
} from "./package-folders.ts";

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "castro-package-folders-"));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("package folders per Node major version", () => {
	it("keep pi's names on Node 24 and add the major version on another", () => {
		expect(packageFolderSuffix(24)).toBe("");
		expect(packageFolderSuffix(26)).toBe("-node26");
		expect(packageFolderMajor("npm")).toBe(24);
		expect(packageFolderMajor("git")).toBe(24);
		expect(packageFolderMajor("npm-node26")).toBe(26);
		expect(packageFolderMajor("git-node28")).toBe(28);
		for (const other of ["sessions", "npm-cache", "npm-node", "tmp", "node26"])
			expect(packageFolderMajor(other)).toBe(undefined);
	});

	it("are removed for the major versions not given, and nothing else is", () => {
		for (const folder of ["npm", "git-node26", "npm-node22", "npm-node22-extra", "settings"]) {
			mkdirSync(join(root, folder));
		}
		expect(prunePackageFolders(root, new Set([26])).sort()).toEqual(["npm", "npm-node22"]);
		expect(readdirSync(root).sort()).toEqual(["git-node26", "npm-node22-extra", "settings"]);
		expect(prunePackageFolders(join(root, "missing"), new Set([26]))).toEqual([]);
	});

	it("tell the major versions installed versions run on from the Node each links to, or nothing when one cannot be told", () => {
		const layout = installLayout(root);
		expect(installedNodeMajors(layout)).toBe(undefined);
		for (const [build, node] of [
			["0.1.0", "24.23.0-darwin-arm64"],
			["0.2.0", "26.14.0-darwin-arm64"],
			["0.2.1", "26.15.0-darwin-arm64"],
		] as const) {
			mkdirSync(join(layout.versionsDir, build), { recursive: true });
			symlinkSync(join("..", "..", "node", node), join(layout.versionsDir, build, "node"));
		}
		expect(installedNodeMajors(layout)).toEqual(new Set([24, 26]));
		mkdirSync(join(layout.versionsDir, "0.3.0"));
		expect(installedNodeMajors(layout)).toBe(undefined);
	});
});
