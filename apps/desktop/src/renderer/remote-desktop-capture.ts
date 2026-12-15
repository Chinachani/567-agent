/** One OS capture grant, with separate tracks for each transport route. */
export class RemoteDesktopCapture {
	private stream?: MediaStream;
	private pending?: Promise<MediaStream>;
	private leases = new Set<MediaStream>();
	private closed = false;
	private retain = false;

	constructor(
		private readonly request: () => Promise<MediaStream>,
		private readonly disposeSource?: (source: MediaStream) => void,
	) {}

	setRetained(retain: boolean): void {
		this.retain = retain;
		this.releaseIdle();
	}

	async acquire(): Promise<MediaStream> {
		if (this.closed) throw new Error("Screen capture was revoked");
		if (!this.stream?.getVideoTracks().some((track) => track.readyState === "live")) {
			this.pending ??= this.request();
			const pending = this.pending;
			try {
				const stream = await pending;
				if (this.closed || !stream.getVideoTracks().some((track) => track.readyState === "live")) {
					this.disposeSource?.(stream);
					stream.getTracks().forEach((track) => {
						track.stop();
					});
					throw new Error("Screen capture was revoked");
				}
				if (this.stream !== stream) {
					this.stream = stream;
					for (const track of stream.getVideoTracks()) {
						track.addEventListener?.("ended", () => this.sourceEnded(stream), { once: true });
					}
				}
			} finally {
				if (this.pending === pending) this.pending = undefined;
			}
		}
		const lease = this.stream.clone();
		this.leases.add(lease);
		return lease;
	}

	release(lease: MediaStream): void {
		lease.getTracks().forEach((track) => {
			track.stop();
		});
		this.leases.delete(lease);
		this.releaseIdle();
	}

	close(): void {
		this.closed = true;
		for (const lease of this.leases)
			lease.getTracks().forEach((track) => {
				track.stop();
			});
		this.leases.clear();
		this.stopSource();
	}

	private sourceEnded(stream: MediaStream): void {
		if (this.stream !== stream) return;
		this.stopSource();
		const revoked = [...this.leases];
		this.leases.clear();
		for (const lease of revoked) {
			for (const track of lease.getTracks()) {
				track.stop();
				track.dispatchEvent?.(new Event("ended"));
			}
		}
	}

	private stopSource(): void {
		const stream = this.stream;
		this.stream = undefined;
		if (!stream) return;
		this.disposeSource?.(stream);
		for (const track of stream.getTracks()) track.stop();
	}

	private releaseIdle(): void {
		if (this.retain || this.leases.size > 0) return;
		this.stopSource();
	}
}
