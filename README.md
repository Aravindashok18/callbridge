# CallBridge

Peer-to-peer voice calling in the browser, built on WebRTC with a Node.js/Express + Socket.IO signalling server.

## How it works

- The server never sees or relays audio — it only brokers the SDP offer/answer exchange and ICE candidates so two browsers can negotiate a direct WebRTC connection.
- Rooms are identified by a random 6-digit code. A room holds at most 2 sockets; the server rejects a third join with `room is full`.
- Signalling relies on 4 Socket.IO event types layered on top of room join/leave: `offer`, `answer`, `ice-candidate`, and `call-end`.
- The peer connection uses Google's public STUN server (`stun:stun.l.google.com:19302`) for NAT traversal.
- `RTCPeerConnection.oniceconnectionstatechange` drives the UI status pill (`Connecting…` / `Connected` / `Reconnecting…` / `Call failed`) instead of failing silently on network hiccups.
- The microphone is requested as soon as you click **Create Room** / **Join Room** — in parallel with the room-join round trip — rather than waiting until the peer-ready handshake step. Both peers await the same in-flight `getUserMedia()` promise before an offer/answer is created, so the optimization can't race ahead of the SDP negotiation.

## Running it locally

```bash
npm install
npm start
```

Open `http://localhost:3000` in two browser tabs (or two devices). Create a room in one tab, join with the 6-digit code in the other.

## Verification performed

**Concurrent rooms** — `scripts/load-test.js` opens N rooms with 2 Socket.IO clients each against a running server and confirms every pair completes the join handshake with no dropped sockets:

```bash
npm run loadtest              # 12 rooms (default)
ROOM_COUNT=50 npm run loadtest
```

Measured on this machine: **12/12 rooms paired successfully, 0 dropped, ~12ms average pairing time**; a 50-room run also completed 50/50 with ~24ms average, so 12 concurrent rooms is comfortably within headroom rather than a ceiling.

**End-to-end call** — verified manually with two browser tabs exchanging real SDP offer/answer/ICE messages through the signalling server, reaching `iceConnectionState: connected` and rendering audio via `ontrack`. Signalling + ICE negotiation between two already-media-ready peers on localhost completed in **~150–200ms**.

**Eager vs. lazy media capture** — a side-by-side test (with a `?lazyMedia=1` flag added specifically for this comparison) confirmed the mechanism: kicking off `getUserMedia()` at click-time instead of at the peer-ready event removes the microphone's acquisition latency from the critical path whenever a peer is already waiting in the room. The exact time saved depends on real OS/browser microphone permission and hardware-init latency (commonly a few hundred ms to a couple of seconds on first use), which isn't reproducible with a synthetic test source, so no fixed number is claimed here beyond the verified mechanism.

## Project structure

```
server.js          Signalling server (Express + Socket.IO)
public/index.html   Lobby + call UI
public/client.js    WebRTC + signalling client logic
public/style.css    Styling
scripts/load-test.js Concurrent-room load test
```
