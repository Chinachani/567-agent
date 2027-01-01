import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, posix, relative, sep } from "node:path";
import type { SshConnection } from "@567agent/ssh-transport";
import { mainT } from "../i18n/messages.js";

export interface SessionFileEntry {
	readonly name: string;
	readonly kind: string;
	readonly modifiedAt?: number;
}

export interface SessionFileIdentity {
	readonly kind: "file" | "directory";
	readonly stamp: string;
	readonly modifiedAt: number;
	readonly changedAt: number;
}

export interface SessionFiles {
	readonly join: (...paths: string[]) => string;
	readonly isAbsolute: (path: string) => boolean;
	readonly samePath: (left: string, right: string) => boolean;
	readonly containsPath?: (directory: string, path: string) => boolean;
	home(): Promise<string>;
	configuredRoot(client: "dsh" | "pi" | "claude"): Promise<string | undefined>;
	codexRoot?(): Promise<string | undefined>;
	piSessionDir(): Promise<string | undefined>;
	realPath(path: string): Promise<string>;
	/** Optional: only when the adapter can distinguish replacements and in-place changes. */
	identity?(path: string): Promise<SessionFileIdentity | undefined>;
	list(path: string): Promise<readonly SessionFileEntry[]>;
	head(path: string, bytes: number): Promise<Buffer | undefined>;
	tail?(path: string, bytes: number): Promise<Buffer | undefined>;
}

export function isMissing(error: unknown): boolean {
	return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function isDescendant(relativePath: string, separator: string, absolute: (path: string) => boolean): boolean {
	return (
		Boolean(relativePath) &&
		!absolute(relativePath) &&
		relativePath !== ".." &&
		!relativePath.startsWith(`..${separator}`)
	);
}

async function readLocalFile(path: string, bytes: number, fromEnd = false): Promise<Buffer | undefined> {
	try {
		if (!(await lstat(path)).isFile()) return undefined;
		const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
		try {
			const stat = await file.stat();
			if (!stat.isFile()) return undefined;
			const buffer = Buffer.alloc(bytes);
			const { bytesRead } = await file.read(buffer, 0, bytes, fromEnd ? Math.max(0, stat.size - bytes) : 0);
			return buffer.subarray(0, bytesRead);
		} finally {
			await file.close();
		}
	} catch (error) {
		if (isMissing(error)) return undefined;
		throw error;
	}
}

export const localSessionFiles: SessionFiles = {
	join,
	isAbsolute,
	samePath: (left, right) =>
		process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right,
	containsPath: (directory, path) => isDescendant(relative(directory, path), sep, isAbsolute),
	home: async () => homedir(),
	codexRoot: async () => process.env.CODEX_HOME,
	configuredRoot: async (client) =>
		client === "dsh"
			? process.env.DSH_HOME
			: client === "pi"
				? process.env.PI_CODING_AGENT_DIR
				: process.env.CLAUDE_CONFIG_DIR,
	piSessionDir: async () => process.env.PI_CODING_AGENT_SESSION_DIR,
	realPath: realpath,
	async identity(path) {
		try {
			const stats = await lstat(path, { bigint: true });
			if (!stats.isFile() && !stats.isDirectory()) return;
			return {
				kind: stats.isDirectory() ? "directory" : "file",
				stamp: [stats.dev, stats.ino, stats.size, stats.mtimeNs, stats.ctimeNs].join(":"),
				modifiedAt: Number(stats.mtimeNs) / 1e6,
				changedAt: Number(stats.ctimeNs) / 1e6,
			};
		} catch (error) {
			if (!isMissing(error)) throw error;
		}
	},
	async list(path) {
		try {
			return (await readdir(path, { withFileTypes: true })).map((entry) => ({
				name: entry.name,
				kind: entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other",
			}));
		} catch (error) {
			if (isMissing(error)) return [];
			throw error;
		}
	},
	head: (path, bytes) => readLocalFile(path, bytes),
	tail: (path, bytes) => readLocalFile(path, bytes, true),
};

export function sshSessionFiles(ssh: SshConnection, cwd: string): SessionFiles {
	let environment: Promise<Map<string, string>> | undefined;
	function readEnvironment() {
		environment ??= ssh
			.exec(
				`/bin/sh -c 'for key in DSH_HOME PI_CODING_AGENT_DIR PI_CODING_AGENT_SESSION_DIR CLAUDE_CONFIG_DIR CODEX_HOME; do value=$(printenv "$key") || continue; printf "\\n%s=%s\\n" "$key" "$value"; done'`,
				{ cwd, timeoutMs: 10_000 },
			)
			.then(({ exitCode, stdout }) => {
				if (exitCode !== 0) throw new Error(mainT("agentBridge.sessionSettingsUnavailable"));
				const entries = Buffer.from(stdout)
					.toString("utf8")
					.split("\n")
					.flatMap((line) => {
						const pair =
							/^(DSH_HOME|PI_CODING_AGENT_DIR|PI_CODING_AGENT_SESSION_DIR|CLAUDE_CONFIG_DIR|CODEX_HOME)=(.+)$/u.exec(
								line,
							);
						return pair?.[1] && pair[2] ? [[pair[1], pair[2]] as const] : [];
					});
				return new Map(entries);
			});
		return environment;
	}
	return {
		join: posix.join,
		isAbsolute: posix.isAbsolute,
		samePath: (left, right) => left === right,
		containsPath: (directory, path) => isDescendant(posix.relative(directory, path), "/", posix.isAbsolute),
		home: () => ssh.resolveHomeDirectory(),
		codexRoot: async () => (await readEnvironment()).get("CODEX_HOME"),
		configuredRoot: async (client) =>
			(await readEnvironment()).get(
				client === "dsh" ? "DSH_HOME" : client === "pi" ? "PI_CODING_AGENT_DIR" : "CLAUDE_CONFIG_DIR",
			),
		piSessionDir: async () => (await readEnvironment()).get("PI_CODING_AGENT_SESSION_DIR"),
		realPath: (path) => ssh.realPath(path, undefined, { strict: true }),
		async list(path) {
			if ((await ssh.stat(path))?.kind !== "directory") return [];
			return (await ssh.listDirectory(path)).map((entry) => ({
				...entry,
				modifiedAt: entry.modifiedAtSeconds * 1000,
			}));
		},
		async head(path, bytes) {
			if ((await ssh.stat(path))?.kind !== "file") return undefined;
			return Buffer.from(await ssh.readFileHead(path, bytes));
		},
		async tail(path, bytes) {
			const stat = await ssh.stat(path);
			if (stat?.kind !== "file") return undefined;
			return Buffer.from(await ssh.readFileRange(path, Math.max(0, stat.sizeBytes - bytes), bytes));
		},
	};
}
