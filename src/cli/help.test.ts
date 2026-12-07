import { describe, expect, it } from "vitest";
import { castroHelp } from "./help.ts";

// The Commands section of pi's help as it was when this test was written, as pi prints it under the name castro.
const piHelp = `castro - AI coding assistant with read, bash, edit, write tools

Commands:
  castro install <source> [-l]     Install extension source and add to settings
  castro update [source|self|pi]   Update pi, extensions, or model catalogs
  castro list                      List installed extensions from settings
  castro <command> --help          Show help for install/remove/uninstall/update/list/config/auth/mcp

Options:`;

describe("castroHelp", () => {
	it("puts Castro's update and rollback where pi's update was, aligned with pi's commands", () => {
		const help = castroHelp(piHelp);
		expect(help).toContain(
			"  castro update [source|self]      Update Castro, extensions, or model catalogs (--from <folder> installs a local build)\n" +
				"  castro rollback                  Return to the version of Castro that was current before the last update or rollback\n" +
				"  castro import [--list|--yes]     Bring over what you choose from your pi and Claude Code setups\n" +
				"  castro editor [<file>[:line]]    Open the editor on this workspace's editor server, starting it if needed, with a file open at its line\n" +
				"  castro sessions [--list]         Every open session, those waiting for you first, and every open task: go to a session, stop or message it, or start an agent on a task\n" +
				"  castro history [--all] <words>   Search what this project's sessions said and ran, or with --all every project's, and how to resume each\n" +
				"  castro idea [--general] [<text>] Note an idea for this project, or for none; without text, write it in the editor\n" +
				"  castro keys [--list|--remove]    Write Castro's keymap, with your changes in ~/.castro/keymap.toml, into every tool\n" +
				"  castro doctor                    Check where Castro reaches into other tools, such as its herdr plugin, and fix what drifted",
		);
		expect(help).not.toContain("Update pi,");
		expect(help).toContain(
			"Show help for install/remove/uninstall/update/rollback/import/editor/sessions/history/idea/keys/doctor/list/config/auth/mcp",
		);
		expect(help).toContain("  castro list                      List installed extensions");
	});

	it("leaves anything else alone", () => {
		expect(castroHelp("Usage: castro update --help")).toBeUndefined();
	});
});
