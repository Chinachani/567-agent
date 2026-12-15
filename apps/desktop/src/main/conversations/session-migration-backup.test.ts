import { createCipheriv, pbkdf2Sync } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	decryptSessionMigrationArchive,
	encryptSessionMigrationArchive,
	parseSessionMigrationArchive,
} from "./session-migration-backup.js";

describe("session migration backup", () => {
	it("decrypts real Node and Android production-crypto fixtures with a Unicode passphrase", () => {
		const fixture = JSON.parse(
			readFileSync(new URL("../../../../../test-fixtures/session-migration/v1.json", import.meta.url), "utf8"),
		);
		for (const { base64 } of fixture.archives) {
			const bytes = Buffer.from(base64, "base64");
			expect(decryptSessionMigrationArchive(bytes, fixture.passphrase).toString("utf8")).toBe(fixture.plaintext);
			expect(() => decryptSessionMigrationArchive(bytes, "incorrect-password")).toThrow(/password/i);
			const damaged = Buffer.from(bytes);
			damaged[damaged.length - 1] ^= 1;
			expect(() => decryptSessionMigrationArchive(damaged, fixture.passphrase)).toThrow(/damaged/i);
		}
	});

	it("decrypts a backup written with the Android PBKDF2 and AES-GCM envelope", () => {
		const passphrase = "test-password-567";
		const plaintext = Buffer.from(
			JSON.stringify({
				schemaVersion: 1,
				exportedAtEpochMs: 1_760_000_000_000,
				sessions: [{ id: "mobile-session", title: "Mobile chat", createdAtEpochMs: 1, updatedAtEpochMs: 2 }],
				messages: [
					{
						sessionId: "mobile-session",
						items: [
							{
								id: "message-1",
								sessionId: "mobile-session",
								role: "user",
								content: "hello",
								status: "Complete",
								createdAtEpochMs: 2,
							},
						],
					},
				],
			}),
		);
		const salt = Buffer.from("00112233445566778899aabbccddeeff", "hex");
		const nonce = Buffer.from("00112233445566778899aabb", "hex");
		const key = deriveAndroidCompatibleKey(passphrase, salt);
		const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
		const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
		const androidArchive = Buffer.concat([Buffer.from("567CHATBACKUP1"), salt, nonce, encrypted]);
		expect(decryptSessionMigrationArchive(androidArchive, passphrase)).toEqual(plaintext);
	});

	it("round trips a validated mobile archive and rejects a wrong password", () => {
		const plaintext = Buffer.from(
			JSON.stringify({
				schemaVersion: 1,
				exportedAtEpochMs: 1,
				sessions: [{ id: "mobile-session", title: "Mobile chat", createdAtEpochMs: 1, updatedAtEpochMs: 2 }],
				messages: [{ sessionId: "mobile-session", items: [] }],
			}),
		);
		const archive = encryptSessionMigrationArchive(plaintext, "passphrase-567");
		expect(
			parseSessionMigrationArchive(decryptSessionMigrationArchive(archive, "passphrase-567")).sessions[0]?.title,
		).toBe("Mobile chat");
		expect(() => decryptSessionMigrationArchive(archive, "wrong-password")).toThrow(/password is incorrect/i);
	});

	it("preserves the underlying authentication failure and rejects empty plaintext archives", () => {
		const emptyArchive = encryptSessionMigrationArchive(Buffer.alloc(0), "passphrase-567");
		expect(() => decryptSessionMigrationArchive(emptyArchive, "passphrase-567")).toThrow(
			/This is not a supported 567 Agent migration backup/i,
		);

		const valid = encryptSessionMigrationArchive(Buffer.from("{}"), "passphrase-567");
		try {
			decryptSessionMigrationArchive(valid, "wrong-password");
		} catch (error) {
			expect(error).toMatchObject({
				message: "The password is incorrect or the migration backup is damaged",
				cause: expect.any(Error),
			});
		}
	});

	it("recognizes the 567 envelope and rejects unknown headers and truncated backups", () => {
		const archive = encryptSessionMigrationArchive(Buffer.from("{}"), "passphrase-567");
		expect(archive.subarray(0, 14).toString("ascii")).toBe("567CHATBACKUP1");
		expect(() => decryptSessionMigrationArchive(archive.subarray(0, 30), "passphrase-567")).toThrow(
			/unsupported|not a supported/i,
		);
		archive[0] ^= 1;
		expect(() => decryptSessionMigrationArchive(archive, "passphrase-567")).toThrow(/unsupported|not a supported/i);
	});

	it("accepts the original unversioned payload and v1 but rejects unknown versions and dangling messages", () => {
		const payload = { exportedAtEpochMs: 1, sessions: [], messages: [] };
		const parse = (fields: Record<string, unknown>) =>
			parseSessionMigrationArchive(Buffer.from(JSON.stringify({ ...payload, ...fields })));
		expect(parse({})).toEqual({ ...payload, schemaVersion: 1 });
		expect(parse({ schemaVersion: 1 })).toEqual({ ...payload, schemaVersion: 1 });
		expect(() => parse({ schemaVersion: 2 })).toThrow(/version/i);
		expect(() => parse({ messages: [{ sessionId: "missing", items: [] }] })).toThrow(/unknown session reference/i);
	});

	it("rejects duplicate sessions", () => {
		const duplicate = {
			schemaVersion: 1,
			exportedAtEpochMs: 1,
			sessions: [
				{ id: "same", title: "A", createdAtEpochMs: 1, updatedAtEpochMs: 1 },
				{ id: "same", title: "B", createdAtEpochMs: 1, updatedAtEpochMs: 1 },
			],
			messages: [],
		};
		expect(() => parseSessionMigrationArchive(Buffer.from(JSON.stringify(duplicate)))).toThrow(/duplicate sessions/i);
	});
});

function deriveAndroidCompatibleKey(passphrase: string, salt: Uint8Array): Buffer {
	return pbkdf2Sync(passphrase, salt, 600_000, 32, "sha256");
}
