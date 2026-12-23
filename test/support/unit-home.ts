// vitest setup for unit tests: a throwaway home folder for each test file, so code that writes under your home, such as
// Castro's log, never touches yours. The temporary folders a file makes are in it too, and go with it.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// Short, as a socket in it must be reached by a path of 104 bytes.
const home = mkdtempSync(join(tmpdir(), "castro-u-"));
process.env.HOME = home;
process.env.TMPDIR = home;
afterAll(() => rmSync(home, { recursive: true, force: true }));
