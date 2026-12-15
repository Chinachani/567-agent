import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
	HELPER_PROTOCOL_VERSION,
	isCompatibleHelperVersion,
	SshHelperClient,
	type SshHelperHello,
} from "./helper-client.js";
import { quoteShellArgument } from "./remote-command.js";
import type { RemotePlatform, SshConnection } from "./ssh-connection.js";

export interface SshHelperTarget {
	readonly os: "linux" | "darwin";
	readonly arch: "amd64" | "arm64";
}

/** 给出某个远端平台对应的 helper 二进制在**本机**的路径；没有这个平台的构建时返回 undefined。 */
export type SshHelperBinaryResolver = (target: SshHelperTarget) => string | undefined;

export interface ConnectSshHelperOptions {
	readonly resolveBinary: SshHelperBinaryResolver;
	/** 每一步降级的原因。helper 是可选加速，失败不该打断用户，但得留下可查的痕迹。 */
	readonly onDiagnostic?: (message: string) => void;
	readonly handshakeTimeoutMs?: number;
}

const HANDSHAKE_TIMEOUT_MS = 15_000;

export function resolveSshHelperTarget(platform: RemotePlatform): SshHelperTarget | undefined {
	const os = /^linux$/i.test(platform.os) ? "linux" : /^darwin$/i.test(platform.os) ? "darwin" : undefined;
	const arch = /^(x86_64|amd64)$/i.test(platform.arch)
		? "amd64"
		: /^(aarch64|arm64)$/i.test(platform.arch)
			? "arm64"
			: undefined;
	return os && arch ? { os, arch } : undefined;
}

/**
 * 把 helper 送到远端并连上它；任何一步不成就返回 undefined，调用方走 `ssh exec` 的降级路径。
 *
 * 安装目录按**协议版本**命名，不按构建哈希（ADR-0124）。内容用 sha256 比对：同一协议版本
 * 下二进制被替换（修了个 bug）时会重新上传，而目录名不变，旧 helper 起的任务依然看得见——
 * 任务状态存在与版本无关的目录里。
 */
export async function connectSshHelper(
	connection: SshConnection,
	options: ConnectSshHelperOptions,
): Promise<SshHelperClient | undefined> {
	const note = (message: string): void => options.onDiagnostic?.(`[ssh-helper] ${connection.host.label}: ${message}`);
	try {
		const target = resolveSshHelperTarget(await connection.probePlatform());
		if (!target) {
			note("unsupported remote platform; using ssh exec");
			return undefined;
		}
		const localPath = options.resolveBinary(target);
		if (!localPath) {
			note(`no helper build for ${target.os}-${target.arch}; using ssh exec`);
			return undefined;
		}
		const remotePath = await resolveRemoteHelper(connection, localPath, () => {
			note(`installed helper ${HELPER_PROTOCOL_VERSION} (${target.os}-${target.arch})`);
		});

		const client = SshHelperClient.attach((feed) => {
			const channel = connection.openChannel(`${quoteShellArgument(remotePath)} serve`, feed);
			if (!channel) throw new Error("this SSH runner cannot hold a channel open");
			return channel;
		});
		const hello = await withTimeout(
			client.call<SshHelperHello>("hello"),
			options.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS,
		);
		if (!isCompatibleHelperVersion(hello.protocolVersion)) {
			note(`helper speaks protocol ${hello.protocolVersion}, expected ${HELPER_PROTOCOL_VERSION}; using ssh exec`);
			client.close();
			return undefined;
		}
		return client;
	} catch (error) {
		note(`unavailable (${error instanceof Error ? error.message : String(error)}); using ssh exec`);
		return undefined;
	}
}

async function resolveRemoteHelper(
	connection: SshConnection,
	localPath: string,
	onInstalled: () => void,
): Promise<string> {
	const binary = await readFile(localPath);
	const digest = createHash("sha256").update(binary).digest("hex");
	const home = (await connection.resolveHomeDirectory()).replace(/\/+$/, "");
	const directory = `${home}/.567agent/cache/ssh-helper/${HELPER_PROTOCOL_VERSION}`;
	const remotePath = `${directory}/567-agent-ssh-helper`;
	const legacyPath = `${home}/.cache/vetta/helper/${HELPER_PROTOCOL_VERSION}/vetta-ssh-helper`;
	for (const candidate of [remotePath, legacyPath]) {
		if ((await remoteDigest(connection, candidate)) === digest) return candidate;
	}

	// 并发连接各自上传，只有通过校验的文件才会替换已有缓存。
	await connection.makeDirectory(directory);
	const staged = `${remotePath}.${randomBytes(8).toString("hex")}`;
	try {
		await connection.writeFile(staged, binary);
		const chmod = await connection.exec(`chmod 700 ${quoteShellArgument(staged)}`);
		if (chmod.exitCode !== 0) throw new Error("could not set helper permissions");
		if ((await remoteDigest(connection, staged)) !== digest) throw new Error("uploaded helper failed its checksum");
		await connection.rename(staged, remotePath);
	} catch (error) {
		await connection.exec(`rm -f -- ${quoteShellArgument(staged)}`).catch(() => {});
		throw error;
	}
	onInstalled();
	return remotePath;
}

async function remoteDigest(connection: SshConnection, remotePath: string): Promise<string | undefined> {
	const quoted = quoteShellArgument(remotePath);
	const chunks: Uint8Array[] = [];
	// Linux 有 sha256sum，macOS 只有 shasum；都没有就当作「需要上传」。
	const script = `[ -f ${quoted} ] && [ -x ${quoted} ] && [ ! -L ${quoted} ] && (sha256sum 2>/dev/null || shasum -a 256 2>/dev/null) < ${quoted}`;
	const result = await connection.exec(`/bin/sh -c ${quoteShellArgument(script)}`, {
		onStdout: (chunk) => chunks.push(chunk),
	});
	if (result.exitCode !== 0) return undefined;
	// 登录 shell 的 profile 可能往 stdout 打横幅，所以按形状找摘要，不假定它在第一行。
	return /^([0-9a-f]{64})[ \t]+\*?-$/.exec(
		Buffer.concat(chunks).toString("utf8").trimEnd().split("\n").at(-1) ?? "",
	)?.[1];
}

function withTimeout<Value>(promise: Promise<Value>, timeoutMs: number): Promise<Value> {
	return new Promise<Value>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(`no handshake within ${timeoutMs}ms`)), timeoutMs);
		timer.unref?.();
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(error: unknown) => {
				clearTimeout(timer);
				reject(error instanceof Error ? error : new Error(String(error)));
			},
		);
	});
}
