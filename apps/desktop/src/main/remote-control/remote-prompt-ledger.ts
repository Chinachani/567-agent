import { createHash, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const terminalState = z.enum(["completed", "error", "aborted"]);
const receiptSchema = z.object({
	version: z.literal(1),
	sessionId: z.string().min(1),
	fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
	owner: z.string().min(1).optional(),
	state: terminalState.optional(),
});

export type RemotePromptTerminalState = z.infer<typeof terminalState>;
export type RemotePromptReceipt = Omit<z.infer<typeof receiptSchema>, "version">;

export function isRemotePromptTerminal(state: string): state is RemotePromptTerminalState {
	return state === "completed" || state === "error" || state === "aborted";
}

/** Stores admission and terminal state only. The conversation remains the source of message content. */
export class RemotePromptLedger {
	constructor(private readonly root: string) {}

	read(turnId: string): RemotePromptReceipt | undefined {
		const { directory, name } = this.location(turnId);
		try {
			return receiptSchema.parse(JSON.parse(readFileSync(join(directory, name), "utf8")));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
			throw error;
		}
	}

	write(turnId: string, receipt: RemotePromptReceipt): void {
		const { directory, name } = this.location(turnId);
		mkdirSync(directory, { recursive: true, mode: 0o700 });
		const temporary = join(directory, `${randomUUID()}.tmp`);
		const fd = openSync(temporary, "wx", 0o600);
		try {
			try {
				writeFileSync(fd, JSON.stringify({ version: 1, ...receipt }));
				fsyncSync(fd);
			} finally {
				closeSync(fd);
			}
			renameSync(temporary, join(directory, name));
		} finally {
			try {
				rmSync(temporary, { force: true });
			} catch {
				// Preserve the original write error when cleanup also fails.
			}
		}
	}

	private location(turnId: string): { directory: string; name: string } {
		const key = createHash("sha256").update(turnId).digest("hex");
		return { directory: join(this.root, key.slice(0, 2)), name: `${key.slice(2)}.json` };
	}
}
