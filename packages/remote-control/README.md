# @567agent/remote-control

Platform-neutral remote control protocol, connection lifecycle, diagnostics contract, and deterministic fake transport.

## Owns

- Versioned remote frames and runtime validation
- Request/response correlation and event sequencing
- Connection diagnostics without sensitive payload logging
- Fake transport for deterministic failure and reconnection tests

## Does not own

- Android or Electron UI
- WebSocket, Cloudflare, process, filesystem, or credential implementations
- Coding Agent execution semantics
- WebRTC screen or input transport

The language-neutral v1 contract is published in `schemas/remote-frame.schema.json` so TypeScript, Kotlin, and Worker implementations can detect protocol drift in CI.

## Development

```bash
bun run build
bun run test
```

Optional Desktop extensions use the existing `session.context` envelope for legacy relays. Negotiate support through `session.list`. The `session.results.list` extension returns bounded task outcomes without host paths.

Explicit delivery writes to the session attachment directory and returns a relative path. A missing final acknowledgement leaves delivery unconfirmed. Check the destination before retrying.

- For files up to 12 MiB, send `session.attachment.transfer.start` with `purpose: "file"` and a SHA-256 digest. Finish with `session.file.transfer.finish`. Prompt attachments have a separate finish method.
- Larger files on a local desktop project use the optional `session.file.transfer.start` extension and supply the SHA-256 digest at finish. One upload per connection can stream up to 1 GiB. Both paths use 192 KiB `session.attachment.transfer.chunk` requests and a final short chunk as needed. A streaming sender checks `nextChunkIndex` before advancing. Disconnect, cancellation and idle timeout discard partial uploads.
- A `file.list` entry with `canSaveOriginal: true` allows `file.read` with `original: true`, the selected `modifiedAt`, offset and length. Each reply includes `originalSha256` for that range. Verify the offset, total size, revision and digest before writing. Ordinary previews retain the 10 MiB limit and may scale images.

`session.turn.read` is a read-only check of the original `turnId`. Clients that send `supportsUncertainReceipt: true` can receive `found: false` with `accepted: true` when a durable admission survives but live progress is unavailable. `found: false` without an admission remains uncertain, including when the response comes from an older desktop. Desktop returns a recoverable RPC error for an uncertain result to legacy clients to keep them on the status-check path. Only a terminal receipt can confirm how an admitted turn ended.
