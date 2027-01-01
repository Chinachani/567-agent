import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeRelay, RemoteConnection } from "@567agent/remote-control";
import { describe, expect, it, vi } from "vitest";
import zhMain from "../../shared/i18n/locales/zh/main.json";
import type { DesktopVisibleConversation } from "../../shared/visible-conversation.js";
import { getDesktopUserQuestionBroker } from "../conversations/user-question-broker.js";

vi.mock("../logger.js", () => ({ getAppLogger: () => ({ info: () => {}, warn: () => {} }) }));

vi.mock("../i18n/index.js", () => ({
	mainT: (key: string) =>
		key === "remote.modelConnectionInterrupted" ? zhMain.remote.modelConnectionInterrupted : key,
}));

import { DesktopRemoteConnector, type DesktopRemoteOperations } from "./desktop-remote-connector.js";
import { RemotePromptLedger } from "./remote-prompt-ledger.js";
import { RemotePromptRecovery } from "./remote-prompt-recovery.js";

describe("DesktopRemoteConnector", () => {
	it("admits a concurrent session-less retry once and acknowledges it across a desktop restart", async () => {
		const root = await mkdtemp(join(tmpdir(), "remote-connector-receipts-"));
		const relay = new FakeRelay();
		const capabilities = { chat: true, sessionRead: true };
		let mobile = new RemoteConnection(relay.createTransport("receipts", "mobile"), {
			role: "mobile",
			deviceId: "phone",
			deviceName: "Phone",
			capabilities,
		});
		const createSession = vi.fn(async () => ({ sessionId: "session-new" }));
		const prompt = vi.fn(async function* () {
			yield { type: "state" as const, payload: { state: "completed" } };
		});
		const operations: DesktopRemoteOperations = {
			listSessions: async () => [],
			createSession,
			openSession: async (sessionId) => ({ sessionId }),
			prompt,
			abort: async () => undefined,
			resume: async () => undefined,
			diagnostics: async () => ({}),
		};
		function makeConnector(ledgerRoot = root) {
			return new DesktopRemoteConnector(
				new RemoteConnection(relay.createTransport("receipts", "desktop"), {
					role: "desktop",
					deviceId: "pc",
					deviceName: "PC",
					capabilities,
				}),
				operations,
				new RemotePromptRecovery(new RemotePromptLedger(ledgerRoot)),
			);
		}
		let connector = makeConnector();
		const payload = { text: "hello", turnId: "retry-id" };
		const admitted = { accepted: true, sessionId: "session-new", turnId: "retry-id" };
		try {
			let completed = false;
			mobile.onEvent((event) => {
				if (event.type === "remote-event" && event.event.name === "session.state") completed = true;
			});
			await mobile.connect();
			await connector.start();
			await expect(
				Promise.all([mobile.request("session.prompt", payload), mobile.request("session.prompt", payload)]),
			).resolves.toEqual([admitted, admitted]);
			await waitFor(() => completed);
			await connector.stop();
			await mobile.connect();
			connector = makeConnector();
			await connector.start();
			await expect(
				mobile.request("session.turn.read", { turnId: payload.turnId }, "session-new"),
			).resolves.toMatchObject({
				found: true,
				state: "completed",
				historyRequired: true,
			});
			await expect(mobile.request("session.turn.read", { turnId: payload.turnId })).resolves.toMatchObject({
				found: true,
				sessionId: "session-new",
				state: "completed",
				historyRequired: true,
			});
			await expect(mobile.request("session.prompt", payload)).resolves.toEqual(admitted);
			await expect(mobile.request("session.prompt", { ...payload, text: "changed" })).rejects.toThrow(
				"different request",
			);
			expect(createSession).toHaveBeenCalledOnce();
			expect(prompt).toHaveBeenCalledOnce();

			await connector.stop();
			await mobile.close();
			mobile = new RemoteConnection(relay.createTransport("receipts", "mobile"), {
				role: "mobile",
				deviceId: "different-phone",
				deviceName: "Another phone",
				capabilities,
			});
			await mobile.connect();
			connector = makeConnector();
			await connector.start();
			const receiptRequest = { turnId: payload.turnId, supportsUncertainReceipt: true };
			await expect(mobile.request("session.turn.read", receiptRequest)).resolves.toEqual({
				found: false,
				eventCursor: expect.any(Object),
			});
			await expect(mobile.request("session.turn.read", receiptRequest, "session-new")).resolves.toEqual({
				found: false,
				eventCursor: expect.any(Object),
			});
			await expect(mobile.request("session.prompt", payload)).rejects.toThrow("different request");
			await connector.stop();
			await mobile.connect();
			const inaccessibleRoot = join(root, "regular-file");
			await writeFile(inaccessibleRoot, "cannot persist a receipt here");
			connector = makeConnector(inaccessibleRoot);
			await connector.start();
			await expect(mobile.request("session.prompt", { ...payload, turnId: "new" }, "session-new")).rejects.toThrow();
			expect(prompt).toHaveBeenCalledOnce();
		} finally {
			await connector.stop();
			await mobile.close();
			await rm(root, { recursive: true, force: true });
		}
	});

	it("keeps old scene toolbox entries inert across the paired RPC while normal skill installation still works", async () => {
		const relay = new FakeRelay();
		const mobile = new RemoteConnection(relay.createTransport("retired-toolbox", "mobile"), {
			role: "mobile",
			deviceId: "phone",
			deviceName: "Phone",
			capabilities: { chat: true, sessionRead: true },
		});
		const desktop = new RemoteConnection(relay.createTransport("retired-toolbox", "desktop"), {
			role: "desktop",
			deviceId: "pc",
			deviceName: "PC",
			capabilities: { chat: true, sessionRead: true },
		});
		const install = vi.fn(async () => {});
		const connector = new DesktopRemoteConnector(desktop, {
			listSessions: async () => [],
			createSession: async () => ({ sessionId: "s" }),
			openSession: async (sessionId) => ({ sessionId }),
			prompt: async function* () {},
			abort: async () => {},
			resume: async () => {},
			diagnostics: async () => ({}),
			readToolbox: async () =>
				["skill", "scene"].map((type) => ({
					slug: "review",
					name: "Review",
					type: type as "skill" | "scene",
					description: "",
					version: "1",
					author: "",
					category: "",
					tags: [],
					installed: false,
					installable: true,
				})),
			installToolbox: install,
		});
		await mobile.connect();
		await connector.start();
		try {
			await expect(mobile.request("toolbox.list")).resolves.toMatchObject({
				abilities: [expect.objectContaining({ type: "skill" })],
			});
			await expect(mobile.request("toolbox.install", { type: "scene", slug: "review" })).rejects.toThrow(
				/电脑端操作失败/,
			);
			expect(install).not.toHaveBeenCalled();
			await mobile.request("toolbox.install", { type: "skill", slug: "review" });
			expect(install).toHaveBeenCalledWith("skill", "review");
		} finally {
			await connector.stop();
			await mobile.close();
		}
	});
	it("returns byte-bounded history through the real RPC and follows cursors without dropping short pages", async () => {
		const relay = new FakeRelay();
		const mobile = new RemoteConnection(relay.createTransport("pair-history", "mobile"), {
			role: "mobile",
			deviceId: "phone",
			deviceName: "Phone",
			capabilities: { chat: true, sessionRead: true },
		});
		const desktop = new RemoteConnection(relay.createTransport("pair-history", "desktop"), {
			role: "desktop",
			deviceId: "desktop",
			deviceName: "Desktop",
			capabilities: { chat: true, sessionRead: true },
		});
		const source = Array.from({ length: 7 }, (_, index) => ({
			id: `m-${index}`,
			role: "assistant" as const,
			text: '中文\n"😀'.repeat(25000),
			timestamp: index,
		}));
		const operations: DesktopRemoteOperations = {
			listSessions: async () => [],
			createSession: async () => ({ sessionId: "s" }),
			openSession: async (sessionId) => ({ sessionId }),
			prompt: async function* () {},
			abort: async () => {},
			resume: async () => {},
			diagnostics: async () => ({}),
			readHistory: async (_id, offset, limit) => source.slice(offset, offset + limit),
		};
		const connector = new DesktopRemoteConnector(desktop, operations);
		await mobile.connect();
		await connector.start();
		const ids: string[] = [];
		let offset = 0;
		try {
			for (;;) {
				const page = (await mobile.request("session.history", { offset, limit: 40, boundedPages: true }, "s")) as {
					messages: typeof source;
					hasMore: boolean;
					nextOffset: number;
				};
				expect(Buffer.byteLength(JSON.stringify(page), "utf8")).toBeLessThan(900000);
				ids.push(...page.messages.map((message) => message.id));
				if (!page.hasMore) break;
				expect(page.nextOffset).toBeGreaterThan(offset);
				offset = page.nextOffset;
			}
			expect(ids).toEqual(source.map((message) => message.id));
		} finally {
			await connector.stop();
			await mobile.close();
		}
	});

	it("blocks a second migration and cancels an archive while desktop approval is pending", async () => {
		const relay = new FakeRelay();
		const mobile = new RemoteConnection(relay.createTransport("pair-migration-pending", "mobile"), {
			role: "mobile",
			deviceId: "phone-pending",
			deviceName: "Phone",
			capabilities: { chat: true, sessionRead: true },
		});
		const desktop = new RemoteConnection(relay.createTransport("pair-migration-pending", "desktop"), {
			role: "desktop",
			deviceId: "desktop-pending",
			deviceName: "Desktop",
			capabilities: { chat: true, sessionRead: true },
		});
		let resolveApproval!: (accepted: boolean) => void;
		const approval = new Promise<boolean>((resolve) => {
			resolveApproval = resolve;
		});
		let imported = false;
		const operations: DesktopRemoteOperations = {
			listSessions: async () => [],
			createSession: async () => ({ sessionId: "session" }),
			openSession: async (sessionId) => ({ sessionId }),
			prompt: async function* () {},
			abort: async () => undefined,
			resume: async () => undefined,
			diagnostics: async () => ({}),
			canReceiveSessionMigration: true,
			confirmSessionMigrationArchive: async () => approval,
			receiveEncryptedSessionMigrationArchive: async () => {
				imported = true;
				return {};
			},
		};
		const connector = new DesktopRemoteConnector(desktop, operations);
		await mobile.connect();
		await connector.start();
		const bytes = Buffer.from("encrypted archive");
		await mobile.request("session.migration.receive.start", {
			transferId: "migration_pending_1",
			totalBytes: bytes.length,
			sha256: createHash("sha256").update(bytes).digest("hex"),
		});
		await mobile.request("session.migration.receive.chunk", {
			transferId: "migration_pending_1",
			index: 0,
			dataBase64: bytes.toString("base64"),
		});
		const finish = mobile.request("session.migration.receive.finish", { transferId: "migration_pending_1" });
		await new Promise((resolve) => setTimeout(resolve, 0));
		await expect(
			mobile.request("session.migration.receive.start", {
				transferId: "migration_pending_2",
				totalBytes: bytes.length,
				sha256: createHash("sha256").update(bytes).digest("hex"),
			}),
		).rejects.toThrow("电脑端仍有一个会话备份确认窗口");
		await expect(
			mobile.request("session.migration.receive.cancel", { transferId: "migration_pending_1" }),
		).resolves.toEqual({ cancelled: true });
		resolveApproval(true);
		await expect(finish).resolves.toEqual({ accepted: false, cancelled: true });
		await expect(
			mobile.request("session.migration.receive.import", {
				transferId: "migration_pending_1",
				passphrase: "secure-password",
			}),
		).rejects.toThrow();
		expect(imported).toBe(false);
		await connector.stop();
		await mobile.close();
	});

	it("does not respond to a migration approval that arrives after the connector stops", async () => {
		const relay = new FakeRelay();
		const mobile = new RemoteConnection(relay.createTransport("pair-migration-stop", "mobile"), {
			role: "mobile",
			deviceId: "phone-stop",
			deviceName: "Phone",
			capabilities: { chat: true, sessionRead: true },
		});
		const desktop = new RemoteConnection(relay.createTransport("pair-migration-stop", "desktop"), {
			role: "desktop",
			deviceId: "desktop-stop",
			deviceName: "Desktop",
			capabilities: { chat: true, sessionRead: true },
		});
		let resolveApproval!: (accepted: boolean) => void;
		const approval = new Promise<boolean>((resolve) => {
			resolveApproval = resolve;
		});
		const operations: DesktopRemoteOperations = {
			listSessions: async () => [],
			createSession: async () => ({ sessionId: "session" }),
			openSession: async (sessionId) => ({ sessionId }),
			prompt: async function* () {},
			abort: async () => undefined,
			resume: async () => undefined,
			diagnostics: async () => ({}),
			canReceiveSessionMigration: true,
			confirmSessionMigrationArchive: async () => approval,
			receiveEncryptedSessionMigrationArchive: async () => ({}),
		};
		const connector = new DesktopRemoteConnector(desktop, operations);
		await mobile.connect();
		await connector.start();
		const bytes = Buffer.from("encrypted archive");
		await mobile.request("session.migration.receive.start", {
			transferId: "migration_stop_1",
			totalBytes: bytes.length,
			sha256: createHash("sha256").update(bytes).digest("hex"),
		});
		await mobile.request("session.migration.receive.chunk", {
			transferId: "migration_stop_1",
			index: 0,
			dataBase64: bytes.toString("base64"),
		});
		const respond = vi.spyOn(desktop, "respond");
		const finish = mobile
			.request("session.migration.receive.finish", { transferId: "migration_stop_1" })
			.catch(() => undefined);
		await new Promise((resolve) => setTimeout(resolve, 0));

		await connector.stop();
		resolveApproval(true);
		await finish;
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(respond).not.toHaveBeenCalled();
		await mobile.close();
	});

	it("returns a specific permission message when no desktop session root can be read", async () => {
		const relay = new FakeRelay();
		const mobile = new RemoteConnection(relay.createTransport("pair-session-root-error", "mobile"), {
			role: "mobile",
			deviceId: "phone-roots",
			deviceName: "Phone",
			capabilities: { chat: true, sessionRead: true },
		});
		const desktop = new RemoteConnection(relay.createTransport("pair-session-root-error", "desktop"), {
			role: "desktop",
			deviceId: "desktop-roots",
			deviceName: "Desktop",
			capabilities: { chat: true, sessionRead: true },
		});
		const operations: DesktopRemoteOperations = {
			listSessions: async () => [],
			listSessionCatalog: async () => {
				throw Object.assign(new Error("all roots failed"), { code: "SESSION_ROOTS_UNAVAILABLE" });
			},
			createSession: async () => ({ sessionId: "session" }),
			openSession: async (sessionId) => ({ sessionId }),
			prompt: async function* () {},
			abort: async () => undefined,
			resume: async () => undefined,
			diagnostics: async () => ({}),
		};
		const connector = new DesktopRemoteConnector(desktop, operations);
		await mobile.connect();
		await connector.start();

		await expect(mobile.request("session.list")).rejects.toThrow(
			"无法读取电脑端会话目录，请检查应用对会话目录的访问权限后重试",
		);

		await connector.stop();
		await mobile.close();
	});

	it("exposes desktop model selection and preserves the retry target", async () => {
		const relay = new FakeRelay();
		const mobile = new RemoteConnection(relay.createTransport("pair-models", "mobile"), {
			role: "mobile",
			deviceId: "phone-models",
			deviceName: "Phone",
			capabilities: { chat: true, sessionRead: true },
			connectionId: "mobile-models",
		});
		const desktop = new RemoteConnection(relay.createTransport("pair-models", "desktop"), {
			role: "desktop",
			deviceId: "desktop-models",
			deviceName: "Desktop",
			capabilities: { chat: true, sessionRead: true },
			connectionId: "desktop-models",
		});
		let selectedModel: string | null = null;
		let retryArguments: unknown[] = [];
		const operations: DesktopRemoteOperations = {
			listSessions: async () => [],
			createSession: async () => ({ sessionId: "session-models" }),
			openSession: async (sessionId) => ({ sessionId }),
			readModels: () => ({
				currentModelId: selectedModel,
				currentModelUnavailable: selectedModel === null,
				lastUserMessageId: "user-turn-1",
				models: [{ id: "provider/model-b", providerName: "provider", groupName: "Team A" }],
			}),
			assertPromptModel: () => {
				if (selectedModel === null) {
					throw Object.assign(new Error("Model unavailable"), { code: "MODEL_UNAVAILABLE" });
				}
			},
			selectModel: async (_sessionId, modelKey) => {
				selectedModel = modelKey;
			},
			prompt: async function* (...args) {
				retryArguments = args;
				yield { type: "state", payload: { state: "completed" } };
			},
			abort: async () => undefined,
			resume: async () => undefined,
			diagnostics: async () => ({}),
		};
		const connector = new DesktopRemoteConnector(desktop, operations);
		await mobile.connect();
		await connector.start();

		await expect(mobile.request("session.create")).resolves.toMatchObject({
			sessionId: "session-models",
			modelCatalog: {
				currentModelId: null,
				currentModelUnavailable: true,
				models: [{ id: "provider/model-b", providerName: "provider", groupName: "Team A" }],
			},
		});
		await expect(mobile.request("session.models", {}, "session-models")).resolves.toMatchObject({
			currentModelId: null,
			currentModelUnavailable: true,
		});
		const retry = {
			text: "redo",
			turnId: "retry-model",
			retryPreviousTurn: true,
			retryTargetMessageId: "user-turn-1",
		};
		await expect(mobile.request("session.prompt", retry, "session-models")).rejects.toThrow("模型已不可用");
		expect(retryArguments).toEqual([]);
		await expect(
			mobile.request("session.model.select", { modelKey: "provider/model-b" }, "session-models"),
		).resolves.toMatchObject({
			currentModelId: "provider/model-b",
			currentModelUnavailable: false,
			models: [{ groupName: "Team A" }],
		});
		await mobile.request("session.prompt", retry, "session-models");
		await waitFor(() => retryArguments.length > 0);
		expect(selectedModel).toBe("provider/model-b");
		expect(retryArguments).toEqual(["session-models", "redo", true, "user-turn-1", { images: [], refs: [] }]);

		await connector.stop();
		await mobile.close();
	});

	it("maps protocol requests to desktop operations and streams events", async () => {
		const relay = new FakeRelay();
		const mobile = new RemoteConnection(relay.createTransport("pair-1", "mobile"), {
			role: "mobile",
			deviceId: "phone-1",
			deviceName: "Phone",
			capabilities: { chat: true, sessionRead: true },
			connectionId: "mobile-connection",
		});
		const desktop = new RemoteConnection(relay.createTransport("pair-1", "desktop"), {
			role: "desktop",
			deviceId: "desktop-1",
			deviceName: "Desktop",
			capabilities: { chat: true, sessionRead: true },
			connectionId: "desktop-connection",
		});
		const operations: DesktopRemoteOperations = {
			listSessions: async () => [{ id: "session-1", title: "Project" }],
			createSession: async () => ({ sessionId: "session-new" }),
			openSession: async (sessionId) => ({ sessionId }),
			prompt: async function* (_sessionId, text) {
				yield { type: "delta", text: `reply:${text}` };
				yield { type: "state", payload: { state: "completed" } };
			},
			abort: async () => undefined,
			resume: async () => undefined,
			diagnostics: async () => ({ state: "online" }),
		};
		const connector = new DesktopRemoteConnector(desktop, operations);
		const events: unknown[] = [];
		mobile.onEvent((event) => {
			if (event.type === "remote-event") events.push(event.event.payload);
		});

		await mobile.connect();
		await connector.start();
		await expect(mobile.request("session.list")).resolves.toEqual({
			sessions: [{ id: "session-1", title: "Project" }],
			supportedMethods: ["session.create", "session.turn.read"],
		});
		await expect(mobile.request("session.prompt", { text: "hello" })).resolves.toEqual({
			accepted: true,
			turnId: expect.any(String),
			sessionId: "session-new",
		});
		await waitFor(() => events.length === 2);
		expect(events).toEqual([{ kind: "delta", text: "reply:hello" }, { state: "completed" }]);

		await connector.stop();
	});

	it("receives a checksummed encrypted archive only when LAN transfer is enabled", async () => {
		const relay = new FakeRelay();
		const mobile = new RemoteConnection(relay.createTransport("pair-migration", "mobile"), {
			role: "mobile",
			deviceId: "phone-migration",
			deviceName: "Phone",
			capabilities: { chat: true, sessionRead: true },
			connectionId: "mobile-migration",
		});
		const desktop = new RemoteConnection(relay.createTransport("pair-migration", "desktop"), {
			role: "desktop",
			deviceId: "desktop-migration",
			deviceName: "Desktop",
			capabilities: { chat: true, sessionRead: true },
			connectionId: "desktop-migration",
		});
		let imported: { bytes: Buffer; passphrase: string } | undefined;
		let desktopApproved = false;
		const operations: DesktopRemoteOperations = {
			listSessions: async () => [],
			createSession: async () => ({ sessionId: "session-new" }),
			openSession: async (sessionId) => ({ sessionId }),
			prompt: async function* () {},
			abort: async () => undefined,
			resume: async () => undefined,
			diagnostics: async () => ({}),
			canReceiveSessionMigration: true,
			confirmSessionMigrationArchive: async () => {
				desktopApproved = true;
				return true;
			},
			receiveEncryptedSessionMigrationArchive: async (bytes, passphrase) => {
				expect(desktopApproved).toBe(true);
				imported = { bytes: Buffer.from(bytes), passphrase };
				return { importedSessions: 1 };
			},
		};
		const connector = new DesktopRemoteConnector(desktop, operations);
		await mobile.connect();
		await connector.start();
		await expect(mobile.request("session.list")).resolves.toMatchObject({
			supportedMethods: expect.arrayContaining([
				"session.migration.receive.start",
				"session.migration.receive.chunk",
				"session.migration.receive.finish",
				"session.migration.receive.import",
			]),
		});
		const bytes = Buffer.from("encrypted archive");
		await mobile.request("session.migration.receive.start", {
			transferId: "transfer_migration_1",
			totalBytes: bytes.length,
			sha256: createHash("sha256").update(bytes).digest("hex"),
		});
		await mobile.request("session.migration.receive.chunk", {
			transferId: "transfer_migration_1",
			index: 0,
			dataBase64: bytes.toString("base64"),
		});
		await expect(
			mobile.request("session.migration.receive.finish", {
				transferId: "transfer_migration_1",
			}),
		).resolves.toEqual({ accepted: true });
		await mobile.request("session.migration.receive.import", {
			transferId: "transfer_migration_1",
			passphrase: "secure-password",
		});
		expect(imported).toEqual({ bytes, passphrase: "secure-password" });
		await connector.stop();
	});

	it("returns the migration import detail instead of a generic remote operation error", async () => {
		const relay = new FakeRelay();
		const mobile = new RemoteConnection(relay.createTransport("pair-migration-error", "mobile"), {
			role: "mobile",
			deviceId: "phone-migration-error",
			deviceName: "Phone",
			capabilities: { chat: true, sessionRead: true },
		});
		const desktop = new RemoteConnection(relay.createTransport("pair-migration-error", "desktop"), {
			role: "desktop",
			deviceId: "desktop-migration-error",
			deviceName: "Desktop",
			capabilities: { chat: true, sessionRead: true },
		});
		const operations: DesktopRemoteOperations = {
			listSessions: async () => [],
			createSession: async () => ({ sessionId: "session-new" }),
			openSession: async (sessionId) => ({ sessionId }),
			prompt: async function* () {},
			abort: async () => undefined,
			resume: async () => undefined,
			diagnostics: async () => ({}),
			canReceiveSessionMigration: true,
			confirmSessionMigrationArchive: async () => true,
			receiveEncryptedSessionMigrationArchive: async () => {
				throw Object.assign(new Error("message 2 (assistant): invalid record schema"), {
					code: "SESSION_MIGRATION_IMPORT_FAILED",
				});
			},
		};
		const connector = new DesktopRemoteConnector(desktop, operations);
		await mobile.connect();
		await connector.start();
		const bytes = Buffer.from("encrypted archive");
		await mobile.request("session.migration.receive.start", {
			transferId: "transfer_migration_error",
			totalBytes: bytes.length,
			sha256: createHash("sha256").update(bytes).digest("hex"),
		});
		await mobile.request("session.migration.receive.chunk", {
			transferId: "transfer_migration_error",
			index: 0,
			dataBase64: bytes.toString("base64"),
		});
		await mobile.request("session.migration.receive.finish", { transferId: "transfer_migration_error" });

		await expect(
			mobile.request("session.migration.receive.import", {
				transferId: "transfer_migration_error",
				passphrase: "secure-password",
			}),
		).rejects.toMatchObject({
			message: expect.stringContaining("电脑端导入会话备份失败：message 2 (assistant): invalid record schema"),
		});
		await connector.stop();
	});

	it("cancels an in-flight remote suggestion request", async () => {
		const relay = new FakeRelay();
		const mobile = new RemoteConnection(relay.createTransport("pair-cancel-suggestions", "mobile"), {
			role: "mobile",
			deviceId: "phone-cancel",
			deviceName: "Phone",
			capabilities: { chat: true, sessionRead: true },
			connectionId: "mobile-cancel",
			now: () => 10,
		});
		const desktop = new RemoteConnection(relay.createTransport("pair-cancel-suggestions", "desktop"), {
			role: "desktop",
			deviceId: "desktop-cancel",
			deviceName: "Desktop",
			capabilities: { chat: true, sessionRead: true },
			connectionId: "desktop-cancel",
		});
		let suggestionSignal: AbortSignal | undefined;
		let suggestionRequestId: string | undefined;
		desktop.onEvent((event) => {
			if (event.type === "remote-request" && event.request.method === "session.suggestions") {
				suggestionRequestId = event.request.requestId;
			}
		});
		const operations: DesktopRemoteOperations = {
			listSessions: async () => [],
			createSession: async () => ({ sessionId: "session-cancel" }),
			openSession: async (sessionId) => ({ sessionId }),
			readSuggestions: async (_sessionId, signal) => {
				suggestionSignal = signal;
				return await new Promise<readonly string[]>((_resolve, reject) => {
					signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
				});
			},
			prompt: async function* () {},
			abort: async () => undefined,
			resume: async () => undefined,
			diagnostics: async () => ({}),
		};
		const connector = new DesktopRemoteConnector(desktop, operations);
		await mobile.connect();
		await connector.start();
		await expect(mobile.request("session.list")).resolves.toMatchObject({
			supportedMethods: ["session.create", "session.turn.read", "session.suggestions", "session.suggestions.cancel"],
		});

		const suggestions = mobile.request("session.suggestions", undefined, "session-cancel");
		await waitFor(() => suggestionSignal !== undefined && suggestionRequestId !== undefined);
		await mobile.request("session.suggestions.cancel", { requestId: suggestionRequestId }, "another-session");
		expect(suggestionSignal?.aborted).toBe(false);
		await mobile.request("session.suggestions.cancel", { requestId: suggestionRequestId }, "session-cancel");
		await waitFor(() => suggestionSignal?.aborted === true);

		await mobile.close();
		await expect(suggestions).rejects.toThrow();
		await connector.stop();
	});

	it.each([
		["AI_AUTHENTICATION_FAILED", "unauthorized", "电脑端模型认证失败，请检查默认模型和 API 密钥"],
		["AI_TRANSPORT_FAILED", "internal_error", "电脑与模型服务的连接中断，消息已保留。请检查电脑网络或稍后重试。"],
	])("maps provider failure %s without exposing provider messages", async (failureCode, remoteCode, message) => {
		const relay = new FakeRelay();
		const mobile = new RemoteConnection(relay.createTransport("pair-auth", "mobile"), {
			role: "mobile",
			deviceId: "phone-1",
			deviceName: "Phone",
			capabilities: { chat: true, sessionRead: true },
			connectionId: "mobile-auth-connection",
		});
		const desktop = new RemoteConnection(relay.createTransport("pair-auth", "desktop"), {
			role: "desktop",
			deviceId: "desktop-1",
			deviceName: "Desktop",
			capabilities: { chat: true, sessionRead: true },
			connectionId: "desktop-auth-connection",
		});
		const operations: DesktopRemoteOperations = {
			listSessions: async () => [],
			createSession: async () => ({ sessionId: "session-new" }),
			openSession: async (sessionId) => ({ sessionId }),
			prompt: async function* () {
				yield { type: "state", payload: { state: "running" } };
				throw Object.assign(new Error("invalid key suffix: sensitive"), {
					code: "TURN_FAILED",
					details: {
						code: failureCode,
						retryable: false,
						origin: "provider",
					},
				});
			},
			abort: async () => undefined,
			resume: async () => undefined,
			diagnostics: async () => ({}),
		};
		const connector = new DesktopRemoteConnector(desktop, operations);
		const errors: unknown[] = [];
		mobile.onEvent((event) => {
			if (event.type === "remote-event" && event.event.name === "session.state") errors.push(event.event.payload);
		});

		await mobile.connect();
		await connector.start();
		await expect(mobile.request("session.prompt", { text: "hello" })).resolves.toEqual({
			accepted: true,
			turnId: expect.any(String),
			sessionId: "session-new",
		});
		await waitFor(() => errors.some((value) => (value as { state?: string }).state === "error"));
		expect(errors.at(-1)).toEqual({
			state: "error",
			code: remoteCode,
			message,
		});

		await connector.stop();
		await mobile.close();
	});

	it("keeps a remote turn alive while waiting for a user answer", async () => {
		const relay = new FakeRelay();
		const mobile = new RemoteConnection(relay.createTransport("pair-question", "mobile"), {
			role: "mobile",
			deviceId: "phone-1",
			deviceName: "Phone",
			capabilities: { chat: true, sessionRead: true },
			connectionId: "mobile-question-connection",
		});
		const desktop = new RemoteConnection(relay.createTransport("pair-question", "desktop"), {
			role: "desktop",
			deviceId: "desktop-1",
			deviceName: "Desktop",
			capabilities: { chat: true, sessionRead: true },
			connectionId: "desktop-question-connection",
		});
		let receivedAnswer: unknown;
		const operations: DesktopRemoteOperations = {
			listSessions: async () => [],
			createSession: async () => ({ sessionId: "session-question" }),
			openSession: async (sessionId) => ({ sessionId }),
			prompt: async function* (sessionId) {
				const broker = getDesktopUserQuestionBroker();
				const endTurn = broker.beginRemoteTurn(sessionId);
				try {
					const answer = await broker.handle({
						sessionId,
						requestId: "question-1",
						questions: [{ question: "继续吗？", header: "确认", options: [{ label: "继续", description: "" }] }],
					});
					receivedAnswer = answer;
					yield { type: "delta", text: `continued:${answer.answers.length}` };
					yield { type: "state", payload: { state: "completed" } };
				} finally {
					endTurn();
				}
			},
			abort: async () => undefined,
			canInteract: (id, pairingId) => id === "session-question" && pairingId === "pair-question",
			checkInteractionAccess: async () => undefined,
			resume: async () => undefined,
			diagnostics: async () => ({}),
		};
		const connector = new DesktopRemoteConnector(desktop, operations, undefined, "pair-question");
		const events: unknown[] = [];
		mobile.onEvent((event) => {
			if (event.type === "remote-event") events.push(event.event.payload);
		});

		await mobile.connect();
		await connector.start();
		await expect(mobile.request("session.prompt", { text: "hello" })).resolves.toEqual({
			accepted: true,
			turnId: expect.any(String),
			sessionId: "session-question",
		});
		await waitFor(() => events.some((value) => (value as { kind?: string }).kind === "question"));
		await expect(
			mobile.request(
				"session.respond",
				{
					requestId: "question-1",
					cancelled: false,
					answers: [{ question: "继续吗？", answers: ["继续"] }],
				},
				"session-question",
			),
		).resolves.toEqual({ responded: true });
		await waitFor(
			() =>
				events.includes({ kind: "delta", text: "continued:1" }) ||
				events.some((value) => (value as { text?: string }).text === "continued:1"),
		);
		expect(receivedAnswer).toMatchObject({
			cancelled: false,
			answers: [{ question: "继续吗？", answers: ["继续"] }],
		});

		await connector.stop();
		await mobile.close();
	});
});

