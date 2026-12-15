export type DeviceGrantRequest =
	| { action: "status" | "refresh" }
	| { action: "prepare"; operation: "grant" | "revoke" }
	| { action: "confirm"; challenge: string; secret: string }
	| { action: "cancel"; challenge: string };

export type DeviceGrantError =
	| "session"
	| "storage"
	| "unsupported"
	| "verification"
	| "failed"
	| "uncertain"
	| "limited";

/** Only public metadata crosses back to the renderer. Times are Unix seconds. */
export type DeviceGrantState =
	| { status: "none" }
	| { status: "active" | "inactive"; name: string; expiresAt: number }
	| {
			status: "verify";
			operation: "grant" | "revoke";
			method: "password" | "2fa";
			challenge: string;
			name: string;
			expiresAt: number;
	  }
	| { status: "error"; error: DeviceGrantError; name?: string };

export interface DeviceGrantApi {
	deviceGrant(input: DeviceGrantRequest): Promise<DeviceGrantState>;
}
