import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	folderKey,
	folderPath,
	foldersAround,
	listInEffect,
	listsNaming,
	renamedInLists,
	withList,
	withoutInLists,
} from "./lists.ts";

const home = realpathSync(mkdtempSync(join(tmpdir(), "castro-lists-")));
const work = join(home, "projects", "work");
const client = join(work, "client-x");
mkdirSync(client, { recursive: true });

const lists = {
	default: ["anthropic"],
	folders: [
		{ folder: "~/projects/work", accounts: ["work-claude", "work-openai"] },
		{ folder: "~/projects/work/client-x", accounts: ["client"] },
	],
};

describe("account lists", () => {
	it("are the nearest folder's around a project's main checkout, else the default one", () => {
		expect(listInEffect(lists, join(work, "shop"), home)).toEqual({
			folder: "~/projects/work",
			accounts: ["work-claude", "work-openai"],
		});
		expect(listInEffect(lists, client, home)).toEqual({ folder: "~/projects/work/client-x", accounts: ["client"] });
		expect(listInEffect(lists, join(home, "projects", "castro"), home)).toEqual({ accounts: ["anthropic"] });
		// A folder whose name only starts like a listed one's is not inside it.
		expect(listInEffect(lists, join(home, "projects", "workshop"), home)).toEqual({ accounts: ["anthropic"] });
	});

	it("write folders from the home folder, and read them back as they are on disk", () => {
		expect(folderKey(work, home)).toBe("~/projects/work");
		expect(folderKey(home, home)).toBe("~");
		expect(folderKey("/opt/code", home)).toBe("/opt/code");
		expect(folderPath("~/projects/work", home)).toBe(work);
		expect(folderPath("~", home)).toBe(home);
	});

	it("offer a project's checkout and the folders around it, up to the home folder", () => {
		expect(foldersAround(join(client, "app"), home)).toEqual([
			join(client, "app"),
			client,
			work,
			join(home, "projects"),
		]);
		expect(foldersAround("/opt/code/shop", home)).toEqual(["/opt/code/shop"]);
		expect(foldersAround(home, home)).toEqual([]);
	});

	it("follow an account's rename and log out, and tell which lists name it", () => {
		const renamed = renamedInLists(lists, "work-claude", "claude-team");
		expect(renamed.folders[0]?.accounts).toEqual(["claude-team", "work-openai"]);
		expect(listsNaming(renamed, "claude-team")).toEqual(["~/projects/work"]);
		const without = withoutInLists(withList(lists, undefined, ["anthropic", "client"]), "client");
		expect(without.default).toEqual(["anthropic"]);
		expect(without.folders[1]?.accounts).toEqual([]);
		expect(withList(lists, "~/projects/castro", ["anthropic"]).folders.at(-1)).toEqual({
			folder: "~/projects/castro",
			accounts: ["anthropic"],
		});
	});
});
