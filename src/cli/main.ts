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
	case "doctor": {
		const { runDoctor } = await import("./doctor.ts");
		await runDoctor(args.slice(1));
		break;
	}
	case "sessions": {
		const { runSessions } = await import("./sessions.ts");
		await runSessions(args.slice(1));
		break;
	}
	case "history": {
		const { runHistory } = await import("./history.ts");
		await runHistory(args.slice(1));
		break;
	}
	case "idea": {
		const { runIdea } = await import("./idea.ts");
		await runIdea(args.slice(1));
		break;
	}
	case "current-step": {
		prepareForPi();
		const { runCurrentStep } = await import("./current-step.ts");
		await runCurrentStep();
		break;
	}
	case "pi":
		if (startsNewInteractiveSession(args) && process.stdin.isTTY && process.stdout.isTTY) {
			await offerImport();
		}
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
	await linkSearchTools();
	prepareForPi();
	const { runPi } = await import("../agent/run-pi.ts");
	await runPi(piArgs);
}

/** Links pi's ripgrep and fd to Castro's own before pi looks for them; one that fails leaves pi to find them as it would. */
async function linkSearchTools(): Promise<void> {
	const { linkThisVersionsSearchTools } = await import("../setup/search-tools.ts");
	const { log } = await import("../log.ts");
	try {
		const finding = linkThisVersionsSearchTools();
		if (finding && (finding.fixed || !finding.ok)) log("agent", finding.message);
	} catch (error) {
		log("agent", `linking pi's ripgrep and fd failed: ${(error as Error).message}`);
	}
}
