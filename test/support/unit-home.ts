// vitest setup for unit tests: a throwaway home folder for each test file, so code that writes under your home, such as
// Castro's log, never touches yours, and no Casterm, so none of it reaches the one you run the tests in. The temporary
// folders a file makes are in the home too, and go with it.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// Short, as a socket in it must be reached by a path of 104 bytes.
const home = mkdtempSync(join(tmpdir(), "castro-u-"));
process.env.HOME = home;
process.env.TMPDIR = home;
delete process.env.CASTERM_SOCKET;
delete process.env.CASTERM_PANE;
afterAll(() => rmSync(home, { recursive: true, force: true }));
