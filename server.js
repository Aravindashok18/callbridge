const path = require('path');
const express = require('express');
const { createServer } = require('http');
const { Server } = require('socket.io');

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: { origin: '*' }
});

const PORT = process.env.PORT || 3000;
const ROOM_CAPACITY = 2;

// roomCode -> Set<socket.id>
const rooms = new Map();

function generateRoomCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/new-room', (req, res) => {
  let code;
  do {
    code = generateRoomCode();
  } while (rooms.has(code));
  res.json({ room: code });
});

app.get('/api/stats', (req, res) => {
  res.json({
    activeRooms: rooms.size,
    activeConnections: io.engine.clientsCount
  });
});

io.on('connection', (socket) => {
  socket.on('join-room', (roomCode) => {
    if (typeof roomCode !== 'string' || !/^\d{6}$/.test(roomCode)) {
      socket.emit('join-error', 'Room code must be 6 digits');
      return;
    }

    const existing = rooms.get(roomCode) || new Set();
    if (existing.size >= ROOM_CAPACITY) {
      socket.emit('join-error', 'Room is full');
      return;
    }

    existing.add(socket.id);
    rooms.set(roomCode, existing);
    socket.data.room = roomCode;
    socket.join(roomCode);

    const peerCount = existing.size;
    if (peerCount === 1) {
      socket.emit('waiting-for-peer');
    } else {
      // Second joiner initiates the SDP offer.
      socket.emit('peer-ready', { isCaller: true });
      socket.to(roomCode).emit('peer-ready', { isCaller: false });
    }
  });

  // --- SDP / ICE signalling relay (4 event types) ---
  socket.on('offer', (payload) => {
    socket.to(socket.data.room).emit('offer', payload);
  });

  socket.on('answer', (payload) => {
    socket.to(socket.data.room).emit('answer', payload);
  });

  socket.on('ice-candidate', (payload) => {
    socket.to(socket.data.room).emit('ice-candidate', payload);
  });

  socket.on('call-end', () => {
    socket.to(socket.data.room).emit('call-end');
    leaveRoom(socket);
  });

  socket.on('disconnect', () => {
    socket.to(socket.data.room).emit('peer-left');
    leaveRoom(socket);
  });
});

function leaveRoom(socket) {
  const roomCode = socket.data.room;
  if (!roomCode) return;
  const members = rooms.get(roomCode);
  if (members) {
    members.delete(socket.id);
    if (members.size === 0) {
      rooms.delete(roomCode);
    }
  }
  socket.data.room = null;
}

httpServer.listen(PORT, () => {
  console.log(`CallBridge signalling server listening on http://localhost:${PORT}`);
});
