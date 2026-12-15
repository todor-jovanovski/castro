// When a run is ready (docs/phase-4-plan.md's step 1): its own readiness signal, a log line, a port or an address that
// answers, or else what Castro knows of common servers, the lines they print once they serve.
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect } from "node:net";
import type { Readiness } from "./configuration.ts";

/** The lines common servers print once they serve, for a run without a readiness signal of its own. */
export const KNOWN_SERVER_LINES: readonly RegExp[] = [
	// ASP.NET Core
	/Now listening on:|Application started\. Press Ctrl\+C to shut down/,
	// Vite, Astro, SvelteKit, Nuxt and Angular's dev server
	/➜\s+Local:\s+https?:\/\/|Local:\s+https?:\/\/\S+/,
	// Next.js
	/✓ Ready in |ready - started server on/,
	// webpack-dev-server and Create React App
	/Project is running at|webpack compiled successfully|Compiled successfully!/,
	// Node, Express, Fastify, Nest and their like
	/Server (?:is )?(?:listening|running) (?:on|at)|Listening on (?:port )?(?:https?:\/\/\S+|\d+)|Nest application successfully started/i,
	// Uvicorn, Gunicorn and Django
	/Uvicorn running on|Listening at: https?:\/\/|Starting development server at https?:\/\//,
	// Flask, Hypercorn and Quart
	/Running on https?:\/\//,
	// Spring Boot's embedded servers
	/(?:Tomcat|Jetty|Netty|Undertow) started on port|Started \S+ in [\d.]+ seconds/,
	// Metro, as Expo and React Native start it
	/Waiting on https?:\/\/|Metro waiting on /,
];

const compiled = new Map<string, RegExp | undefined>();

/**
 * A run's own pattern as a regular expression, or undefined for one JavaScript cannot read, such as a VS Code task's
 * end pattern written for another engine, which leaves the run to the known servers' lines.
 */
function ownPattern(source: string): RegExp | undefined {
	if (!compiled.has(source)) {
		try {
			compiled.set(source, new RegExp(source));
		} catch {
			compiled.set(source, undefined);
		}
	}
	return compiled.get(source);
}

/** Whether a line of output says the run is ready, by its own pattern or a known server's line. */
export function readyLine(line: string, ready: Readiness | undefined): boolean {
	const own = ready && "log" in ready ? ownPattern(ready.log) : undefined;
	if (own) return own.test(line);
	if (ready && !("log" in ready)) return false;
	return KNOWN_SERVER_LINES.some((pattern) => pattern.test(line));
}

/** How long one check of a port or an address waits for its answer. */
const CHECK_TIMEOUT_MS = 2000;

/** Whether a port or an address answers now; a log line's readiness is told by the output instead. */
export function answers(ready: Readiness): Promise<boolean> {
	if ("port" in ready) return portAnswers(ready.port);
	if ("url" in ready) return urlAnswers(ready.url);
	return Promise.resolve(false);
}

function portAnswers(port: number): Promise<boolean> {
	const attempt = (host: string) =>
		new Promise<boolean>((resolve) => {
			const socket = connect({ port, host });
			const done = (answered: boolean) => {
				socket.destroy();
				resolve(answered);
			};
			socket.setTimeout(CHECK_TIMEOUT_MS, () => done(false));
			socket.once("connect", () => done(true));
			socket.on("error", () => done(false));
		});
	// A server may listen on IPv4 or IPv6 alone, as Node's own listen on localhost does.
	return attempt("127.0.0.1").then((answered) => answered || attempt("::1"));
}

/**
 * What a TLS handshake that got as far as the server's certificate fails with where the check does not trust it, as a
 * development server's own certificate, which only the browser that trusts it would accept: the server answered.
 */
const UNTRUSTED_CERTIFICATE = new Set([
	"DEPTH_ZERO_SELF_SIGNED_CERT",
	"SELF_SIGNED_CERT_IN_CHAIN",
	"UNABLE_TO_VERIFY_LEAF_SIGNATURE",
	"UNABLE_TO_GET_ISSUER_CERT",
	"UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
	"CERT_UNTRUSTED",
	"CERT_HAS_EXPIRED",
	"CERT_NOT_YET_VALID",
	"ERR_TLS_CERT_ALTNAME_INVALID",
]);

/**
 * Whether an address answers with anything at all, an error status or a certificate the check does not trust
 * included, since a server that answers is up. The certificate is checked as any other, so nothing is sent to a server
 * whose certificate is not trusted.
 */
function urlAnswers(url: string): Promise<boolean> {
	return new Promise((resolve) => {
		let address: URL;
		try {
			address = new URL(url);
		} catch {
			return resolve(false);
		}
		const request = (address.protocol === "https:" ? httpsRequest : httpRequest)(
			address,
			{ method: "GET", timeout: CHECK_TIMEOUT_MS, agent: false },
			(response) => {
				response.resume();
				request.destroy();
				resolve(true);
			},
		);
		request.once("timeout", () => request.destroy());
		request.on("error", (error: NodeJS.ErrnoException) => resolve(UNTRUSTED_CERTIFICATE.has(error.code ?? "")));
		request.end();
	});
}
