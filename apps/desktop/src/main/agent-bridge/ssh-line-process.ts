import { StringDecoder } from "node:string_decoder";
import type { AgentProcessSpec, LineProcess, LineProcessExit } from "@567agent/agent-bridge";
import { SSH_TRANSPORT_FAILURE_EXIT_CODE, type SshConnection } from "@567agent/ssh-transport";
import { mainT } from "../i18n/messages.js";

const MAX_FRAME_BYTES = 8 * 1024 * 1024;

export async function openSshAgentProcess(ssh: SshConnection, spec: AgentProcessSpec): Promise<LineProcess> {
	const decoder = new StringDecoder("utf8");
	const lines = new Set<(line: string) => void>();
	const exits = new Set<(exit: LineProcessExit) => void>();
	let terminal: LineProcessExit | undefined;
	let pending = "";
	let bytes = 0;
	function end(value: LineProcessExit) {
		if (terminal) return;
		terminal = value;
		for (const handler of exits) handler(value);
	}
	const channel = await ssh.openManagedChannel(spec.command, spec.args, spec.cwd, (chunk) => {
		if (terminal) return;
		const segments = decoder.write(Buffer.from(chunk)).split("\n");
		for (const [index, segment] of segments.entries()) {
			bytes += Buffer.byteLength(segment);
			if (bytes > MAX_FRAME_BYTES) {
				end({ code: null, error: mainT("agentBridge.sshFrameTooLarge") });
				return;
			}
			pending += segment;
			if (index === segments.length - 1) break;
			for (const handler of lines) handler(pending.replace(/\r$/u, ""));
			pending = "";
			bytes = 0;
		}
	});
	void channel.exited.then(({ exitCode }) => {
		const error =
			exitCode === SSH_TRANSPORT_FAILURE_EXIT_CODE || exitCode === null
				? mainT("agentBridge.sshDisconnected")
				: exitCode === 127
					? mainT("agentBridge.sshClientMissing", { command: spec.command })
					: undefined;
		end({ code: exitCode, error });
	});
	let closing: Promise<void> | undefined;
	function close(force: boolean) {
		if (force || terminal?.error) channel.kill();
		closing ??= (async () => {
			channel.end();
			const timer = setTimeout(() => channel.kill(), 1_000);
			try {
				await channel.exited;
			} finally {
				clearTimeout(timer);
			}
		})();
		return closing;
	}
	return {
		async writeLine(line) {
			if (terminal || closing) throw new Error(terminal?.error ?? mainT("agentBridge.sshClientClosed"));
			channel.write(Buffer.from(`${line}\n`));
		},
		onLine(listener) {
			lines.add(listener);
			return () => {
				lines.delete(listener);
			};
		},
		onExit(listener) {
			if (terminal) listener(terminal);
			else exits.add(listener);
			return () => {
				exits.delete(listener);
			};
		},
		close: () => close(false),
		kill: () => close(true),
	};
}
