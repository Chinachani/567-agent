# 567 Agent Remote Relay

Cloudflare Worker and Durable Object implementation for relaying the 567 Agent remote-control protocol between one mobile client and one desktop client.

## Security model

The desktop creates a random pairing identifier and high-entropy credentials. The mobile bootstrap credential is in the pairing link fragment and is sent as a WebSocket subprotocol. The Worker forwards credentials only to the owning Durable Object, which stores SHA-256 hashes for authentication. Neither the Worker nor the Durable Object logs credentials or frame payloads.

The first connection for a room must be the desktop. An unfinished pairing expires after 24 hours of inactivity. A paired control room keeps the mobile resume credential hash so the same phone can reconnect after both clients go offline. Screen signaling uses a separate room with its own lifecycle.

## Deploy to your own Cloudflare account

Install Git, [Bun](https://bun.sh/), and Node.js 22 or later. Use a Cloudflare account that supports Workers and Durable Objects. Run the commands one at a time. If you already have the source, start at `bun install` in the repository root.

```bash
git clone https://github.com/Chinachani/567-agent.git
cd 567-agent
bun install --frozen-lockfile
bun x turbo run build --filter=@567agent/remote-control --filter=@567agent/remote-desktop
bun run --cwd apps/remote-relay deploy:dry --name my-567-relay
```

Keep both Durable Object bindings and their migrations in `wrangler.jsonc`. After the dry run succeeds, sign in through Wrangler, verify the account, and deploy under a Worker name you choose. Replace `my-567-relay` if that example name is already in use in your account. Enable your `workers.dev` subdomain if Cloudflare prompts you to set one up.

```bash
cd apps/remote-relay
bunx wrangler login
bunx wrangler whoami
bunx wrangler deploy --name my-567-relay
```

Open the HTTPS URL printed by Wrangler with `/health` appended. Expect `{"status":"ok","protocolVersion":1}`. In Desktop, open **Settings → Remote connection**. If you are switching from another relay, revoke the current pairing first. Enter the deployed HTTPS base URL and generate a QR code for your phone to scan.

The **Host your own relay** section on that page also provides a prompt for an AI assistant. Sign in to Cloudflare in your own browser and review the target account and Worker before approving deployment. Keep account tokens and pairing credentials private.

## Routes

- `GET /health` returns relay health metadata.
- `GET /v1/relay/:pairingId/:role` upgrades to WebSocket. `role` is `desktop` or `mobile`.
- `GET /v1/desktop/:pairingId/:role` upgrades the independent WebRTC signaling channel. `role` is `host` or `viewer`.

Clients must offer both protocols:

```text
vetta.remote.v1
vetta.pairing.<base64url-secret>
```

WebRTC signaling uses `vetta.desktop.v1` plus the same pairing protocol. SDP and ICE are validated and forwarded, never logged. Screen pixels and input messages never pass through the Worker.

The host may connect before the viewer. Once both roles are online, the Worker sends a relay-owned `peer_ready` event to the host; clients cannot submit this event. The host creates or refreshes its WebRTC offer only after that event, so signaling does not require buffering SDP or ICE in Durable Object storage.

The relay consumes the `hello` frames to validate the declared role and emits `hello_ack` only after both endpoints complete their handshake. All other valid protocol frames are forwarded unchanged.

## Local verification

```bash
bun run test
bun run typecheck
bun run dev
```

`bun run dev` is intentionally an opt-in local Worker process; it is not started by the repository-wide development command.

Generate a high-entropy local pairing after the Worker is running:

```bash
bun run pair http://127.0.0.1:8787
```

Apply the two printed environment variables to Desktop and paste the printed mobile target into Android. System input remains disabled unless `AGENT567_REMOTE_DESKTOP_INPUT_ENABLED=true` is set locally on Desktop.
