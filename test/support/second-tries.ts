// A vitest reporter for CI, where a test that fails runs once more (ADR-0029): prints why the first try of a test that
// passed on its second failed, which vitest's own reporters leave out, so what makes it fail now and then can be fixed.
import { relative } from "node:path";
import type { Reporter, TestCase } from "vitest/node";
import { repoDir } from "../../build/paths.ts";

export default class SecondTries implements Reporter {
	onTestCaseResult(test: TestCase): void {
		if (!test.diagnostic()?.flaky) return;
		console.log(`\nPassed on its second try: ${test.module.relativeModuleId} > ${test.fullName}`);
		for (const error of test.result().errors ?? []) {
			const frame = error.stacks?.[0];
			const at = frame ? `\n  at ${relative(repoDir, frame.file)}:${frame.line}:${frame.column}` : "";
			console.log(`The first failed with ${error.name}: ${error.message}${at}${error.diff ? `\n${error.diff}` : ""}`);
		}
	}
}
