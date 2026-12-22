import { safeStorage } from "electron";
import type { CredentialCryptography } from "./credential-vault.js";

interface ElectronSafeStorageLike {
	isEncryptionAvailable(): boolean;
	getSelectedStorageBackend?: () => string;
	encryptString(value: string): Buffer;
	decryptString(value: Buffer): string;
}

export class ElectronSafeStorageCryptography implements CredentialCryptography {
	readonly backend = "electron-safe-storage";

	constructor(
		private readonly storage: ElectronSafeStorageLike | undefined = safeStorage as unknown as
			| ElectronSafeStorageLike
			| undefined,
	) {}

	isAvailable(): boolean {
		try {
			if (!this.storage?.isEncryptionAvailable()) return false;
			return process.platform !== "linux" || this.storage.getSelectedStorageBackend?.() !== "basic_text";
		} catch {
			return false;
		}
	}

	encrypt(plainText: string): string {
		if (!this.isAvailable() || !this.storage) throw new Error("Secure credential storage is unavailable");
		return this.storage.encryptString(plainText).toString("base64");
	}

	decrypt(cipherText: string): string {
		if (!this.isAvailable() || !this.storage) throw new Error("Secure credential storage is unavailable");
		return this.storage.decryptString(Buffer.from(cipherText, "base64"));
	}
}