async function waitFor(predicate: () => boolean): Promise<void> {
	const deadline = Date.now() + 3_000;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error("condition was not met");
}

it("keeps interaction live during slow reads and discards the disconnected phone's backlog", async () => {
	const relay = new FakeRelay();
	const capabilities = { chat: true, sessionRead: true };
	const mobile = new RemoteConnection(relay.createTransport("slow", "mobile"), {
		role: "mobile",
		deviceId: "phone",
		deviceName: "Phone",
		capabilities,
	});
	const desktop = new RemoteConnection(relay.createTransport("slow", "desktop"), {
		role: "desktop",
		deviceId: "pc",
		deviceName: "PC",
		capabilities,
	});
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const read = vi.fn(async () => {
		await gate;
		return [];
	});
	const connector = new DesktopRemoteConnector(desktop, {
		listSessions: read,
		createSession: async () => ({ sessionId: "s" }),
		openSession: async (sessionId) => ({ sessionId }),
		prompt: async function* () {},
		abort: async () => {},
		resume: async () => {},
		diagnostics: async () => ({}),
	});
	try {
		await mobile.connect();
		await connector.start();
		const pending = Promise.allSettled(Array.from({ length: 20 }, () => mobile.request("session.list")));
		await expect(mobile.request("session.context", { extensionMethod: "file.read" }, "s")).resolves.toMatchObject({
			extensionError: { code: "busy", retryable: true, message: "remote.readsBusy" },
		});
		await expect(mobile.request("session.abort", {}, "s")).resolves.toEqual({ aborted: true });
		expect(read).toHaveBeenCalledTimes(4);
		await mobile.close();
		expect((await pending).every((item) => item.status === "rejected")).toBe(true);
		await mobile.connect();
		await desktop.connect();
		release();
		await expect(mobile.request("session.list")).resolves.toMatchObject({ sessions: [] });
		expect(read).toHaveBeenCalledTimes(5);
	} finally {
		release();
		await connector.stop();
		await mobile.close();
	}
});

