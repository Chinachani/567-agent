import type { IpcRenderer, WebContents } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { create567Api } from "../../preload/apis/567api.js";
import { BilledUsageReader } from "./billed-usage.js";
import { register567ApiIpc } from "./ipc.js";

afterEach(() => vi.restoreAllMocks());

it("isolates daily and annual account balances and clamps ongoing years at now", async () => {
	const now = new Date(2025, 1, 2, 11, 15).getTime();
	vi.spyOn(Date, "now").mockReturnValue(now);
	const reader = new BilledUsageReader();
	const load = vi.fn(async (from: number, _to: number) => ({
		status: 200,
		headers: {},
		data: { success: true, data: { quota: from } },
	}));
	const [annual, same] = await Promise.all([reader.read(load, 0, 2024), reader.read(load, 0, 2024)]);
	expect(same).toEqual(annual);
	const current = await reader.read(load, 0, 2025);
	const daily = await reader.read(load, 0);
	expect(await reader.read(load, 0, 2024)).toEqual(annual);
	expect(daily.quota).not.toBe(current.quota);
	expect(load.mock.calls).toEqual([
		[new Date(2024, 0, 1).getTime() / 1000, new Date(2025, 0, 1).getTime() / 1000 - 1],
		[new Date(2025, 0, 1).getTime() / 1000, now / 1000],
		[new Date(2025, 1, 2).getTime() / 1000, now / 1000],
	]);
});

it("distinguishes an actual zero from missing or restricted annual charges", async () => {
	const reader = new BilledUsageReader();
	const load = vi.fn(async () => ({ status: 200, headers: {}, data: { success: true, data: { quota: 0 } } }));
	expect(await reader.read(load, 0, 2024)).toMatchObject({ status: "ready", quota: 0 });
	expect(await reader.read(async () => ({ status: 403, headers: {}, data: {} }), 0, 2023)).toMatchObject({
		status: "restricted",
	});
	expect((await reader.read(load, Date.now() + 1000, 2022)).quota).toBeUndefined();
	expect(load).toHaveBeenCalledTimes(1);
});

const { handlers, readBilledUsage } = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	readBilledUsage: vi.fn(async (year?: number) => ({ status: "ready", quota: year ?? 1 })),
}));
vi.mock("electron", () => ({
	ipcMain: { handle: handlers.set.bind(handlers), removeHandler: handlers.delete.bind(handlers) },
}));
vi.mock("./newapi-service.js", () => ({ NewApiService: { getInstance: () => ({ readBilledUsage }) } }));
vi.mock("../i18n/index.js", () => ({ mainT: vi.fn() }));

it("passes the optional calendar year through the trusted preload and rejects invalid windows", async () => {
	const owner = { mainFrame: {}, isDestroyed: () => false } as unknown as WebContents;
	const dispose = register567ApiIpc(owner);
	const api = create567Api({
		invoke: async (channel: string, ...args: unknown[]) =>
			handlers.get(channel)!({ sender: owner, senderFrame: owner.mainFrame }, ...args),
	} as IpcRenderer).api567;
	try {
		await expect(api.getBilledUsage()).resolves.toMatchObject({ quota: 1 });
		await expect(api.getBilledUsage(2024)).resolves.toMatchObject({ quota: 2024 });
		for (const year of [1999, 2020.5, NaN, new Date().getFullYear() + 1])
			await expect(api.getBilledUsage(year)).rejects.toThrow("Invalid billing year");
		expect(() => handlers.get("agent567:usage:billed")!({ sender: owner, senderFrame: {} }, 2024)).toThrow(
			"Untrusted renderer",
		);
		expect(readBilledUsage).toHaveBeenCalledTimes(2);
	} finally {
		dispose();
	}
});
