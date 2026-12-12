// Packages Castro loads at runtime from its package's node_modules rather than from its bundle, since bundling breaks
// them: playwright-core reads files beside its own and uses __dirname, which a bundled ES module lacks. The build copies
// them there (build/build.ts), and each loads only when something needs it.
import { createRequire } from "node:module";

export const UNBUNDLED_PACKAGES = ["playwright-core"] as const;

type Unbundled = (typeof UNBUNDLED_PACKAGES)[number];

/** Loads an unbundled package, from the package's node_modules, or the repository's where Castro runs from source. */
export function loadUnbundled<T>(name: Unbundled): T {
	return createRequire(import.meta.url)(name) as T;
}
