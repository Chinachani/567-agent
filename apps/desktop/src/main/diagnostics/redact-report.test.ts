import { describe, expect, it } from "vitest";
import { redactSensitiveText } from "../../shared/sentry-privacy.js";
import { logRingBuffer } from "../logger/log-ring-buffer.js";
import { redactDiagnosticLog, redactDiagnosticValue, redactLogSecrets } from "./redact-report.js";

describe("shareable diagnostic logs", () => {
	it("masks each private field in truncated tabular and inspected output", () => {
		const key = "V".repeat(43).concat("=");
		for (const row of [
			["wg0", key, key],
			[key, key],
			[key, key, key, "123"],
		]) {
			expect(redactSensitiveText(row.join("\t"))).not.toContain(key);
		}
		expect(redactSensitiveText("PrivateKey = ".concat(key))).not.toContain(key);
		expect(redactSensitiveText("PublicKey = ".concat(key))).toContain(key);
		expect(redactLogSecrets('password: "hide-me truncated')).not.toContain("hide-me");
		expect(redactLogSecrets("apiKey: 'hide-me truncated")).not.toContain("hide-me");
	});

	it.each(["OPENSSH PRIVATE KEY", "PRIVATE KEY", "OpenVPN Static key V1"])(
		"removes %s blocks, VPN keys and preshared values",
		(label) => {
			const key = "Z".repeat(43).concat("=");
			const publicLabel = "PublicKey = ".concat(key);
			const block = [`-----BEGIN ${label}-----`, "private-material", `-----END ${label}-----`];
			const input = [
				publicLabel,
				"PrivateKey = ".concat(key),
				key,
				"PresharedKey=hide-me",
				...block,
				"ok",
				...block.slice(0, 2),
			];
			const safe = redactDiagnosticLog(input.join("\n"));
			expect(safe).toContain(publicLabel);
			expect(safe.split(key)).toHaveLength(2);
			expect(safe).not.toContain("private-material");
			expect(redactDiagnosticLog(["wg0", key, key, "2149", "off"].join("\t"))).not.toContain(key);
			expect(redactDiagnosticLog([key, "(none)", "2149", "off"].join("\t"))).not.toContain(key);
			expect(safe).not.toContain("hide-me");
			expect(safe).toContain("ok");
		},
	);

	it("masks credentials in inspected arguments before logging and preserves adjacent fields", () => {
		const line =
			"{ 'X-Amz-Credential': 'hide-me', apiKey: 'hide-me', bytes: 17, url: 'https://host/path?key=hide-me&count=2' }";
		const safe = redactLogSecrets(line);
		expect(safe).not.toContain("hide-me");
		expect(safe).toContain("bytes: 17");
		expect(safe).toContain("&count=2");
		expect(redactLogSecrets(safe)).toEqual(safe);
	});

	it("masks signed URL fields, embedded credentials and structured signatures without losing safe context", () => {
		const links = [
			"sig",
			"signature",
			"X-Amz-Signature",
			"X-Goog-Credential",
			"X-Goog-Signature",
			"X-Amz-Security-Token",
		];
		for (const key of links) {
			const url = `https://demo:hide-me@localhost:8080/file?part=2&${key}=hide-me%2B&status=200`;
			const line = redactDiagnosticLog(JSON.stringify({ url, [key]: "hide-me", bytes: 17 }));
			expect(line).not.toContain("hide-me");
			expect(JSON.parse(line)).toMatchObject({ bytes: 17, url: expect.stringContaining("status=200") });
		}
	});

	it("serializes real ring entries safely while preserving the local diagnostic source", () => {
		logRingBuffer.clear();
		logRingBuffer.push({
			ts: "test",
			level: "error",
			scope: "test",
			msg: 'config: {"password":"ring-secret-should-disappear"}',
			fields: { cookie: "session=should-disappear", safeCount: 3 },
		});
		const entry = logRingBuffer.snapshot()[0];
		const output = JSON.stringify(redactDiagnosticValue(entry));
		expect(output).not.toContain("should-disappear");
		expect(JSON.parse(output)).toMatchObject({ fields: { safeCount: 3 } });
		expect(entry?.msg).toContain("ring-secret-should-disappear");
		logRingBuffer.clear();
	});

	it("omits malformed embedded credential data instead of exporting undecodable secrets", () => {
		expect(redactDiagnosticLog('prefix {\\"password\\":\\"example-secret-should-disappear\\"')).not.toContain(
			"should-disappear",
		);
	});

	it("redacts structured entries and JSON encoded inside messages without losing safe fields", () => {
		const input = JSON.stringify({
			level: "error",
			message:
				'request configuration: {"apiKey":"example-key-should-disappear","nested":{"password":"example-pass-should-disappear"}}',
			detail: { authorization: "Basic example-basic-should-disappear", count: 7 },
		});
		const output = redactDiagnosticLog(input);
		expect(output).not.toContain("should-disappear");
		expect(JSON.parse(output)).toMatchObject({ level: "error", detail: { count: 7 } });
	});

	it("removes full HTTP authentication and cookie values, keeping the next header", () => {
		const output = redactDiagnosticLog(
			"Authorization: Basic example-basic-should-disappear\nCookie: sid=example-cookie-should-disappear; csrf=example-csrf-should-disappear\nContent-Type: application/json",
		);
		expect(output).not.toContain("should-disappear");
		expect(output).toContain("Content-Type: application/json");
	});

	it("handles multiple JSON encoding layers and malformed surrounding text", () => {
		const secret = "example-escaped-should-disappear";
		let nested = JSON.stringify({ refresh_token: secret });
		for (let depth = 0; depth < 3; depth++) nested = JSON.stringify({ message: nested });
		expect(redactDiagnosticLog(nested)).not.toContain(secret);
		expect(redactDiagnosticLog(`failed: {"password":"${secret}"} trailing text`)).not.toContain(secret);
	});
});
