// castro idea [--general] [<text>]: notes an idea for the project of the folder it runs in, or with --general for no
// project, in ~/.castro/ideas, without going through a model. Without text it opens a new idea in an editor, for a
// longer one.
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { CastermApi, castermPlace } from "../casterm/api.ts";
import { log } from "../log.ts";
import { addIdea, blankIdea, findIdea, generalIdeasDir, ideaFile, ideasDir, splitIdea } from "../tasks/ideas.ts";
import { ensureProjectDir, folderOnly, type Workspace, workspaceOf } from "../workspace.ts";

const USAGE = `Usage: castro idea [--general] [<text>]
Notes an idea for the project of the folder you are in, or with --general for no project, kept in ~/.castro/ideas.
Without text, it opens a new idea in Casterm's editor, or elsewhere in your $EDITOR, for a longer one.`;

export async function runIdea(args: string[]): Promise<void> {
	if (args.includes("--help") || args.includes("-h")) {
		console.log(USAGE);
		return;
	}
	const general = args.includes("--general");
	const words = args.filter((arg) => arg !== "--general");
	const unknown = words.find((word) => word.startsWith("--") && word !== "--");
	if (unknown) {
		console.error(`castro idea: unknown option ${unknown}\n${USAGE}`);
		process.exitCode = 2;
		return;
	}
	const cwd = process.cwd();
	let workspace: Workspace;
	try {
		workspace = workspaceOf(cwd);
	} catch {
		workspace = folderOnly(cwd);
	}
	const dir = general ? generalIdeasDir() : ideasDir(ensureProjectDir(workspace));
	const text = words
		.filter((word) => word !== "--")
		.join(" ")
		.trim();
	if (text) {
		const idea = await addIdea(dir, general, splitIdea(text));
		log("tasks", `castro idea added the idea ${idea.id}`);
		console.log(`Added the idea "${idea.title}"${general ? " to the general ones" : ""}.`);
		return;
	}
	await writeInEditor(dir, general, workspace);
}

/** Opens a new idea for you to write: in Casterm's editor beside this pane, or elsewhere in your $EDITOR, here. */
async function writeInEditor(dir: string, general: boolean, workspace: Workspace): Promise<void> {
	const idea = await blankIdea(dir, general);
	const file = ideaFile(idea);
	const casterm = castermPlace();
	if (casterm) {
		await new CastermApi(casterm.socket).open(file, casterm.pane);
		console.log(
			`Write the idea in the editor: its title on the line with #, then its text below. It is kept in ${file}.`,
		);
		return;
	}
	const editor = process.env.VISUAL || process.env.EDITOR || "nano";
	// Through a shell, as git runs it, since it may come with arguments.
	const { status } = spawnSync("/bin/sh", ["-c", `${editor} "$1"`, "sh", file], { stdio: "inherit" });
	const written = findIdea(general ? undefined : workspace.projectDir, idea.id);
	if (written?.title || written?.text) {
		console.log(`Added the idea "${written.title || written.text.split("\n")[0]}".`);
		return;
	}
	rmSync(file, { force: true });
	if (status === 0) console.log("The idea was left empty, so it is not kept.");
	else {
		console.error(`castro idea: ${editor} did not run; name your editor in EDITOR, or give the idea as text`);
		process.exitCode = 1;
	}
}
