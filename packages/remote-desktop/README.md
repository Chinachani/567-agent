# @567agent/remote-desktop

Platform-neutral contracts and browser WebRTC orchestration for 567 Agent screen viewing and remote input.

This package is deliberately separate from `@567agent/remote-control`: chat/session traffic remains replayable request/event protocol traffic, while desktop media uses WebRTC and input uses an ordered DataChannel.

Relay-backed hosts start with `waitForPeerReady: true`. The relay emits the validated, relay-owned `peer_ready` event only after both signaling sockets are online; the host then creates its offer. This prevents the one-shot offer from being lost when the Desktop starts before the mobile viewer.

When retiring a replaced peer, hosts call `close(reason, { notifyPeer: false })` so its end message cannot terminate a new viewer on the same route. Receiving an end also closes locally without echoing it. Ordinary `close(reason)` still notifies the peer. Retired hosts ignore late connection-state, ICE and negotiation callbacks; route owners must also isolate callbacks and input by the current host and signaling instance.

Hosts can advertise `pointerMode: "relative"` in the input-channel capabilities. Updated viewers then send bounded `pointer.relative` deltas; older hosts keep the existing normalized absolute-pointer contract. OS input grants remain owned by the host, and the capability does not grant authority. Hosts may set `inputEnabled: false` on creation and call `setInputEnabled(enabled, pointerMode?)` after consent, capability changes or revocation. The optional mode is included in the same capabilities update, so viewers can enable direct tablet taps only after the host establishes a valid absolute-coordinate mapping. Existing one-argument calls retain the current mode. Each change sends the current permission in the capabilities message and stops forwarding input immediately; omitted `inputEnabled` retains the legacy host behavior. Updated mobile viewers display read-only state until granted.

## Verification

```bash
bun run build
bun run test
bun run test:e2e
```

The E2E launches real Electron Chromium, captures an animated canvas, sends it through an actual `RTCPeerConnection`, checks that the viewer receives nonblank changing pixels, and sends a validated pointer event back through the DataChannel.

## Adaptive video

Hosts hint a 4 Mbps initial estimate and cap video at 12 Mbps/30 FPS. The sender samples encoder
pressure, reduces oversized software-encoded frames, and cautiously recovers resolution. Codec
preferences retain browser fallbacks; OS capture consent and input grants are unchanged.

Updated hosts advertise optional `viewport: true` on the existing input channel. A viewer may then
send `{type:"viewport", sequence, width, height}` (positive integral dimensions up to 8192). These
messages have independent replay protection and only tune video; they are never forwarded to input
injection. Updated Android viewers wait for this capability; legacy peers continue without feedback.
The browser viewer exposes `supportsViewport` and `sendViewport(width, height)` for the same contract.

Updated hosts also advertise optional `videoPreference: true`. Capable viewers may send
`{type:"video.preference", sequence, mode:"auto"|"smooth"|"clear"}`; messages are validated,
replay-checked separately from input, and consumed only by the video sender. Browser viewers expose
`supportsVideoPreference` and `sendVideoPreference(mode)`; Android retains the local selection
and resends it after capability negotiation. Legacy hosts receive no preference messages.

Auto uses the reported viewport. Smooth targets a viewport no larger than 1280 × 800 and caps
bitrate at 4 Mbps. Both modes favor motion under pressure. Switching to Clear discards previous
pressure reductions and asks WebRTC to maintain resolution at the expense of frame rate. Clear
ignores viewport scaling and skips application-level pressure reductions. All modes retain the
software encoder pixel budget and the frame-rate limit. Preferences never grant OS input authority
or guarantee image quality.

`ScreenAdaptation` samples sustained sender pressure and only probes a higher resolution when there is headroom. An idle document can recover after 20 s with measured capacity and low or stable RTT. For moving content, rising RTT plus send-queue delay corroborate pressure; RTT alone does not reduce quality. RTT comparisons use up to 32 samples from the last 30 seconds on the selected path. Browser WebRTC still controls congestion and bitrate. `onInputClosed` lets the host release input separately from a still-live video stream.
