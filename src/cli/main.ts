// The castro command. It loads pi only for command lines that pi handles, so Castro's own commands start fast.
import { prepareForPi } from "../agent/environment.ts";
import { castroVersion, piVersion } from "../build-info.ts";
import { routeCommand } from "./route.ts";

const args = process.argv.slice(2);

switch (routeCommand(args)) {
	case "version":
		console.log(`castro ${castroVersion}\npi ${piVersion}`);
		break;
	case "pi": {
		prepareForPi();
		const { runPi } = await import("../agent/run-pi.ts");
		await runPi(args);
		break;
	}
}
