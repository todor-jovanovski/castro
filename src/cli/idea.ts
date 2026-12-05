// castro idea [--general] [<text>]: notes an idea for the project of the folder it runs in, or with --general for no
// project, in ~/.castro/ideas, without going through a model. Without text it opens a new idea in the workspace's
// editor, for a longer one: in herdr in that herdr workspace's editor, and elsewhere in this terminal.
import { rmSync } from "node:fs";
import { thisCastroRuntime } from "../editor/runtime.ts";
import { ensureProjectDir, folderOnly, type Workspace, workspaceOf } from "../editor/workspace.ts";
import { HerdrApi } from "../herdr/api.ts";
import { showEditor } from "../herdr/editor-pane.ts";
import { herdrPlace } from "../herdr/place.ts";
import { log } from "../log.ts";
import { PROCESS_TITLE, recordRunningVersion } from "../setup/running.ts";
import { addIdea, blankIdea, findIdea, generalIdeasDir, ideaFile, ideasDir, splitIdea } from "../tasks/ideas.ts";

const USAGE = `Usage: castro idea [--general] [<text>]
Notes an idea for the project of the folder you are in, or with --general for no project, kept in ~/.castro/ideas.
Without text, it opens a new idea in the workspace's editor, for a longer one.`;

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

/** Opens a new idea in the editor for you to write. */
async function writeInEditor(dir: string, general: boolean, workspace: Workspace): Promise<void> {
	process.title = PROCESS_TITLE;
	recordRunningVersion();
	const idea = await blankIdea(dir, general);
	const file = ideaFile(idea);
	const place = await herdrPlace();
	if (place) {
		await showEditor({
			api: new HerdrApi(place.session),
			context: { workspace_id: place.workspace, focused_pane_id: place.pane, focused_pane_cwd: workspace.root },
			runtime: thisCastroRuntime(),
			beside: false,
			open: { target: { path: file, line: 5 }, kind: "text" },
		});
		console.log(
			`Write the idea in the editor: its title on the line with #, then its text below. It is kept in ${file}.`,
		);
		return;
	}
	const { runEditor } = await import("./editor.ts");
	await runEditor([`${file}:5`]);
	const written = findIdea(general ? undefined : workspace.projectDir, idea.id);
	if (written?.title || written?.text) console.log(`Added the idea "${written.title || written.text.split("\n")[0]}".`);
	else {
		rmSync(file, { force: true });
		console.log("The idea was left empty, so it is not kept.");
	}
}
