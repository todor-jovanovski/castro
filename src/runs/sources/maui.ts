// .NET apps for phones (docs/phase-4-plan.md's step 5): a project that builds an app, whose target frameworks include
// -android or -ios, as a MAUI app's do, gets a run configuration for each, dotnet:App/android and dotnet:App/ios,
// which castro __phone-run builds, installs, starts and follows on the device the run file names, or else the one
// running. Target frameworks set through properties, such as Directory.Build.props's, are followed, whatever their
// conditions, so a project that builds for a phone on any machine is offered on this one.
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join, relative } from "node:path";
import { shellLine } from "../../shell-quote.ts";
import { type Found, found, type PhoneRun, type RunConfiguration, shown } from "../configuration.ts";

/** The command line of a phone app's run. */
export function phoneRunCommand(phone: PhoneRun): string {
	return shellLine([
		"castro",
		"__phone-run",
		phone.platform,
		"--project",
		phone.project,
		"--framework",
		phone.framework,
		...(phone.device ? ["--device", phone.device] : []),
	]);
}

/** The log line a phone app's run prints once the app runs, which makes it ready. */
export const PHONE_READY = "^\\[castro\\] .* runs on ";

/** The phone run configurations of one project file. */
export function mauiConfigurations(root: string, file: string, text: string): Found {
	const properties = propertiesOf(file, text, root);
	if (!/^(Exe|WinExe)$/i.test(lastValue(properties, "OutputType") ?? "")) return found();
	const frameworks = new Set(
		[...(properties.get("TargetFrameworks") ?? []), ...(properties.get("TargetFramework") ?? [])]
			.flatMap((value) => resolve(value, properties).split(";"))
			.map((framework) => framework.trim())
			.filter((framework) => /^net\d+\.\d+-(android|ios)/.test(framework)),
	);
	const projectName = basename(file, extname(file));
	const cwd = dirname(file);
	const configurations: RunConfiguration[] = [];
	for (const platform of ["android", "ios"] as const) {
		const framework = newest([...frameworks].filter((each) => each.includes(`-${platform}`)));
		if (!framework) continue;
		const phone: PhoneRun = { platform, project: basename(file), framework };
		configurations.push({
			name: `dotnet:${projectName}/${platform}`,
			source: shown(root, file),
			command: phoneRunCommand(phone),
			cwd,
			env: {},
			after: [],
			ready: { log: PHONE_READY },
			phone,
		});
	}
	return found({ configurations });
}

/** The framework with the newest .NET among several for one platform, as net10.0-android over net9.0-android. */
function newest(frameworks: string[]): string | undefined {
	const version = (framework: string) => Number(/^net(\d+)\.(\d+)/.exec(framework)?.slice(1).join(".") ?? 0);
	return frameworks.sort((a, b) => version(b) - version(a))[0];
}

/** Every value each property is given, in the project and in the Directory.Build.props files above it. */
function propertiesOf(file: string, text: string, root: string): Map<string, string[]> {
	const properties = new Map<string, string[]>();
	const texts = [...buildProps(dirname(file), root), text];
	for (const each of texts) {
		for (const group of each.matchAll(/<PropertyGroup\b[^>]*>([\s\S]*?)<\/PropertyGroup>/g)) {
			for (const match of (group[1] ?? "").matchAll(/<(\w+)\b[^>]*>([^<]*)<\/\1>/g)) {
				const name = match[1] as string;
				properties.set(name, [...(properties.get(name) ?? []), (match[2] as string).trim()]);
			}
		}
	}
	return properties;
}

/** The Directory.Build.props files MSBuild imports for a project: the nearest above it, and those it imports above. */
function buildProps(dir: string, root: string): string[] {
	const texts: string[] = [];
	let current = dir;
	for (;;) {
		const props = join(current, "Directory.Build.props");
		if (existsSync(props)) {
			try {
				texts.unshift(readFileSync(props, "utf8"));
			} catch {
				// Unreadable: its properties are unknown.
			}
		}
		if (current === root || relative(root, current).startsWith("..")) break;
		const parent = dirname(current);
		if (parent === current) break;
		current = parent;
	}
	return texts;
}

function lastValue(properties: Map<string, string[]>, name: string): string | undefined {
	return properties.get(name)?.at(-1);
}

/** A value with the properties it names put in: every value each is given, joined as a list. */
function resolve(value: string, properties: Map<string, string[]>, depth = 0): string {
	if (depth > 8) return value;
	return value.replace(/\$\((\w+)\)/g, (_whole, name: string) =>
		(properties.get(name) ?? [])
			.filter((each) => !each.includes(`$(${name})`) || depth < 1)
			.map((each) => resolve(each.replaceAll(`$(${name})`, ""), properties, depth + 1))
			.join(";"),
	);
}
