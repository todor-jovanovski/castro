// npm run install-build, after npm run build: installs the built package as a new version of your castro. It installs
// from a copy taken under the build lock, since another build, such as the tests' or the pre-commit hook's, replaces
// dist/castro whenever it runs.
import { spawnSync } from "node:child_process";
import { constants, cpSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { withBuildLock } from "./lock.ts";
import { packageDir, workDir } from "./paths.ts";

const copy = await withBuildLock(() => {
	const dir = mkdtempSync(join(workDir, "install-"));
	// A clone where the file system can make one (APFS), and a copy elsewhere.
	cpSync(packageDir, join(dir, "castro"), { recursive: true, mode: constants.COPYFILE_FICLONE });
	return dir;
});
try {
	const castro = join(copy, "castro");
	const result = spawnSync(process.execPath, [join(castro, "bin", "castro.js"), "update", "--from", castro], {
		stdio: "inherit",
	});
	process.exitCode = result.status ?? 1;
} finally {
	rmSync(copy, { recursive: true, force: true });
}
