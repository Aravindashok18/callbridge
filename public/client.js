const LAZY_MEDIA = new URLSearchParams(location.search).has('lazyMedia');

const socket = io();

const lobby = document.getElementById('lobby');
const callPanel = document.getElementById('call');
const lobbyError = document.getElementById('lobby-error');
const statusEl = document.getElementById('status');
const remoteAudio = document.getElementById('remote-audio');
const activeRoomCodeEl = document.getElementById('active-room-code');
const timingLog = document.getElementById('timing-log');
const muteBtn = document.getElementById('mute-btn');
const hangupBtn = document.getElementById('hangup-btn');

let pc = null;
let localStream = null;
let currentRoom = null;
let callStartedAt = 0;
let setupLogged = false;
let pendingCandidates = [];
let mediaPromise = null;

const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];

function logTiming(label) {
  const elapsed = Math.round(performance.now() - callStartedAt);
  const line = `${label}: t+${elapsed}ms`;
  console.log(`[timing] ${line}`);
  const li = document.createElement('li');
  li.textContent = line;
  timingLog.appendChild(li);
}

function setStatus(iceState) {
  const map = {
    new: ['Connecting…', 'status-connecting'],
    checking: ['Connecting…', 'status-connecting'],
    connected: ['Connected', 'status-connected'],
    completed: ['Connected', 'status-connected'],
    disconnected: ['Reconnecting…', 'status-reconnecting'],
    failed: ['Call failed', 'status-disconnected'],
    closed: ['Disconnected', 'status-disconnected']
  };
  const [text, cls] = map[iceState] || [iceState, 'status-connecting'];
  statusEl.textContent = text;
  statusEl.className = `status ${cls}`;

  if ((iceState === 'connected' || iceState === 'completed') && !setupLogged) {
    setupLogged = true;
    logTiming('call setup complete (ICE connected)');
  }
}

// Returns a shared in-flight promise so callers that ask for media while a
// request is already pending (e.g. the peer-ready handler racing the eager
// startCall() call) await the same getUserMedia() call instead of missing it.
function acquireMedia() {
  if (mediaPromise) return mediaPromise;
  mediaPromise = (async () => {
    localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    logTiming('local media acquired');
    if (pc) {
      localStream.getTracks().forEach((track) => pc.addTrack(track, localStream));
    }
    return localStream;
  })();
  return mediaPromise;
}

function createPeerConnection() {
  if (pc) return pc;
  pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      socket.emit('ice-candidate', event.candidate);
    }
  };

  pc.ontrack = (event) => {
    remoteAudio.srcObject = event.streams[0];
    logTiming('remote track received');
  };

  pc.oniceconnectionstatechange = () => setStatus(pc.iceConnectionState);

  if (localStream) {
    localStream.getTracks().forEach((track) => pc.addTrack(track, localStream));
  }

  return pc;
}

async function flushPendingCandidates() {
  while (pendingCandidates.length) {
    const candidate = pendingCandidates.shift();
    try {
      await pc.addIceCandidate(candidate);
    } catch (err) {
      console.warn('Failed to add queued ICE candidate', err);
    }
  }
}

function showCallPanel(room) {
  currentRoom = room;
  activeRoomCodeEl.textContent = room;
  lobby.hidden = true;
  callPanel.hidden = false;
  timingLog.innerHTML = '';
}

function resetToLobby() {
  callPanel.hidden = true;
  lobby.hidden = false;
  statusEl.textContent = 'Connecting…';
  statusEl.className = 'status status-connecting';
  if (pc) {
    pc.close();
    pc = null;
  }
  if (localStream) {
    localStream.getTracks().forEach((t) => t.stop());
    localStream = null;
  }
  mediaPromise = null;
  setupLogged = false;
  pendingCandidates = [];
  currentRoom = null;
}

function startCall(room) {
  callStartedAt = performance.now();
  showCallPanel(room);
  logTiming('join requested');

  if (!LAZY_MEDIA) {
    // Optimization: acquire the microphone in parallel with the signalling
    // handshake instead of waiting for the peer to be ready.
    acquireMedia().catch((err) => {
      console.error('getUserMedia failed', err);
      statusEl.textContent = 'Microphone access denied';
    });
  }

  socket.emit('join-room', room);
}

document.getElementById('create-room-btn').addEventListener('click', async () => {
  const res = await fetch('/api/new-room');
  const { room } = await res.json();
  startCall(room);
});

document.getElementById('join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const room = document.getElementById('room-input').value.trim();
  lobbyError.hidden = true;
  startCall(room);
});

socket.on('join-error', (message) => {
  resetToLobby();
  lobbyError.textContent = message;
  lobbyError.hidden = false;
});

socket.on('waiting-for-peer', () => {
  statusEl.textContent = 'Waiting for someone to join…';
});

socket.on('peer-ready', async ({ isCaller }) => {
  logTiming('peer ready');
  createPeerConnection();

  // Waits on the shared media promise: in eager mode this call was already
  // kicked off from startCall() and is likely resolved by now; in lazy mode
  // this is what triggers the getUserMedia() prompt for the first time.
  await acquireMedia();

  if (isCaller) {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    socket.emit('offer', offer);
    logTiming('offer sent');
  }
});

socket.on('offer', async (sdp) => {
  createPeerConnection();
  await acquireMedia();
  await pc.setRemoteDescription(sdp);
  await flushPendingCandidates();
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  socket.emit('answer', answer);
  logTiming('answer sent');
});

socket.on('answer', async (sdp) => {
  await pc.setRemoteDescription(sdp);
  await flushPendingCandidates();
  logTiming('answer received');
});

socket.on('ice-candidate', async (candidate) => {
  if (!pc || !pc.remoteDescription) {
    pendingCandidates.push(candidate);
    return;
  }
  try {
    await pc.addIceCandidate(candidate);
  } catch (err) {
    console.warn('Failed to add ICE candidate', err);
  }
});

socket.on('peer-left', () => {
  statusEl.textContent = 'Peer disconnected';
  statusEl.className = 'status status-disconnected';
});

socket.on('call-end', () => {
  resetToLobby();
});

muteBtn.addEventListener('click', () => {
  if (!localStream) return;
  const track = localStream.getAudioTracks()[0];
  track.enabled = !track.enabled;
  muteBtn.textContent = track.enabled ? 'Mute' : 'Unmute';
});

hangupBtn.addEventListener('click', () => {
  socket.emit('call-end');
  resetToLobby();
});
