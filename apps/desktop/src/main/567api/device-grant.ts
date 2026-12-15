import { createHash, randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFile } from "@567agent/toolkit/atomic-write";
import { z } from "zod";
import type { DeviceGrantError, DeviceGrantRequest, DeviceGrantState } from "../../shared/device-grant.js";
import { preparePasswordLogin } from "./password-login.js";
import { decryptSecret, encryptSecret, isSecureCredentialStorageAvailable } from "./security.js";

const scopes = ["profile:read", "usage:read"] as const;
const lifetime = 30 * 86400;
const tokensPath = "/api/user/access_tokens";
const readPaths = new Set(["/api/user/self", "/api/user/self/groups", "/api/log/self", "/api/log/self/stat"]);
const now = () => Math.floor(Date.now() / 1000);
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

interface Session {
	origin: string;
	userId: number;
	accessToken: string;
	generation: number;
}

interface RequestOptions {
	method: "GET" | "POST" | "DELETE";
	headers: Record<string, string>;
	body?: unknown;
	maxBytes: number;
	timeoutMs: number;
}

interface Options {
	directory: string;
	session(): Session | undefined;
	/** Single attempt, no redirects, using the site's normal rate limiter. */
	request(url: string, options: RequestOptions): Promise<{ status: number; data: unknown }>;
}

const id = z.number().int().positive();
const token = z.string().regex(/^nap_[a-zA-Z0-9]{43}$/);
const grantSchema = z.object({
	account: z.string(),
	name: z.string().min(1).max(64),
	expiresAt: id,
	id: id.optional(),
	token: token.optional(),
});
type Grant = z.infer<typeof grantSchema>;
type Account = Session & { key: string; file: string };
type Challenge = Extract<DeviceGrantState, { status: "verify" }>;
interface Pending {
	view: Challenge;
	binding: string;
	deadline: number;
	encrypted: boolean;
	tokenId?: number;
}

const catalog = z.object({
	groups: z.array(
		z.object({
			resources: z.array(
				z.object({
					resource: z.string(),
					actions: z.array(z.object({ action: z.string() })),
				}),
			),
		}),
	),
});
const requirements = z.object({
	scope: z.string(),
	methods: z.array(z.object({ method: z.string(), available: z.boolean() })),
	password_encryption_enabled: z.boolean(),
});
const proofSchema = z.object({
	scope: z.string(),
	method: z.string(),
	expires_at: id,
	proof_token: z.string().regex(/^[!-~]+$/),
});
const item = z.object({
	id,
	name: z.string(),
	expires_at: z.number().int(),
	scopes: z.array(z.string()),
	token_ref: z.string(),
});
const issued = z.object({ token, item });
const envelope = z.object({ success: z.boolean(), data: z.unknown().optional(), code: z.string().optional() });

class GrantError extends Error {
	constructor(readonly code: DeviceGrantError) {
		super(code);
	}
}

function binding(account: Account): string {
	return hash(`${account.key}:${account.generation}:${account.accessToken}`);
}

function describe(grant?: Grant): DeviceGrantState {
	if (!grant || grant.expiresAt <= now()) return { status: "none" };
	const { name, expiresAt } = grant;
	if (!grant.id) return { status: "error", error: "uncertain", name };
	return { status: grant.token ? "active" : "inactive", name, expiresAt };
}

function operationScope(operation: Challenge["operation"]) {
	return operation === "grant" ? "access_token.generate" : "access_token.revoke";
}

/** One instance per desktop account service. Session credentials never enter the public state. */
export class DeviceGrantService {
	private pending?: Pending;
	private busy = false;
	private readonly rejected = new Set<string>();

	constructor(private readonly options: Options) {}

