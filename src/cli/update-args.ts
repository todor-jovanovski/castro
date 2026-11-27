// castro update keeps the shape of pi's `update` command, with Castro in place of pi (docs/SPEC.md, "Carried over
// from pi"): the same targets and options, plus --from for a local build. What concerns packages and model catalogs
// is handed to pi's own command line.

export type UpdateTarget =
	| { type: "self" }
	| { type: "all" }
	| { type: "extensions"; source?: string }
	| { type: "models" }
	/** `castro update pi`, which only explains that pi comes with Castro. */
	| { type: "pi" };

export interface UpdateArgs {
	target: UpdateTarget;
	/** No target was given, so packages are skipped and pi's note says how to include them. */
	defaulted: boolean;
	from?: string;
	force: boolean;
	/** pi's --approve and --no-approve, passed on as they were given. */
	trustArgs: string[];
	help: boolean;
	error?: string;
}

export function parseUpdateArgs(args: readonly string[]): UpdateArgs {
	let selfFlag = false;
	let extensionsFlag = false;
	let modelsFlag = false;
	let allFlag = false;
	let force = false;
	let help = false;
	let extension: string | undefined;
	let from: string | undefined;
	let source: string | undefined;
	const trustArgs: string[] = [];
	const errors: string[] = [];

	for (let index = 0; index < args.length; index++) {
		const arg = args[index] ?? "";
		const takeValue = () => {
			const value = args[index + 1];
			if (!value || value.startsWith("-")) {
				errors.push(`${arg} needs a value`);
				return undefined;
			}
			index++;
			return value;
		};
		switch (arg) {
			case "-h":
			case "--help":
				help = true;
				break;
			case "--self":
				selfFlag = true;
				break;
			case "--extensions":
				extensionsFlag = true;
				break;
			case "--models":
				modelsFlag = true;
				break;
			case "--all":
				allFlag = true;
				break;
			case "--force":
				force = true;
				break;
			case "-a":
			case "--approve":
			case "-na":
			case "--no-approve":
				trustArgs.push(arg);
				break;
			case "--extension":
				if (extension !== undefined) errors.push("--extension can only be given once");
				extension = takeValue() ?? extension;
				break;
			case "--from":
				if (from !== undefined) errors.push("--from can only be given once");
				from = takeValue() ?? from;
				break;
			default:
				if (arg.startsWith("-")) errors.push(`Unknown option ${arg}`);
				else if (source === undefined) source = arg;
				else errors.push(`Unexpected argument ${arg}`);
		}
	}

	let target: UpdateTarget;
	let defaulted = false;
	if (modelsFlag) {
		if (selfFlag || extensionsFlag || allFlag || extension || source || from) {
			errors.push("--models cannot be combined with other targets, a source or --from");
		}
		target = { type: "models" };
	} else if (extension !== undefined) {
		if (selfFlag || extensionsFlag || allFlag || source || from) {
			errors.push("--extension cannot be combined with --self, --extensions, --all, a source or --from");
		}
		target = { type: "extensions", source: extension };
	} else if (source === "pi") {
		if (selfFlag || extensionsFlag || allFlag || from) errors.push("castro update pi takes no other target or --from");
		target = { type: "pi" };
	} else if (source !== undefined && source !== "self") {
		if (selfFlag || extensionsFlag || allFlag || from) {
			errors.push("A package source cannot be combined with --self, --extensions, --all or --from");
		}
		target = { type: "extensions", source };
	} else if (allFlag) {
		if (selfFlag || extensionsFlag) errors.push("--all cannot be combined with --self or --extensions");
		target = { type: "all" };
	} else if (extensionsFlag && (selfFlag || source === "self")) {
		target = { type: "all" };
	} else if (extensionsFlag) {
		if (from)
			errors.push("--extensions cannot be combined with --from; use --all to install a build and update packages");
		target = { type: "extensions" };
	} else {
		target = { type: "self" };
		defaulted = !selfFlag && source === undefined;
	}
	if (force && target.type !== "self" && target.type !== "all") errors.push("--force applies to Castro itself");

	return { target, defaulted, from, force, trustArgs, help, error: errors[0] };
}

export function includesCastro(target: UpdateTarget): boolean {
	return target.type === "self" || target.type === "all";
}

/** pi's command line for the package and model catalog part of an update, if there is one. */
export function piUpdateArgs(update: UpdateArgs): string[] | undefined {
	const { target, trustArgs } = update;
	switch (target.type) {
		case "all":
			return ["update", "--extensions", ...trustArgs];
		case "extensions":
			return target.source
				? ["update", "--extension", target.source, ...trustArgs]
				: ["update", "--extensions", ...trustArgs];
		case "models":
			return ["update", "--models", ...trustArgs];
		default:
			return undefined;
	}
}
