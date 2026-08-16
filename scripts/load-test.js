// Opens N rooms with 2 sockets each against a running CallBridge server and
// verifies every pair completes the join handshake with no dropped sockets.
const { io } = require('socket.io-client');

const TARGET = process.env.TARGET_URL || 'http://localhost:3000';
const ROOM_COUNT = Number(process.env.ROOM_COUNT || 12);
const TIMEOUT_MS = 10000;

async function newRoomCode() {
  const res = await fetch(`${TARGET}/api/new-room`);
  const body = await res.json();
  return body.room;
}

function connectPeer(roomCode, label) {
  return new Promise((resolve, reject) => {
    const socket = io(TARGET, { transports: ['websocket'], reconnection: false });
    const timer = setTimeout(() => {
      reject(new Error(`${label} in room ${roomCode} timed out waiting for peer-ready`));
    }, TIMEOUT_MS);

    socket.on('connect_error', (err) => {
      clearTimeout(timer);
      reject(new Error(`${label} connect_error: ${err.message}`));
    });

    socket.on('join-error', (msg) => {
      clearTimeout(timer);
      reject(new Error(`${label} join-error: ${msg}`));
    });

    socket.on('waiting-for-peer', () => {
      // first peer in the room, still waiting on the second
    });

    socket.on('peer-ready', () => {
      clearTimeout(timer);
      resolve(socket);
    });

    socket.on('connect', () => {
      socket.emit('join-room', roomCode);
    });
  });
}

async function runRoom(index) {
  const room = await newRoomCode();
  const start = Date.now();
  const [a, b] = await Promise.all([
    connectPeer(room, `room${index}-peerA`),
    connectPeer(room, `room${index}-peerB`)
  ]);
  const elapsed = Date.now() - start;
  a.disconnect();
  b.disconnect();
  return { room, elapsed };
}

async function main() {
  console.log(`Load testing ${ROOM_COUNT} concurrent rooms against ${TARGET} ...`);
  const results = await Promise.allSettled(
    Array.from({ length: ROOM_COUNT }, (_, i) => runRoom(i + 1))
  );

  const succeeded = results.filter((r) => r.status === 'fulfilled');
  const failed = results.filter((r) => r.status === 'rejected');

  succeeded.forEach((r) => {
    console.log(`  ✓ room ${r.value.room} paired in ${r.value.elapsed}ms`);
  });
  failed.forEach((r) => {
    console.error(`  ✗ ${r.reason.message}`);
  });

  const avg =
    succeeded.reduce((sum, r) => sum + r.value.elapsed, 0) / (succeeded.length || 1);

  console.log('---');
  console.log(`Rooms succeeded: ${succeeded.length}/${ROOM_COUNT}`);
  console.log(`Rooms failed:    ${failed.length}/${ROOM_COUNT}`);
  console.log(`Avg pairing time: ${avg.toFixed(1)}ms`);

  process.exit(failed.length > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Load test crashed:', err);
  process.exit(1);
});