it("pushes only changed current-conversation facts through the paired event channel and stops with the connector", async () => {
	vi.useFakeTimers();
	const relay = new FakeRelay();
	const mobile = new RemoteConnection(relay.createTransport("handoff", "mobile"), {
		role: "mobile",
		deviceId: "phone",
		deviceName: "Phone",
		capabilities: { chat: true, sessionRead: true },
	});
	const desktop = new RemoteConnection(relay.createTransport("handoff", "desktop"), {
		role: "desktop",
		deviceId: "pc",
		deviceName: "PC",
		capabilities: { chat: true, sessionRead: true },
	});
	const facts: unknown[] = [];
	mobile.onEvent((event) => {
		if (event.type === "remote-event" && event.event.name === "device.status") facts.push(event.event.payload);
	});
	let current: DesktopVisibleConversation | null = null;
	const readDeviceStatus = vi.fn(() => ({ activeConversation: current }));
	const connector = new DesktopRemoteConnector(desktop, {
		listSessions: async () => [],
		createSession: async () => ({ sessionId: "s" }),
		openSession: async (sessionId) => ({ sessionId }),
		prompt: async function* () {},
		abort: async () => {},
		resume: async () => {},
		diagnostics: async () => ({}),
		readDeviceStatus,
	});
	try {
		await mobile.connect();
		await connector.start();
		await vi.advanceTimersByTimeAsync(1000);
		current = { id: "catalog-id", title: "Current work", status: "running" };
		await vi.advanceTimersByTimeAsync(1000);
		await vi.advanceTimersByTimeAsync(1000);
		expect(facts).toEqual([{ activeConversation: null }, { activeConversation: current }]);
		current = { ...current, status: "waiting" };
		await vi.advanceTimersByTimeAsync(1000);
		expect(facts.at(-1)).toEqual({ activeConversation: current });
		await mobile.close();
		readDeviceStatus.mockClear();
		await vi.advanceTimersByTimeAsync(3000);
		expect(readDeviceStatus).not.toHaveBeenCalled();
		await mobile.connect();
		await desktop.connect();
		await vi.advanceTimersByTimeAsync(1000);
		expect(facts.at(-1)).toEqual({ activeConversation: current });
		await connector.stop();
		await vi.advanceTimersByTimeAsync(1000);
		expect(facts).toHaveLength(4);
	} finally {
		await connector.stop();
		await mobile.close();
		vi.useRealTimers();
	}
});