	private account(): Account {
		const session = this.options.session();
		if (!session?.accessToken || !id.safeParse(session.userId).success) throw new GrantError("session");
		const url = new URL(session.origin);
		if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
			throw new GrantError("session");
		}
		const key = hash(`${url.origin}:${session.userId}`);
		return { ...session, origin: url.origin, key, file: join(this.options.directory, `device-grant-${key}.enc`) };
	}

	private check(account: Account) {
		if (binding(this.account()) !== binding(account)) throw new GrantError("session");
	}

	private read(account: Account): Grant | undefined {
		try {
			if (!isSecureCredentialStorageAvailable()) throw new GrantError("storage");
			const ciphertext = readFileSync(account.file, "utf8");
			if (!ciphertext.startsWith("enc:v2:")) throw new GrantError("storage");
			const grant = grantSchema.parse(JSON.parse(decryptSecret(ciphertext) ?? ""));
			if (grant.account !== account.key || grant.expiresAt > now() + lifetime || (grant.token && !grant.id)) {
				throw new GrantError("storage");
			}
			if (grant.token && this.rejected.has(hash(grant.token))) grant.token = undefined;
			return grant;
		} catch (error) {
			if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
			throw new GrantError("storage");
		}
	}

	private save(account: Account, grant?: Grant) {
		try {
			if (!grant) return rmSync(account.file, { force: true });
			const encrypted = encryptSecret(JSON.stringify(grant));
			if (!encrypted?.startsWith("enc:v2:")) throw new GrantError("storage");
			atomicWriteFile(account.file, encrypted);
		} catch {
			throw new GrantError("storage");
		}
	}

	/** Main process only. The caller must use GET and never replay a rejected request. */
	tokenFor(url: string): string | undefined {
		try {
			const account = this.account();
			const target = new URL(url);
			if (target.origin !== account.origin || target.username || target.password || !readPaths.has(target.pathname))
				return;
			const grant = this.read(account);
			if (grant && grant.expiresAt > now()) return grant.token;
		} catch {
			return undefined;
		}
	}

	invalidate(value: string): void {
		if (!token.safeParse(value).success) return;
		this.rejected.add(hash(value));
		try {
			const account = this.account();
			const grant = this.read(account);
			if (grant?.id && !grant.token) this.save(account, grant);
		} catch {
			// The in-memory rejection still blocks this credential while storage is locked.
		}
	}

	async handle(input: DeviceGrantRequest): Promise<DeviceGrantState> {
		if (this.busy) return { status: "error", error: "failed" };
		this.busy = true;
		try {
			const account = this.account();
			const grant = this.read(account);
			switch (input.action) {
				case "status":
					return describe(grant);
				case "cancel":
					if (this.pending?.view.challenge === input.challenge) this.pending = undefined;
					return describe(grant);
				case "refresh":
					return await this.refresh(account, grant);
				case "prepare":
					return await this.prepare(account, grant, input.operation);
				case "confirm": {
					const pending = this.pending;
					if (!pending || pending.view.challenge !== input.challenge) throw new GrantError("verification");
					this.pending = undefined;
					if (pending.binding !== binding(account)) throw new GrantError("session");
					if (
						pending.deadline <= now() ||
						typeof input.secret !== "string" ||
						!input.secret ||
						input.secret.length > 4096 ||
						grant?.id !== pending.tokenId
					)
						throw new GrantError("verification");
					return await this.confirm(account, pending, input.secret);
				}
				default:
					throw new GrantError("failed");
			}
		} catch (error) {
			if (error instanceof GrantError) return { status: "error", error: error.code };
			return {
				status: "error",
				error: error instanceof Error && error.name === "AccountRateLimitError" ? "limited" : "failed",
			};
		} finally {
			this.busy = false;
		}
	}

	private async send(
		account: Account,
		path: string,
		method: RequestOptions["method"] = "GET",
		body?: unknown,
		proof?: string,
	) {
		this.check(account);
		const response = await this.options.request(account.origin + path, {
			method,
			body,
			timeoutMs: 12000,
			maxBytes: 512 * 1024,
			headers: { Authorization: `Bearer ${account.accessToken}`, ...(proof ? { "X-Security-Proof": proof } : {}) },
		});
		// A mutation can finish after logout. Finalize only its original account's journal.
		if (!proof) this.check(account);
		if (response.status === 429) throw new GrantError("limited");
		const result = envelope.safeParse(response.data);
		if (response.status === 401 || (result.success && result.data.code === "AUTH_SESSION_REQUIRED"))
			throw new GrantError("session");
		if (response.status !== 200 || !result.success || !result.data.success) {
			if (path === "/api/verify") throw new GrantError("verification");
			if (response.status === 404 && !proof) throw new GrantError("unsupported");
			throw new GrantError("failed");
		}
		return result.data.data;
	}

	private async refresh(account: Account, grant?: Grant): Promise<DeviceGrantState> {
		if (!grant) return describe();
		const { items } = z.object({ items: z.array(item) }).parse(await this.send(account, tokensPath));
		const matches = items.filter((entry) => (grant.id ? entry.id === grant.id : entry.name === grant.name));
		if (!matches.length) {
			this.save(account);
			return describe();
		}
		const remote = matches[0];
		if (
			matches.length !== 1 ||
			!remote ||
			remote.expires_at !== grant.expiresAt ||
			(!grant.id && !hasExactScopes(remote.scopes))
		) {
			return { status: "error", error: "uncertain", name: grant.name };
		}
		// Never adopt a secret from the list. An interrupted issue can only be revoked.
		if (
			grant.token &&
			(this.rejected.has(hash(grant.token)) ||
				!hasExactScopes(remote.scopes) ||
				hash(grant.token) !== remote.token_ref)
		)
			grant.token = undefined;
		grant.id = remote.id;
		this.save(account, grant);
		return describe(grant);
	}

	private async prepare(
		account: Account,
		grant: Grant | undefined,
		operation: Challenge["operation"],
	): Promise<DeviceGrantState> {
		this.pending = undefined;
		if (operation !== "grant" && operation !== "revoke") throw new GrantError("failed");
		const current = describe(grant);
		if (operation === "grant") {
			if (current.status !== "none") return current;
			const result = catalog.safeParse(await this.send(account, `${tokensPath}/catalog`));
			if (!result.success) throw new GrantError("unsupported");
			const available = result.data.groups.flatMap((group) =>
				group.resources.flatMap((resource) =>
					resource.actions.map((action) => `${resource.resource}:${action.action}`),
				),
			);
			if (!scopes.every((scope) => available.includes(scope))) throw new GrantError("unsupported");
			if (grant) this.save(account);
			grant = undefined;
		} else if (!grant?.id || current.status === "none") return current;

		const scope = operationScope(operation);
		const result = requirements.safeParse(await this.send(account, `/api/verify/methods?scope=${scope}`));
		if (!result.success || result.data.scope !== scope) throw new GrantError("unsupported");
		const { methods, password_encryption_enabled } = result.data;
		const hasFactor = methods.some((option) => option.method === "2fa" || option.method === "passkey");
		const method = hasFactor ? "2fa" : "password";
		if (!methods.some((option) => option.method === method && option.available)) throw new GrantError("unsupported");
		const view: Challenge = {
			status: "verify",
			operation,
			method,
			challenge: randomUUID(),
			name: grant?.name ?? `567 Agent ${process.platform} ${randomUUID().slice(0, 12)}`,
			expiresAt: grant?.expiresAt ?? now() + lifetime,
		};
		this.pending = {
			view,
			binding: binding(account),
			deadline: now() + 300,
			encrypted: password_encryption_enabled,
			tokenId: grant?.id,
		};
		return { ...view };
	}

	private async credentials(account: Account, pending: Pending, secret: string) {
		if (pending.view.method === "2fa") {
			if (!secret.trim()) throw new GrantError("verification");
			return { code: secret.trim() };
		}
		if (!pending.encrypted) return { password: secret };
		const data = await this.send(account, "/api/user/login/encryption-key");
		const { password_encrypted, encryption_key_id } = preparePasswordLogin("", secret, {
			status: 200,
			data: { success: true, data },
		});
		if (!password_encrypted || !encryption_key_id) throw new GrantError("unsupported");
		return { password_encrypted, encryption_key_id };
	}

	private async confirm(account: Account, pending: Pending, secret: string): Promise<DeviceGrantState> {
		const { name, method, operation, expiresAt } = pending.view;
		const scope = operationScope(operation);
		const context =
			operation === "grant" ? { scopes: [...scopes], expires_at: expiresAt } : { token_id: pending.tokenId };
		const credentials = await this.credentials(account, pending, secret);
		const proof = proofSchema.safeParse(
			await this.send(account, "/api/verify", "POST", { method, scope, context, ...credentials }),
		);
		if (
			!proof.success ||
			proof.data.scope !== scope ||
			proof.data.method !== method ||
			proof.data.expires_at <= now() ||
			expiresAt <= now() ||
			expiresAt > now() + lifetime
		) {
			throw new GrantError("verification");
		}
		// Persist intent before the single mutation. Even a crash or lost response must not trigger another issue.
		const record: Grant = { account: account.key, name, expiresAt, id: pending.tokenId };
		this.save(account, record);
		try {
			if (operation === "revoke") {
				await this.send(account, `${tokensPath}/${pending.tokenId}`, "DELETE", undefined, proof.data.proof_token);
				this.save(account);
			} else {
				const data = issued.parse(
					await this.send(account, tokensPath, "POST", { name, ...context }, proof.data.proof_token),
				);
				if (
					data.item.name !== name ||
					data.item.expires_at !== expiresAt ||
					!hasExactScopes(data.item.scopes) ||
					hash(data.token) !== data.item.token_ref
				)
					throw new GrantError("uncertain");
				record.id = data.item.id;
				record.token = data.token;
				this.save(account, record);
			}
		} catch (error) {
			this.check(account);
			if (error instanceof GrantError && (error.code === "limited" || error.code === "session")) throw error;
			if (error instanceof Error && error.name === "AccountRateLimitError") throw error;
			return { status: "error", error: "uncertain", name };
		}
		this.check(account);
		return describe(operation === "grant" ? record : undefined);
	}
}

function hasExactScopes(values: string[]): boolean {
	return values.length === scopes.length && scopes.every((scope) => values.includes(scope));
}
