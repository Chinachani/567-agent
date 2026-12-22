import { describe, expect, it, vi } from "vitest";
import { ScreenSender } from "../src/screen-sender.js";

function videoSender(width = 1920, height = 1080) {
	let parameters: RTCRtpSendParameters = {
		encodings: [{}],
		codecs: [],
		headerExtensions: [],
		rtcp: {},
		transactionId: "t",
	};
	const getParameters = () => structuredClone(parameters);
	const sender = {
		track: { kind: "video", getSettings: () => ({ width, height }) },
		getParameters,
		setParameters: async (next: RTCRtpSendParameters) => {
			parameters = structuredClone(next);
		},
	} as unknown as RTCRtpSender;
	const screen = new ScreenSender(sender, { info: vi.fn(), warn: vi.fn(), debug: vi.fn() });
	const pressure = async (start: number) => {
		for (let timestamp = start; timestamp <= start + 6000; timestamp += 1000) {
			const video = {
				id: "video",
				type: "outbound-rtp",
				kind: "video",
				timestamp,
				framesPerSecond: 30,
				qualityLimitationReason: "bandwidth",
			};
			await screen.sample(async () => new Map([["video", video]]) as unknown as RTCStatsReport);
		}
	};
	return { screen, getParameters, pressure };
}

describe("remote desktop video preference", () => {
	it("restores detail on switching to clear and lets WebRTC trade frames for resolution under pressure", async () => {
		const { screen, getParameters, pressure } = videoSender();
		await screen.view({ width: 480, height: 270 });
		await pressure(0);
		expect(getParameters().encodings[0]?.scaleResolutionDownBy).toBeGreaterThan(2);

		await screen.prefer("clear");
		expect(getParameters()).toMatchObject({
			degradationPreference: "maintain-resolution",
			encodings: [{ scaleResolutionDownBy: 1, maxBitrate: 12_000_000, maxFramerate: 30 }],
		});
		await pressure(7000);
		await screen.view({ width: 320, height: 180 });
		expect(getParameters().encodings[0]?.scaleResolutionDownBy).toBe(1);

		await screen.prefer("smooth");
		expect(getParameters()).toMatchObject({
			degradationPreference: "maintain-framerate",
			encodings: [{ scaleResolutionDownBy: 2, maxBitrate: 4_000_000 }],
		});
	});

	it("changes browser policy even at identical scale and keeps the software encoder pixel budget", async () => {
		const { screen, getParameters } = videoSender(3840, 2160);
		await screen.noteEncoder("libvpx");
		const scale = getParameters().encodings[0]?.scaleResolutionDownBy;
		expect(scale).toBeGreaterThan(1);
		await screen.prefer("clear");
		expect(getParameters().degradationPreference).toBe("maintain-resolution");
		expect(getParameters().encodings[0]?.scaleResolutionDownBy).toBe(scale);
		await screen.prefer("auto");
		expect(getParameters().degradationPreference).toBe("maintain-framerate");
	});

	it("keeps adaptation on repeated capability announcements in the same mode", async () => {
		const { screen, getParameters, pressure } = videoSender();
		await pressure(0);
		const reduced = getParameters().encodings[0]?.scaleResolutionDownBy;
		expect(reduced).toBeGreaterThan(1);
		await screen.prefer("auto");
		expect(getParameters().encodings[0]?.scaleResolutionDownBy).toBe(reduced);
	});
});
