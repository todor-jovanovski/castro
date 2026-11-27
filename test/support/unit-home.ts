// vitest setup for unit tests: a throwaway home folder for each test file, so code that writes under your home, such as
// Castro's log, never touches yours.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

const home = mkdtempSync(join(tmpdir(), "castro-unit-home-"));
process.env.HOME = home;
afterAll(() => rmSync(home, { recursive: true, force: true }));
