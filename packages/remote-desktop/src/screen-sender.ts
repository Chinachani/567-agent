import type { RemoteDesktopLogger } from "./peer-types.js";
import { SCREEN_TARGET_FPS, ScreenAdaptation } from "./screen-adaptation.js";
import type { ScreenSize } from "./screen-scale.js";
import { evenScreenScale, isSoftwareEncoder } from "./screen-scale.js";
import type { ScreenStreamSample } from "./screen-stats.js";
import { ScreenStatsSampler } from "./screen-stats.js";
import type { RemoteVideoPreference } from "./types.js";

const SCREEN_MAX_BITRATE = 12_000_000;

/** Owns all video sender mutations; input/control channels never participate in recovery. */
export class ScreenSender {
	private updating: Promise<void> | undefined;
	private dirty = false;
	private closed = false;
	private software = false;
	private encoder: string | undefined;
	private shown: ScreenSize | undefined;
	private preference: RemoteVideoPreference = "auto";
	private readonly adaptation = new ScreenAdaptation();
	private readonly sampler = new ScreenStatsSampler();
	private generation = 0;
	private lastError: string | undefined;

	constructor(
		private readonly sender: RTCRtpSender,
		private readonly logger: RemoteDesktopLogger,
	) {
		if (sender.track) sender.track.contentHint = "detail";
	}

	close(): void {
		this.closed = true;
		this.generation++;
	}

	view(shown: ScreenSize): Promise<void> {
		this.shown = shown;
		return this.update();
	}

	prefer(mode: RemoteVideoPreference): Promise<void> {
		if (mode !== this.preference) this.adaptation.reset();
		this.preference = mode;
		if (this.sender.track) this.sender.track.contentHint = mode === "smooth" ? "motion" : "detail";
		return this.update();
	}

	private preferredViewport(): ScreenSize | undefined {
		// Clear ignores the phone's viewport but retains the software encoder budget.
		if (this.preference === "clear") return undefined;
		if (this.preference === "smooth")
			return { width: Math.min(this.shown?.width ?? 1280, 1280), height: Math.min(this.shown?.height ?? 800, 800) };
		return this.shown;
	}

	noteEncoder(encoder: string): Promise<void> {
		this.setEncoder(encoder);
		return this.update();
	}

	async sample(getStats: () => Promise<RTCStatsReport>): Promise<ScreenStreamSample | undefined> {
		if (this.closed || !this.sender.track) return undefined;
		const generation = this.generation;
		const stats = await getStats();
		if (this.closed || generation !== this.generation || !this.sender.track) return undefined;
		const sample = this.sampler.read(stats);
		if (!sample) return undefined;
		if (sample.encoder) this.setEncoder(sample.encoder);
		// In clear mode WebRTC can drop frames. Treating those drops as overload would
		// shrink the image again on top of the browser's own congestion control.
		if (this.preference !== "clear")
			this.adaptation.observe(sample, this.capture(), this.software, this.preferredViewport());
		await this.update();
		return this.closed || generation !== this.generation ? undefined : sample;
	}

	update(): Promise<void> {
		this.dirty = true;
		if (!this.updating)
			this.updating = this.drain().finally(() => {
				this.updating = undefined;
				if (this.dirty && !this.closed) void this.update().catch(() => undefined);
			});
		return this.updating;
	}

	private setEncoder(encoder: string): void {
		if (this.closed || encoder === this.encoder) return;
		this.logger.info("remote desktop encoder changed", {
			previous: this.encoder,
			encoder,
			software: isSoftwareEncoder(encoder),
		});
		this.encoder = encoder;
		this.software = isSoftwareEncoder(encoder);
	}

	private capture(): ScreenSize | undefined {
		const settings = this.sender.track?.getSettings?.();
		return settings?.width && settings.height ? { width: settings.width, height: settings.height } : undefined;
	}

	private async drain(): Promise<void> {
		while (this.dirty && !this.closed) {
			this.dirty = false;
			await this.apply();
		}
	}

	private async apply(): Promise<void> {
		if (this.closed || !this.sender.track || typeof this.sender.getParameters !== "function") return;
		const capture = this.capture();
		const scale = evenScreenScale(capture, this.adaptation.scale(capture, this.software, this.preferredViewport()));
		const maxBitrate = this.preference === "smooth" ? 4_000_000 : SCREEN_MAX_BITRATE;
		const degradationPreference = this.preference === "clear" ? "maintain-resolution" : "maintain-framerate";
		try {
			const parameters = this.sender.getParameters();
			if (!parameters.encodings?.length) return; // Negotiation has not allocated encodings yet.
			if (
				parameters.degradationPreference === degradationPreference &&
				parameters.encodings.every(
					(encoding) =>
						encoding.maxBitrate === maxBitrate &&
						encoding.maxFramerate === SCREEN_TARGET_FPS &&
						encoding.scaleResolutionDownBy === scale,
				)
			)
				return;
			parameters.degradationPreference = degradationPreference;
			for (const encoding of parameters.encodings) {
				encoding.maxBitrate = maxBitrate;
				encoding.maxFramerate = SCREEN_TARGET_FPS;
				encoding.scaleResolutionDownBy = scale;
			}
			await this.sender.setParameters(parameters);
			this.lastError = undefined;
			this.logger.info("remote desktop video parameters", {
				degradationPreference,
				captureWidth: capture?.width,
				captureHeight: capture?.height,
				scale,
				maxFramerate: SCREEN_TARGET_FPS,
				software: this.software,
			});
		} catch (error) {
			// Some hosts reject parameters. Retry with a fresh transaction on the next sample.
			const name = error instanceof Error ? error.name : "unknown";
			if (this.lastError !== name)
				this.logger.warn("remote desktop video parameters rejected", { scale, error: name });
			this.lastError = name;
		}
	}
}
