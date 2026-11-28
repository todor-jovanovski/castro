// The castro command. It loads pi only for command lines that need it, so Castro's own commands start fast.
import { callersEnvironment, prepareForPi } from "../agent/environment.ts";
import { routeCommand, startsNewInteractiveSession } from "./route.ts";
import { versionReport } from "./version.ts";

const args = process.argv.slice(2);

switch (routeCommand(args)) {
	case "version":
		console.log(versionReport());
		break;
	case "update": {
		const { runUpdate } = await import("./update.ts");
		const piArgs = await runUpdate(args.slice(1));
		if (piArgs) await startPi(piArgs);
		break;
	}
	case "rollback": {
		const { runRollback } = await import("./update.ts");
		await runRollback(args.slice(1));
		break;
	}
	case "import": {
		prepareForPi();
		const { runImport } = await import("./import.ts");
		await runImport(args.slice(1));
		break;
	}
	case "editor": {
		const { runEditor } = await import("./editor.ts");
		await runEditor(args.slice(1));
		break;
	}
	case "doctor": {
		const { runDoctor } = await import("./doctor.ts");
		await runDoctor(args.slice(1));
		break;
	}
	case "editor-step": {
		const { runEditorStep } = await import("./editor-step.ts");
		await runEditorStep(args.slice(1));
		break;
	}
	case "herdr-step": {
		const { runHerdrStep } = await import("./herdr-step.ts");
		await runHerdrStep(args.slice(1));
		break;
	}
	case "pi":
		if (startsNewInteractiveSession(args) && process.stdin.isTTY && process.stdout.isTTY) await offerImport();
		await startPi(args);
		break;
}

/** The offer to import that is due, if any; the check reads one small file, and only an offer loads more. */
async function offerImport(): Promise<void> {
	const { dueOffer, piAgentDir } = await import("../setup/import/offers.ts");
	const offer = dueOffer(process.cwd(), piAgentDir(callersEnvironment(process.env)));
	if (!offer) return;
	prepareForPi();
	const { offerImport } = await import("./import.ts");
	await offerImport(offer);
}

async function startPi(piArgs: string[]): Promise<void> {
	prepareForPi();
	const { runPi } = await import("../agent/run-pi.ts");
	await runPi(piArgs);
}
