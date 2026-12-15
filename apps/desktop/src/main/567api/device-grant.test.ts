import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DeviceGrantService } from "./device-grant.js";

const storage = vi.hoisted(() => ({
	isEncryptionAvailable: vi.fn(() => true),
	getSelectedStorageBackend: () => "gnome_libsecret",
	encryptString: (text: string) => Buffer.from(text),
	decryptString: (data: Buffer) => data.toString(),
}));
vi.mock("electron", () => ({ safeStorage: storage }));

const origin = "https://site.invalid";
const pat = `nap_${"x".repeat(43)}`;
const tokenRef = createHash("sha256").update(pat).digest("hex");
const path = "/api/user/access_tokens";
const scopes = ["profile:read", "usage:read"];
const dirs: string[] = [];
const success = (data: unknown) => ({ status: 200, data: { success: true, data } });
const timestamp = () => Math.floor(Date.now() / 1000);
type Request = ConstructorParameters<typeof DeviceGrantService>[0]["request"];

function fixture() {
	const directory = mkdtempSync(join(tmpdir(), "desktop-device-grant-"));
	dirs.push(directory);
	const session = { origin, userId: 7, accessToken: "test-session", generation: 1 };
	const site = {
		methods: [{ method: "password", available: true }],
		encrypted: false,
		key: {} as unknown,
		proof: {} as Record<string, unknown>,
		resources: ["profile", "usage"],
		issuedScopes: scopes,
		lost: false,
		items: [] as { name: string; id: number; scopes: string[]; expires_at: number; token_ref: string }[],
	};
	const request = vi.fn<Request>(async (url, options) => {
		const endpoint = new URL(url);
		switch (endpoint.pathname) {
			case `${path}/catalog`:
				return success({
					groups: [{ resources: site.resources.map((resource) => ({ resource, actions: [{ action: "read" }] })) }],
				});
			case "/api/verify/methods":
				return success({
					scope: endpoint.searchParams.get("scope"),
					methods: site.methods,
					password_encryption_enabled: site.encrypted,
				});
			case "/api/user/login/encryption-key":
				return success(site.key);
			case "/api/verify": {
				const { scope, method } = options.body as { scope: string; method: string };
				return success({
					scope,
					method,
					proof_token: `test-${scope}`,
					expires_at: timestamp() + 60,
					...site.proof,
				});
			}
			case path: {
				if (options.method === "GET") return success({ items: site.items });
				const { name, expires_at } = options.body as { name: string; expires_at: number };
				const item = { name, id: 42, scopes: site.issuedScopes, expires_at, token_ref: tokenRef };
				site.items.push(item);
				if (site.lost) throw new Error("private diagnostic");
				return success({ item, token: pat });
			}
			case `${path}/42`:
				site.items = [];
				return success(null);
			default:
				throw new Error("Unexpected endpoint");
		}
	});
	const restart = () => new DeviceGrantService({ directory, session: () => session, request });
	const service = restart();
	async function prepare(operation: "grant" | "revoke" = "grant") {
		const state = await service.handle({ action: "prepare", operation });
		if (state.status !== "verify") throw new Error(JSON.stringify(state));
		return state;
	}
	const confirm = (challenge: string, secret = "test password") =>
		service.handle({ action: "confirm", challenge, secret });
	const file = () => join(directory, readdirSync(directory)[0]!);
	return { directory, service, site, session, request, restart, prepare, confirm, file };
}

