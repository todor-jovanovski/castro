// .NET launch profiles, from a project's Properties/launchSettings.json: each Project profile runs as dotnet run does
// with it, and each Executable profile runs its program; IIS Express and Docker profiles are left out, since neither
// runs on a Mac outside Visual Studio, and so are a MAUI app's, which are Visual Studio's on Windows: the app runs on
// phones instead (sources/maui.ts).
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative } from "node:path";
import { shellLine, shellQuote } from "../../shell-quote.ts";
import { type Found, firstLine, found, type Readiness, type RunConfiguration, shown } from "../configuration.ts";
import { parseJsonc } from "../jsonc.ts";

const PROJECT_EXTENSIONS = new Set([".csproj", ".fsproj", ".vbproj"]);

interface Profile {
	commandName?: string;
	commandLineArgs?: string;
	workingDirectory?: string;
	executablePath?: string;
	environmentVariables?: Record<string, unknown>;
	applicationUrl?: string;
}

/** The run configurations of one launchSettings.json. */
export function launchSettingsConfigurations(root: string, file: string, text: string): Found {
	const projectDir = dirname(dirname(file));
	const project = projectFile(projectDir);
	if (!project || isMauiApp(project)) return found();
	let settings: { profiles?: Record<string, Profile> };
	try {
		settings = parseJsonc(text) as typeof settings;
	} catch (error) {
		return found({ problems: [`${shown(root, file)} could not be read: ${firstLine(error)}`] });
	}
	const projectName = basename(project, extname(project));
	const configurations: RunConfiguration[] = [];
	const problems: string[] = [];
	for (const [profileName, profile] of Object.entries(settings.profiles ?? {})) {
		if (!profile || typeof profile !== "object") continue;
		const name = `dotnet:${projectName}/${profileName}`;
		const env = stringValues(profile.environmentVariables);
		const ready = applicationReadiness(profile.applicationUrl);
		if (profile.commandName === "Project") {
			const cwd = workingDirectory(projectDir, profile.workingDirectory);
			if (!cwd) {
				problems.push(`${name} is left out: its workingDirectory uses MSBuild properties, which Castro cannot resolve`);
				continue;
			}
			const command = shellLine([
				"dotnet",
				"run",
				"--project",
				relative(cwd, project) || basename(project),
				"--launch-profile",
				profileName,
			]);
			configurations.push({ name, source: shown(root, file), command, cwd, env, after: [], ...ready });
		} else if (profile.commandName === "Executable" && profile.executablePath) {
			const cwd = workingDirectory(projectDir, profile.workingDirectory);
			if (!cwd || /\$\(|%\w+%/.test(profile.executablePath)) {
				problems.push(
					`${name} is left out: it uses MSBuild properties or Windows variables, which Castro cannot resolve`,
				);
				continue;
			}
			const program = isAbsolute(profile.executablePath)
				? profile.executablePath
				: join(projectDir, profile.executablePath);
			const args = profile.commandLineArgs?.trim();
			const command = args ? `${shellQuote(program)} ${args}` : shellQuote(program);
			configurations.push({ name, source: shown(root, file), command, cwd, env, after: [], ...ready });
		}
	}
	return found({ configurations, problems });
}

function isMauiApp(project: string): boolean {
	try {
		return /<UseMaui>\s*true\s*<\/UseMaui>/i.test(readFileSync(project, "utf8"));
	} catch {
		return false;
	}
}

/** The project file beside a Properties folder, if there is exactly one. */
function projectFile(dir: string): string | undefined {
	let entries: string[];
	try {
		entries = readdirSync(dir);
	} catch {
		return undefined;
	}
	const projects = entries.filter((entry) => PROJECT_EXTENSIONS.has(extname(entry)));
	return projects.length === 1 ? join(dir, projects[0] as string) : undefined;
}

/** A profile's working folder: its own, relative to the project, or else the project's; undefined if unresolvable. */
function workingDirectory(projectDir: string, own: string | undefined): string | undefined {
	if (!own?.trim()) return projectDir;
	if (/\$\(|%\w+%/.test(own)) return undefined;
	return isAbsolute(own) ? own : join(projectDir, own);
}

/** The address a profile serves at, http before https, which answers once the app is ready. */
function applicationReadiness(urls: string | undefined): { ready?: Readiness } {
	const all = (urls ?? "")
		.split(";")
		.map((url) => url.trim())
		.filter((url) => /^https?:\/\//.test(url))
		.map((url) => url.replace(/\/\/(\*|\+|0\.0\.0\.0|\[::\])(?=[:/]|$)/, "//localhost"));
	const url = all.find((one) => one.startsWith("http:")) ?? all[0];
	return url ? { ready: { url } } : {};
}

function stringValues(values: Record<string, unknown> | undefined): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [name, value] of Object.entries(values ?? {})) {
		if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") env[name] = String(value);
	}
	return env;
}
