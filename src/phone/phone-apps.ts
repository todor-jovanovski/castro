// Whether a project has a phone app, which decides whether the agent's ui tool offers phones
// (docs/phase-4-plan.md's step 5): an Android manifest, an Xcode project, or a MAUI project's iOS folder, among the files
// git does not ignore.
import { spawnSync } from "node:child_process";
import { withoutRepositoryVariables } from "../editor/workspace.ts";

const PHONE_FILES = [
	":(glob)**/AndroidManifest.xml",
	":(glob)**/*.xcodeproj/project.pbxproj",
	":(glob)**/Platforms/iOS/Info.plist",
	":(glob)**/Platforms/Android/MainActivity.cs",
];

export function hasPhoneApp(root: string): boolean {
	const listed = spawnSync(
		"git",
		["-C", root, "ls-files", "--cached", "--others", "--exclude-standard", "--", ...PHONE_FILES],
		{ encoding: "utf8", env: withoutRepositoryVariables(process.env), timeout: 10_000 },
	);
	if (listed.status !== 0) return false;
	return listed.stdout.split("\n").some((file) => file.trim() !== "" && !file.split("/").includes("node_modules"));
}