afterEach(() => {
	vi.useRealTimers();
	storage.isEncryptionAvailable.mockReturnValue(true);
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("device grants", () => {
	it("issues only on consent, binds proof and exact expiry, and revokes using a new 2FA proof", async () => {
		const { service, site, request, prepare, confirm, file, restart } = fixture();
		expect(await service.handle({ action: "status" })).toEqual({ status: "none" });
		expect(request).not.toHaveBeenCalled();
		const start = timestamp();
		const view = await prepare();
		expect(view.expiresAt).toBeGreaterThanOrEqual(start + 30 * 86400);
		expect(view.expiresAt).toBeLessThanOrEqual(timestamp() + 30 * 86400);
		expect(request.mock.calls.map(([, o]) => o.method)).toEqual(["GET", "GET"]);
		const active = await confirm(view.challenge);
		expect(active).toEqual({ status: "active", name: view.name, expiresAt: view.expiresAt });
		const context = { scopes, expires_at: view.expiresAt };
		expect(request.mock.calls[2]?.[1].body).toEqual({
			method: "password",
			scope: "access_token.generate",
			context,
			password: "test password",
		});
		expect(request.mock.calls[3]).toEqual([
			origin + path,
			expect.objectContaining({
				method: "POST",
				body: { ...context, name: view.name },
				headers: { Authorization: "Bearer test-session", "X-Security-Proof": "test-access_token.generate" },
			}),
		]);
		const stored = readFileSync(file(), "utf8");
		expect(stored).toMatch(/^enc:v2:/);
		expect(stored).not.toContain(pat);
		expect(await restart().handle({ action: "prepare", operation: "grant" })).toEqual(active);
		expect(request).toHaveBeenCalledTimes(4);
		site.methods = [{ method: "2fa", available: true }];
		const revoke = await prepare("revoke");
		expect(await confirm(revoke.challenge, "012345")).toEqual({ status: "none" });
		expect(request.mock.calls[5]?.[1].body).toEqual({
			method: "2fa",
			scope: "access_token.revoke",
			context: { token_id: 42 },
			code: "012345",
		});
		expect(request.mock.calls[6]).toEqual([
			`${origin}${path}/42`,
			expect.objectContaining({
				method: "DELETE",
				headers: { Authorization: "Bearer test-session", "X-Security-Proof": "test-access_token.revoke" },
			}),
		]);
		expect(restart().tokenFor(`${origin}/api/user/self`)).toBeUndefined();
	});

	it("isolates origins, accounts, endpoints, expiry and invalidation across restarts", async () => {
		const { service, session, restart, prepare, confirm } = fixture();
		const view = await prepare();
		await confirm(view.challenge);
		const url = `${origin}/api/user/self`;
		for (const endpoint of ["/api/user/self", "/api/user/self/groups", "/api/log/self?page=1", "/api/log/self/stat"])
			expect(restart().tokenFor(origin + endpoint)).toBe(pat);
		for (const target of [
			origin + path,
			`${origin}/api/token/1/key`,
			"https://other.invalid/api/user/self",
			"http://site.invalid/api/user/self",
			"invalid",
		])
			expect(service.tokenFor(target)).toBeUndefined();
		session.userId++;
		expect(service.tokenFor(url)).toBeUndefined();
		session.userId--;
		session.origin = "https://other.invalid";
		expect(service.tokenFor(`${session.origin}/api/user/self`)).toBeUndefined();
		session.origin = origin;
		service.invalidate(pat);
		expect(restart().tokenFor(url)).toBeUndefined();
		expect(await restart().handle({ action: "status" })).toMatchObject({ status: "inactive" });
		vi.useFakeTimers();
		vi.setSystemTime(view.expiresAt * 1000);
		expect(await service.handle({ action: "status" })).toEqual({ status: "none" });
	});

	it("consumes consent once, even across concurrent calls and an account change", async () => {
		const { prepare, confirm, session, request, service } = fixture();
		const first = await prepare();
		await service.handle({ action: "cancel", challenge: first.challenge });
		expect(await confirm(first.challenge)).toMatchObject({ error: "verification" });
		const second = await prepare();
		session.generation++;
		expect(await confirm(second.challenge)).toMatchObject({ error: "session" });
		const third = await prepare();
		const results = await Promise.all([confirm(third.challenge), confirm(third.challenge)]);
		expect(results.map((result) => result.status)).toEqual(["active", "error"]);
		expect(await confirm(third.challenge)).toMatchObject({ error: "verification" });
		expect(request.mock.calls.filter(([, o]) => o.method === "POST")).toHaveLength(2);
	});

	it("blocks permission expansion and factor downgrades", async () => {
		const { service, site, request } = fixture();
		const prepare = () => service.handle({ action: "prepare", operation: "grant" });
		site.resources = ["profile"];
		expect(await prepare()).toMatchObject({ error: "unsupported" });
		site.resources.push("usage");
		for (const method of ["passkey", "2fa"]) {
			site.methods = [
				{ method, available: false },
				{ method: "password", available: true },
			];
			expect(await prepare()).toMatchObject({ error: "unsupported" });
		}
		expect(request.mock.calls.every(([, o]) => o.method === "GET")).toBe(true);
	});

	it("uses the existing password envelope and refuses a disabled key after encrypted negotiation", async () => {
		const { site, prepare, confirm, request } = fixture();
		site.encrypted = true;
		site.key = { enabled: false };
		expect(await confirm((await prepare()).challenge)).toMatchObject({ error: "unsupported" });
		const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
		const kid = createHash("sha256")
			.update(publicKey.export({ format: "der", type: "spki" }))
			.digest("hex")
			.slice(0, 32);
		site.key = { enabled: true, kid, public_key: publicKey.export({ format: "pem", type: "spki" }) };
		expect(await confirm((await prepare()).challenge)).toMatchObject({ status: "active" });
		const verify = request.mock.calls.filter(([url]) => url.endsWith("/api/verify"));
		expect(verify).toHaveLength(1);
		expect(verify[0]?.[1].body).toMatchObject({
			password_encrypted: expect.stringMatching(/^v2\./),
			encryption_key_id: kid,
		});
		expect(JSON.stringify(request.mock.calls)).not.toContain("test password");
	});

	it.each([{ expires_at: 1 }, { method: "session" }, { scope: "access_token.revoke" }, { proof_token: "" }])(
		"rejects invalid proof %j",
		async (proof) => {
			const { site, prepare, confirm, request } = fixture();
			site.proof = proof;
			expect(await confirm((await prepare()).challenge)).toMatchObject({ error: "verification" });
			expect(request).toHaveBeenCalledTimes(3);
		},
	);

	it("recovers a lost result by list only, with revocation as the only next mutation", async () => {
		const { site, prepare, confirm, request, restart } = fixture();
		site.lost = true;
		const view = await prepare();
		const uncertain = { status: "error", error: "uncertain", name: view.name };
		expect(await confirm(view.challenge)).toEqual(uncertain);
		const next = restart();
		expect(await next.handle({ action: "prepare", operation: "grant" })).toEqual(uncertain);
		expect(await next.handle({ action: "refresh" })).toMatchObject({ status: "inactive" });
		expect(await next.handle({ action: "prepare", operation: "grant" })).toMatchObject({ status: "inactive" });
		expect(request.mock.calls.filter(([url]) => url === origin + path).map(([, o]) => o.method)).toEqual([
			"POST",
			"GET",
		]);
	});

	it("fails closed on locked, plaintext or malformed storage", async () => {
		const { service, directory, request } = fixture();
		storage.isEncryptionAvailable.mockReturnValue(false);
		expect(await service.handle({ action: "prepare", operation: "grant" })).toMatchObject({ error: "storage" });
		storage.isEncryptionAvailable.mockReturnValue(true);
		const key = createHash("sha256").update(`${origin}:7`).digest("hex");
		writeFileSync(join(directory, `device-grant-${key}.enc`), pat);
		expect(await service.handle({ action: "status" })).toMatchObject({ error: "storage" });
		expect(request).not.toHaveBeenCalled();
	});

	it("rejects unexpected extra scopes and suppresses retries on rate limits", async () => {
		const { site, service, prepare, confirm, request } = fixture();
		request.mockResolvedValueOnce({ status: 429, data: { success: false } });
		expect(await service.handle({ action: "prepare", operation: "grant" })).toMatchObject({ error: "limited" });
		expect(request).toHaveBeenCalledTimes(1);
		site.issuedScopes = [...scopes, "api_key:read"];
		expect(await confirm((await prepare()).challenge)).toMatchObject({ error: "uncertain" });
		expect(service.tokenFor(`${origin}/api/user/self`)).toBeUndefined();
	});

	it("keeps a rejected token disabled when an earlier list check completes late", async () => {
		const { service, request, site, restart, prepare, confirm } = fixture();
		await confirm((await prepare()).challenge);
		let finish!: () => void;
		request.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = () => resolve(success({ items: site.items }));
				}),
		);
		const check = service.handle({ action: "refresh" });
		service.invalidate(pat);
		finish();
		expect(await check).toMatchObject({ status: "inactive" });
		expect(restart().tokenFor(`${origin}/api/user/self`)).toBeUndefined();
	});

	it("stops before issuance if the account changes during verification", async () => {
		const { session, request, prepare, confirm } = fixture();
		const view = await prepare();
		request.mockImplementationOnce(async () => {
			session.userId++;
			return success({
				scope: "access_token.generate",
				method: "password",
				expires_at: timestamp() + 60,
				proof_token: "test-proof",
			});
		});
		expect(await confirm(view.challenge)).toEqual({ status: "error", error: "session" });
		expect(request).toHaveBeenCalledTimes(3);
	});
});
