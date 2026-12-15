export interface SystemScreenBridge {
	openScreen(): Promise<{ status: "ready"; id: string } | { status: "unavailable" | "failed" | "cancelled" }>;
	nextFrame(id: string): Promise<Uint8Array<ArrayBuffer> | null>;
	closeScreen(id: string): void;
}

// Stopping a canvas track does not emit ended or wake a blocked portal read.
const screenDisposers = new WeakMap<MediaStream, () => void>();
export function releaseSystemScreen(stream: MediaStream): void {
	screenDisposers.get(stream)?.();
	screenDisposers.delete(stream);
}

/** Only the system portal can restore a previously selected Wayland monitor. */
export async function captureSystemScreen(bridge: SystemScreenBridge): Promise<MediaStream | undefined> {
	const result = await bridge.openScreen();
	const { status } = result;
	if (status === "unavailable") return undefined;
	if (status === "cancelled") throw new DOMException("Screen selection cancelled", "NotAllowedError");
	if (status !== "ready") throw new Error("Unable to open the shared screen");
	const { id } = result;
	const canvas = document.createElement("canvas");
	const context = canvas.getContext("2d", { alpha: false });
	async function drawFrame() {
		const data = await bridge.nextFrame(id);
		if (!context || !data) throw new Error("The system stopped screen sharing");
		const frame = await createImageBitmap(new Blob([data], { type: "image/jpeg" }));
		try {
			if (canvas.width !== frame.width || canvas.height !== frame.height) {
				canvas.width = frame.width;
				canvas.height = frame.height;
			}
			context.drawImage(frame, 0, 0);
		} finally {
			frame.close();
		}
	}
	try {
		await drawFrame();
		const stream = canvas.captureStream(30);
		const track = stream.getVideoTracks()[0];
		if (!track) throw new Error("Missing capture track");
		let stopped = false;
		function stop() {
			if (stopped) return;
			stopped = true;
			bridge.closeScreen(id);
		}
		screenDisposers.set(stream, stop);
		// A static desktop may deliver only one frame until the next change.
		context?.drawImage(canvas, 0, 0);
		void (async () => {
			try {
				while (track.readyState === "live") await drawFrame();
			} catch {
				if (!stopped) {
					track.stop();
					track.dispatchEvent(new Event("ended"));
				}
			} finally {
				stop();
			}
		})();
		return stream;
	} catch (error) {
		bridge.closeScreen(id);
		throw error;
	}
}
