// The castro command. It loads pi only for command lines that need it, so Castro's own commands start fast.
import { prepareForPi } from "../agent/environment.ts";
import { routeCommand } from "./route.ts";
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
	case "pi":
		await startPi(args);
		break;
}

async function startPi(piArgs: string[]): Promise<void> {
	prepareForPi();
	const { runPi } = await import("../agent/run-pi.ts");
	await runPi(piArgs);
}
