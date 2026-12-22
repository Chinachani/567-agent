/** Resolve one representative endpoint for child processes using proxy environment variables.
 * PAC rules for different destinations cannot be expressed by one process environment. */
/** Env var names Go's http.ProxyFromEnvironment consults, in both casings. */
const PROXY_ENV_KEYS = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"];

/** Hosts the child process must always reach directly. */
const NO_PROXY = "127.0.0.1,localhost,::1";

export interface ChildProcessProxyEnv {
	/** Environment variables to merge into the child process's env. Empty = none. */
	readonly env: Record<string, string>;
	/**
	 * Why the env looks the way it does. `inherited` means the parent
	 * process already carries an explicit proxy setting, which always wins
	 * over the system resolution.
	 */
	readonly source: "system" | "inherited" | "direct";
	/** Redacted proxy origin for logging; undefined when going direct. */
	readonly proxy?: string;
}

/**
 * Translate one PAC-style resolution string (Electron's
 * `session.resolveProxy` output) into a proxy URL Go understands.
 *
 * Accepts the entries PAC can return — `DIRECT`, `PROXY host:port`,
 * `HTTPS host:port`, `SOCKS`/`SOCKS5 host:port` — and walks a
 * semicolon-separated fallback list, skipping entries Go cannot use
 * (notably SOCKS4). Returns undefined when the result means "go direct".
 */
export function proxyUrlFromPacResult(pacResult: string): string | undefined {
	for (const rawEntry of pacResult.split(";")) {
		const entry = rawEntry.trim();
		if (entry === "") continue;
		if (entry.toUpperCase() === "DIRECT") return undefined;

		const match = /^(\S+)\s+(\S+)$/.exec(entry);
		if (!match) continue;
		const [, keyword, hostPort] = match;
		if (hostPort === undefined || keyword === undefined) continue;

		switch (keyword.toUpperCase()) {
			case "PROXY":
				return `http://${hostPort}`;
			case "HTTPS":
				return `https://${hostPort}`;
			// Go's ProxyFromEnvironment dials socks5 itself; socks4 has no
			// support, so fall through to the next PAC entry instead.
			case "SOCKS":
			case "SOCKS5":
				return `socks5://${hostPort}`;
			default:
				continue;
		}
	}
	return undefined;
}

/** Whether the parent process already carries an explicit proxy setting. */
export function hasExplicitProxyEnv(env: NodeJS.ProcessEnv): boolean {
	return PROXY_ENV_KEYS.some((key) => (env[key] ?? "").trim() !== "");
}

/**
 * Build the proxy environment for the child process.
 *
 * An explicit proxy already present in the parent environment is left
 * alone: the child process inherits it, and silently overriding a deliberate
 * setting would be worse than doing nothing.
 */
export async function resolveChildProcessProxyEnv(
	resolveProxy: (url: string) => Promise<string>,
	env: NodeJS.ProcessEnv,
	probeUrl: string,
): Promise<ChildProcessProxyEnv> {
	if (hasExplicitProxyEnv(env)) {
		return { env: {}, source: "inherited" };
	}

	let pacResult: string;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		pacResult = await Promise.race([
			resolveProxy(probeUrl),
			new Promise<string>((resolve) => {
				timer = setTimeout(() => resolve("DIRECT"), 5_000);
			}),
		]);
	} catch {
		// Proxy resolution is best effort: failing it must not stop the
		// bridge from starting.
		return { env: {}, source: "direct" };
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}

	const proxyUrl = proxyUrlFromPacResult(pacResult);
	if (proxyUrl === undefined) {
		return { env: {}, source: "direct" };
	}

	return {
		env: {
			HTTPS_PROXY: proxyUrl,
			HTTP_PROXY: proxyUrl,
			NO_PROXY: [...new Set([NO_PROXY, env.NO_PROXY, env.no_proxy].filter(Boolean))].join(","),
		},
		source: "system",
		proxy: proxyUrl,
	};
}

/**
 * Default resolver backed by Electron's own proxy resolution, so the
 * child process follows exactly what Chromium would do. Imported lazily to keep
 * this module loadable in tests without an Electron runtime.
 */
export async function electronProxyResolver(url: string): Promise<string> {
	const { session } = await import("electron");
	return session.defaultSession.resolveProxy(url);
}
