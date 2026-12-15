// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeviceGrantApi, DeviceGrantState } from "../../../../shared/device-grant.js";
import { DeviceGrantPanel } from "./DeviceGrantPanel";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		i18n: { language: "en" },
		t: (key: string, values?: { name?: string; date?: string }) => values?.name ?? values?.date ?? key,
	}),
}));

const active = { status: "active", name: "Device A", expiresAt: 1900000000 } as const;
const verification = {
	...active,
	status: "verify",
	operation: "grant",
	method: "password",
	challenge: "test-challenge",
} as const;
const button = (key: string) => screen.findByRole("button", { name: `deviceGrant.${key}` });
afterEach(cleanup);

describe("DeviceGrantPanel", () => {
	it("waits for explicit consent and clears the password before sending a single confirmation", async () => {
		const user = userEvent.setup();
		let finish!: (state: DeviceGrantState) => void;
		const pending = new Promise<DeviceGrantState>((resolve) => {
			finish = resolve;
		});
		const deviceGrant = vi
			.fn<DeviceGrantApi["deviceGrant"]>()
			.mockResolvedValueOnce({ status: "none" })
			.mockResolvedValueOnce(verification)
			.mockImplementationOnce(() => {
				expect(screen.getByRole("status").textContent).toBe("deviceGrant.busy");
				expect((screen.getByLabelText("deviceGrant.password") as HTMLInputElement).value).toBe("");
				return pending;
			});
		render(<DeviceGrantPanel api={{ deviceGrant }} />);
		const prepare = await button("prepare");
		expect(deviceGrant.mock.calls).toEqual([[{ action: "status" }]]);
		await user.click(prepare);
		const password = await screen.findByLabelText("deviceGrant.password");
		expect(password.getAttribute("type")).toBe("password");
		expect(screen.getByText("Device A")).toBeTruthy();
		await user.type(password, "example");
		await user.dblClick(await button("confirmGrant"));
		await vi.waitFor(() => expect(deviceGrant).toHaveBeenCalledTimes(3));
		expect(deviceGrant).toHaveBeenLastCalledWith({
			action: "confirm",
			challenge: verification.challenge,
			secret: "example",
		});
		finish(active);
		expect(await button("revoke")).toBeTruthy();
		expect(screen.queryByLabelText("deviceGrant.password")).toBeNull();
	});

	it("offers 2FA for revocation and cancels without sending the code", async () => {
		const user = userEvent.setup();
		const deviceGrant = vi
			.fn<DeviceGrantApi["deviceGrant"]>()
			.mockResolvedValueOnce(active)
			.mockResolvedValueOnce({ ...verification, method: "2fa", operation: "revoke" })
			.mockResolvedValueOnce(active);
		render(<DeviceGrantPanel api={{ deviceGrant }} />);
		await user.click(await button("revoke"));
		await user.type(await screen.findByLabelText("deviceGrant.twoFactor"), "012345");
		expect(await button("confirmRevoke")).toBeTruthy();
		await user.click(await button("cancel"));
		expect(await button("revoke")).toBeTruthy();
		expect(deviceGrant.mock.calls).toEqual([
			[{ action: "status" }],
			[{ action: "prepare", operation: "revoke" }],
			[{ action: "cancel", challenge: verification.challenge }],
		]);
	});

	it("requires a manual check after uncertainty and discards a previous account's result", async () => {
		const user = userEvent.setup();
		let finish!: (state: DeviceGrantState) => void;
		const old = vi
			.fn<DeviceGrantApi["deviceGrant"]>()
			.mockResolvedValueOnce({ status: "error", error: "uncertain", name: "Device A" })
			.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						finish = resolve;
					}),
			);
		const { rerender } = render(<DeviceGrantPanel api={{ deviceGrant: old }} />);
		expect((await screen.findByRole("alert")).textContent).toBe("deviceGrant.errors.uncertain");
		expect(screen.queryByRole("button", { name: "deviceGrant.prepare" })).toBeNull();
		await user.click(await button("refresh"));
		await vi.waitFor(() => expect(old).toHaveBeenLastCalledWith({ action: "refresh" }));
		rerender(<DeviceGrantPanel api={{ deviceGrant: async () => ({ status: "none" }) }} />);
		finish(active);
		expect(await button("prepare")).toBeTruthy();
		expect(screen.queryByText("Device A")).toBeNull();
	});
});
