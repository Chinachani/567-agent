import { describe, expect, it } from "vitest";
import { ElectronSafeStorageCryptography } from "./electron-safe-storage-cryptography.js";

function createStorage() {
	return {
		isEncryptionAvailable: () => true,
		getSelectedStorageBackend: () => "gnome_libsecret",
		encryptString: (value: string) => Buffer.from(value, "utf8"),
		decryptString: (value: Buffer) => value.toString("utf8"),
	};
}

describe("ElectronSafeStorageCryptography", () => {
	it("reports unavailable when Electron safeStorage has not initialized", () => {
		const cryptography = new ElectronSafeStorageCryptography(undefined);

		expect(cryptography.isAvailable()).toBe(false);
		expect(() => cryptography.encrypt("secret")).toThrow("Secure credential storage is unavailable");
	});

	it("keeps the system backend check and round-trips available ciphertext", () => {
		const cryptography = new ElectronSafeStorageCryptography(createStorage());

		expect(cryptography.isAvailable()).toBe(true);
		const ciphertext = cryptography.encrypt("secret");

		expect(cryptography.decrypt(ciphertext)).toBe("secret");
	});

	it("treats the Linux basic_text backend as unavailable", () => {
		const cryptography = new ElectronSafeStorageCryptography({
			...createStorage(),
			getSelectedStorageBackend: () => "basic_text",
		});

		if (process.platform === "linux") expect(cryptography.isAvailable()).toBe(false);
	});
});
