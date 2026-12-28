import {
  db,
  isFirebaseConfigured,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  onSnapshot,
  runTransaction,
} from './firebase.js';

const ROOM_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const WRITE_TIMEOUT_MS = 8000;
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const WIN_LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];
const CENTERS = [
  [16.67, 16.67], [50, 16.67], [83.33, 16.67],
  [16.67, 50],    [50, 50],    [83.33, 50],
  [16.67, 83.33], [50, 83.33], [83.33, 83.33],
];

const $ = (id) => document.getElementById(id);

let selectedMark = 'X';
let activeCode = null;
let myMark = null;
let myToken = null;
let inMatch = false;
let currentRoom = null;
let unsubscribe = null;
let muted = localStorage.getItem('gridly_muted') === '1';
let lookupTimer = null;

if (window.location.protocol === 'file:') {
  $('protocol-warning').hidden = false;
}

// --- Helpers ---
function cleanName(raw, fallback) {
  const name = (raw || '').replace(/\s+/g, ' ').trim().slice(0, 24);
  return name || fallback;
}

function randomChunk(len) {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('');
}

function generateRoomCode() {
  return `${randomChunk(3)}-${randomChunk(3)}`;
}

function generateToken() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function parseRoomCode(raw) {
  if (!raw) return null;
  const text = raw.trim().toLowerCase();
  const match = text.match(/[?&]room=([a-z0-9-]+)/i) || text.match(/\/play\/([a-z0-9-]+)/i);
  const chars = (match ? match[1] : text).replace(/[^a-z0-9]/g, '');
  return chars.length === 6 ? `${chars.slice(0, 3)}-${chars.slice(3, 6)}` : null;
}

function shareUrl(code) {
  return `${window.location.origin}${window.location.pathname}?room=${code}`;
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out. Check your internet and Firestore setup.`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function explainFirebaseError(err) {
  if (!isFirebaseConfigured || !db) {
    return 'Paste your real firebaseConfig into firebase.js before creating or joining rooms.';
  }
  const code = err?.code || '';
  if (code === 'permission-denied') {
    return 'Firestore blocked this request (permission-denied). Publish the Gridly Firestore rules in Firebase Console.';
  }
  if (code === 'not-found') {
    return 'Firestore database not found. Create it under Build → Firestore Database in Firebase Console.';
  }
  if (code === 'unavailable' || code === 'failed-precondition') {
    return 'Cannot reach Firestore right now. Check your internet connection and database region.';
  }
  if (code === 'invalid-argument') {
    return 'Invalid room data sent to Firestore.';
  }
  return err?.message || 'Unexpected Firebase error. Open the browser console for details.';
}

function checkOutcome(board) {
  for (const [a, b, c] of WIN_LINES) {
    if (board[a] && board[a] === board[b] && board[a] === board[c]) {
      return { outcome: board[a], winningLine: [a, b, c] };
    }
  }
  if (board.every((cell) => cell !== null)) {
    return { outcome: 'draw', winningLine: null };
  }
  return { outcome: null, winningLine: null };
}

function beep(freq, dur = 0.12, type = 'triangle', delay = 0) {
  if (muted) return;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;
  const ctx = beep.ctx || (beep.ctx = new Ctx());
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  const now = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(0.07, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + dur + 0.02);
}

function copyText(text, btnEl, defaultText) {
  navigator.clipboard?.writeText(text).catch(() => {});
  btnEl.textContent = 'Copied';
  setTimeout(() => { btnEl.textContent = defaultText; }, 1600);
}

function setShareLinkEl(el, url) {
  el.href = url;
  el.textContent = url.replace(/^https?:\/\//, '');
}

function showMatchError(message) {
  const el = $('match-error');
  el.textContent = message;
  el.hidden = !message;
}

function isRoomExpired(room) {
  if (!room?.expiresAt) return false;
  const ms = typeof room.expiresAt.toMillis === 'function'
    ? room.expiresAt.toMillis()
    : new Date(room.expiresAt).getTime();
  return Number.isFinite(ms) && ms < Date.now();
}

// --- Tabs & Mark Picker ---
function switchTab(tab) {
  const isHost = tab === 'host';
  $('tab-host').classList.toggle('active', isHost);
  $('tab-host').setAttribute('aria-selected', String(isHost));
  $('tab-join').classList.toggle('active', !isHost);
  $('tab-join').setAttribute('aria-selected', String(!isHost));
  $('panel-host').hidden = !isHost;
  $('panel-join').hidden = isHost;
}

function resetPendingHostRoom() {
  if (unsubscribe && !inMatch) {
    unsubscribe();
    unsubscribe = null;
  }
  if (!inMatch) {
    activeCode = null;
    myMark = null;
    myToken = null;
    currentRoom = null;
    $('share-box').hidden = true;
    $('create-btn').textContent = 'Generate shareable link';
  }
}

function setMarkChoice(mark) {
  if (selectedMark !== mark) {
    resetPendingHostRoom();
  }
  selectedMark = mark;
  $('pick-x').className = `mark-card ${mark === 'X' ? 'selected-x' : ''}`;
  $('pick-o').className = `mark-card ${mark === 'O' ? 'selected-o' : ''}`;
  $('pick-x').setAttribute('aria-pressed', String(mark === 'X'));
  $('pick-o').setAttribute('aria-pressed', String(mark === 'O'));
  const other = mark === 'X' ? 'O' : 'X';
  $('assign-hint').innerHTML =
    `Your friend will automatically play as <strong class="mark-${other.toLowerCase()}">${other}</strong> when they open the link.`;
}

// --- Views ---
function showLobby() {
  inMatch = false;
  showMatchError('');
  $('lobby-view').hidden = false;
  $('match-view').hidden = true;
  $('lobby-pill').hidden = false;
  $('match-controls').hidden = true;
  $('back-btn').hidden = true;
}

function showMatch() {
  if (!activeCode) return;
  inMatch = true;
  showMatchError('');
  $('lobby-view').hidden = true;
  $('match-view').hidden = false;
  $('lobby-pill').hidden = true;
  $('match-controls').hidden = false;
  $('back-btn').hidden = false;
  $('header-room-code').textContent = activeCode;
  setShareLinkEl($('match-share-url'), shareUrl(activeCode));
  $('match-opponent-mark').textContent = `Opponent gets ${myMark === 'X' ? 'O' : 'X'}`;
}

function leaveRoom() {
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
  activeCode = null;
  myMark = null;
  myToken = null;
  currentRoom = null;
  $('share-box').hidden = true;
  $('create-btn').textContent = 'Generate shareable link';
  $('create-error').hidden = true;
  $('join-error').hidden = true;
  history.replaceState({}, '', window.location.pathname);
  showLobby();
  switchTab('host');
}

// --- Realtime Subscription ---
function subscribeRoom(code) {
  if (unsubscribe) unsubscribe();
  let prevMoves = -1;
  let prevStatus = null;

  unsubscribe = onSnapshot(
    doc(db, 'rooms', code),
    (snap) => {
      if (!snap.exists()) {
        if (inMatch) {
          showMatchError('This room was deleted or expired.');
        }
        return;
      }

      const room = snap.data();
      const movesNow = room.board.filter(Boolean).length;

      if (!inMatch && room.players?.X && room.players?.O) {
        $('waiting-status').textContent = 'Player 2 connected!';
        beep(520, 0.14, 'sine', 0);
        beep(680, 0.18, 'sine', 0.08);
        history.replaceState({}, '', `?room=${code}`);
        showMatch();
      }

      if (prevStatus !== null) {
        if (room.status === 'finished' && prevStatus !== 'finished') {
          if (room.outcome === 'draw') beep(360, 0.18, 'triangle');
          else beep(room.outcome === myMark ? 660 : 320, 0.25, 'sine');
        } else if (movesNow > prevMoves && room.status === 'playing') {
          beep(room.turn === myMark ? 400 : 540, 0.1, 'triangle');
        }
      }

      prevMoves = movesNow;
      prevStatus = room.status;
      currentRoom = room;
      if (inMatch) {
        renderRoom(room);
      }
    },
    (err) => {
      console.error('Firestore listener error:', err);
      const msg = explainFirebaseError(err);
      if (inMatch) {
        showMatchError(msg);
      } else {
        $('create-error').textContent = msg;
        $('create-error').hidden = false;
      }
    }
  );
}

// --- Create Room ---
async function createRoom(e) {
  if (e) e.preventDefault();
  $('create-error').hidden = true;

  if (!isFirebaseConfigured || !db) {
    $('create-error').textContent = explainFirebaseError(null);
    $('create-error').hidden = false;
    return;
  }

  const name = cleanName($('host-name').value, 'Maya');
  localStorage.setItem('gridly_name', name);

  const btn = $('create-btn');
  btn.disabled = true;
  btn.textContent = 'Creating live room...';

  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }

  try {
    let code = generateRoomCode();
    const token = generateToken();
    const now = Date.now();
    const hostPlayer = { name, mark: selectedMark, isHost: true, wins: 0, token };

    const roomData = {
      code,
      status: 'waiting',
      board: Array(9).fill(null),
      turn: 'X',
      startingMark: 'X',
      round: 1,
      draws: 0,
      outcome: null,
      winningLine: null,
      players: {
        X: selectedMark === 'X' ? hostPlayer : null,
        O: selectedMark === 'O' ? hostPlayer : null,
      },
      rematchVotes: [],
      history: [],
      createdAt: now,
      expiresAt: new Date(now + ROOM_TTL_MS),
    };

    const ref = doc(db, 'rooms', code);
    await withTimeout(setDoc(ref, roomData), WRITE_TIMEOUT_MS, 'Creating room');

    activeCode = code;
    myMark = selectedMark;
    myToken = token;
    currentRoom = roomData;
    sessionStorage.setItem(`gridly_token_${code}`, token);

    const url = shareUrl(code);
    setShareLinkEl($('share-url'), url);
    $('waiting-status').textContent = 'Waiting for player 2';
    $('share-box').hidden = false;
    btn.textContent = 'Generate new link';

    subscribeRoom(code);
  } catch (err) {
    console.error('Create room failed:', err);
    $('create-error').textContent = explainFirebaseError(err);
    $('create-error').hidden = false;
    btn.textContent = 'Generate shareable link';
  } finally {
    btn.disabled = false;
  }
}

// --- Lookup Room Preview ---
async function lookupRoom(raw) {
  const code = parseRoomCode(raw);
  const banner = $('invite-banner');
  const title = $('invite-title');
  const sub = $('invite-subtitle');
  const badge = $('invite-badge');

  if (!code) {
    banner.className = 'invite-banner is-o';
    title.textContent = 'Enter a room code to join';
    sub.textContent = 'You are automatically assigned the remaining icon';
    badge.textContent = 'O';
    badge.className = 'invite-badge mark-o';
    badge.hidden = false;
    return;
  }

  if (!isFirebaseConfigured || !db) {
    banner.className = 'invite-banner is-error';
    title.textContent = 'Firebase not configured';
    sub.textContent = 'Paste your firebaseConfig in firebase.js first.';
    badge.hidden = true;
    return;
  }

  try {
    const snap = await withTimeout(getDoc(doc(db, 'rooms', code)), WRITE_TIMEOUT_MS, 'Checking room');
    if (!snap.exists()) {
      banner.className = 'invite-banner is-error';
      title.textContent = 'Room not found';
      sub.textContent = 'Double-check the link or ask your friend for a new one.';
      badge.hidden = true;
      return;
    }

    const room = snap.data();
    if (isRoomExpired(room)) {
      banner.className = 'invite-banner is-error';
      title.textContent = 'Invite link expired';
      sub.textContent = 'Links expire after 6 hours. Create a new room to play.';
      badge.hidden = true;
      return;
    }

    const available = !room.players.X ? 'X' : !room.players.O ? 'O' : null;
    if (!available) {
      banner.className = 'invite-banner is-error';
      title.textContent = 'Match is already full';
      sub.textContent = `Room ${code} already has both players seated.`;
      badge.hidden = true;
      return;
    }

    const host = room.players.X?.isHost ? room.players.X : room.players.O;
    banner.className = `invite-banner ${available === 'X' ? 'is-x' : 'is-o'}`;
    title.textContent = `${host?.name || 'Your friend'} invited you to a match`;
    sub.textContent = `You are automatically assigned ${available === 'X' ? 'Neon Pink X' : 'Aqua Blue O'}`;
    badge.textContent = available;
    badge.className = `invite-badge ${available === 'X' ? 'mark-x' : 'mark-o'}`;
    badge.hidden = false;
  } catch (err) {
    console.error('Lookup failed:', err);
    banner.className = 'invite-banner is-error';
    title.textContent = 'Could not check room';
    sub.textContent = explainFirebaseError(err);
    badge.hidden = true;
  }
}

// --- Join Room ---
async function joinRoom(e) {
  e.preventDefault();
  $('join-error').hidden = true;

  if (!isFirebaseConfigured || !db) {
    $('join-error').textContent = explainFirebaseError(null);
    $('join-error').hidden = false;
    return;
  }

  const code = parseRoomCode($('join-input').value);
  if (!code) {
    $('join-error').textContent = 'Enter a valid room link or 6-character code.';
    $('join-error').hidden = false;
    return;
  }

  const name = cleanName($('guest-name').value, 'Liam');
  localStorage.setItem('gridly_name', name);
  const btn = $('join-btn');
  btn.disabled = true;
  btn.textContent = 'Joining match...';

  try {
    const savedToken = sessionStorage.getItem(`gridly_token_${code}`);
    const ref = doc(db, 'rooms', code);

    const result = await withTimeout(
      runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) throw new Error('Room not found or expired.');
        const room = snap.data();

        if (room.players.X?.token === savedToken) return { mark: 'X', token: savedToken };
        if (room.players.O?.token === savedToken) return { mark: 'O', token: savedToken };
        if (isRoomExpired(room)) throw new Error('This invite link has expired.');

        const available = !room.players.X ? 'X' : !room.players.O ? 'O' : null;
        if (!available) throw new Error('This match already has two players.');

        const token = generateToken();
        tx.update(ref, {
          players: {
            ...room.players,
            [available]: { name, mark: available, isHost: false, wins: 0, token },
          },
          status: 'playing',
          turn: room.startingMark || 'X',
          expiresAt: new Date(Date.now() + ROOM_TTL_MS),
        });
        return { mark: available, token };
      }),
      WRITE_TIMEOUT_MS,
      'Joining room'
    );

    activeCode = code;
    myMark = result.mark;
    myToken = result.token;
    sessionStorage.setItem(`gridly_token_${code}`, result.token);
    history.replaceState({}, '', `?room=${code}`);
    showMatch();
    subscribeRoom(code);
  } catch (err) {
    console.error('Join failed:', err);
    $('join-error').textContent = explainFirebaseError(err);
    $('join-error').hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Join live match';
  }
}

// --- Gameplay ---
async function makeMove(index) {
  if (!activeCode || !myMark || !myToken || !db) return;
  showMatchError('');
  const ref = doc(db, 'rooms', activeCode);

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) return;
      const room = snap.data();
      const seat = room.players[myMark];

      if (room.status !== 'playing' || !seat || seat.token !== myToken) return;
      if (room.turn !== myMark || room.board[index] !== null) return;

      const board = [...room.board];
      board[index] = myMark;
      const { outcome, winningLine } = checkOutcome(board);

      const updates = {
        board,
        expiresAt: new Date(Date.now() + ROOM_TTL_MS),
      };

      if (outcome) {
        updates.status = 'finished';
        updates.outcome = outcome;
        updates.winningLine = winningLine;
        updates.rematchVotes = [];

        const players = { ...room.players };
        if (outcome === 'draw') {
          updates.draws = (room.draws || 0) + 1;
        } else {
          players[outcome] = { ...players[outcome], wins: (players[outcome].wins || 0) + 1 };
          updates.players = players;
        }

        const winnerName = outcome === 'draw' ? null : (players[outcome]?.name || `Player ${outcome}`);
        updates.history = [
          { round: room.round, outcome, winnerName, moves: board.filter(Boolean).length },
          ...(room.history || []),
        ].slice(0, 8);
      } else {
        updates.turn = room.turn === 'X' ? 'O' : 'X';
      }

      tx.update(ref, updates);
    });
  } catch (err) {
    console.error('Move failed:', err);
    showMatchError(explainFirebaseError(err));
  }
}

async function toggleRematch() {
  if (!activeCode || !myMark || !myToken || !db) return;
  const ref = doc(db, 'rooms', activeCode);

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) return;
      const room = snap.data();
      if (room.status !== 'finished') return;

      const votes = new Set(room.rematchVotes || []);
      if (votes.has(myMark)) votes.delete(myMark);
      else votes.add(myMark);

      if (votes.has('X') && votes.has('O')) {
        const nextStarter = room.startingMark === 'X' ? 'O' : 'X';
        tx.update(ref, {
          status: 'playing',
          board: Array(9).fill(null),
          startingMark: nextStarter,
          turn: nextStarter,
          outcome: null,
          winningLine: null,
          rematchVotes: [],
          round: (room.round || 1) + 1,
          expiresAt: new Date(Date.now() + ROOM_TTL_MS),
        });
      } else {
        tx.update(ref, { rematchVotes: Array.from(votes) });
      }
    });
  } catch (err) {
    showMatchError(explainFirebaseError(err));
  }
}

async function resetScores() {
  if (!activeCode || !currentRoom || !db) return;
  try {
    const players = {
      X: currentRoom.players.X ? { ...currentRoom.players.X, wins: 0 } : null,
      O: currentRoom.players.O ? { ...currentRoom.players.O, wins: 0 } : null,
    };
    await updateDoc(doc(db, 'rooms', activeCode), {
      players,
      draws: 0,
      history: [],
      round: 1,
      startingMark: 'X',
      turn: 'X',
      board: Array(9).fill(null),
      outcome: null,
      winningLine: null,
      rematchVotes: [],
      status: players.X && players.O ? 'playing' : 'waiting',
    });
  } catch (err) {
    showMatchError(explainFirebaseError(err));
  }
}

// --- Render ---
function renderRoom(room) {
  const px = room.players.X;
  const po = room.players.O;
  const isPlaying = room.status === 'playing';
  const isFinished = room.status === 'finished';
  const isWaiting = room.status === 'waiting';

  $('name-x').textContent = px ? `${px.name}${myMark === 'X' ? ' (You)' : ''}` : 'Open slot';
  $('sub-x').textContent = px ? 'Neon Pink' : 'Waiting';
  $('score-x').textContent = String(px?.wins ?? 0);
  $('card-x').className = `player-card ${isPlaying && room.turn === 'X' ? 'active-x' : ''}`;

  $('name-o').textContent = po ? `${po.name}${myMark === 'O' ? ' (You)' : ''}` : 'Open slot';
  $('sub-o').textContent = po ? 'Aqua Blue' : 'Waiting';
  $('score-o').textContent = String(po?.wins ?? 0);
  $('card-o').className = `player-card reverse ${isPlaying && room.turn === 'O' ? 'active-o' : ''}`;

  $('round-label').textContent = `Round ${room.round}`;
  $('draw-label').textContent = `${room.draws} ${room.draws === 1 ? 'draw' : 'draws'}`;
  $('match-invite').hidden = !isWaiting;

  const h = $('status-headline');
  const sub = $('status-sub');
  if (isWaiting) {
    h.textContent = 'Waiting for player 2 to join';
    h.className = 'mark-o';
    sub.textContent = '';
  } else if (isFinished) {
    if (room.outcome === 'draw') {
      h.textContent = "It's a draw!";
      h.className = '';
    } else {
      const winnerName = room.players[room.outcome]?.name || `Player ${room.outcome}`;
      h.textContent = `${winnerName} has won!`;
      h.className = room.outcome === 'X' ? 'mark-x' : 'mark-o';
    }
    sub.textContent = '';
  } else {
    const activeName = room.players[room.turn]?.name || room.turn;
    h.textContent = room.turn === myMark ? 'Your turn' : `${activeName}'s turn`;
    h.className = room.turn === 'X' ? 'mark-x' : 'mark-o';
    sub.textContent = room.turn === myMark
      ? `Tap an empty square to place your ${myMark}.`
      : `Waiting for ${activeName} to move.`;
  }

  const boardEl = $('board');
  const winSet = new Set(room.winningLine || []);
  boardEl.innerHTML = '';

  room.board.forEach((cell, i) => {
    const btn = document.createElement('button');
    const playable = isPlaying && room.turn === myMark && cell === null;
    btn.type = 'button';
    btn.disabled = !playable;
    btn.className = `cell ${playable ? 'playable' : ''} ${winSet.has(i) ? (cell === 'X' ? 'win-x' : 'win-o') : ''}`;
    btn.setAttribute('aria-label', `Square ${i + 1}, ${cell || 'empty'}`);
    if (cell) {
      const span = document.createElement('span');
      span.className = `glyph ${cell === 'X' ? 'mark-x' : 'mark-o'}`;
      span.textContent = cell;
      btn.appendChild(span);
    }
    btn.addEventListener('click', () => makeMove(i));
    boardEl.appendChild(btn);
  });

  const svg = $('win-line-svg');
  if (room.winningLine && room.winningLine.length === 3) {
    const [x1, y1] = CENTERS[room.winningLine[0]];
    const [x2, y2] = CENTERS[room.winningLine[2]];
    const line = $('win-line');
    line.setAttribute('x1', x1);
    line.setAttribute('y1', y1);
    line.setAttribute('x2', x2);
    line.setAttribute('y2', y2);
    line.setAttribute('stroke', room.outcome === 'X' ? '#FF2E93' : '#00F5D4');
    svg.hidden = false;
  } else {
    svg.hidden = true;
  }

  $('result-card').hidden = !isFinished;
  if (isFinished) {
    const votes = room.rematchVotes || [];
    const other = myMark === 'X' ? 'O' : 'X';
    const iVoted = votes.includes(myMark);
    const otherVoted = votes.includes(other);
    $('result-title').textContent = h.textContent;
    $('result-sub').textContent = otherVoted && !iVoted
      ? `${room.players[other]?.name || 'Opponent'} wants a rematch.`
      : iVoted && !otherVoted
        ? `Waiting for ${room.players[other]?.name || 'opponent'} to accept...`
        : 'Starting player alternates next round.';
    $('rematch-btn').textContent = iVoted ? 'Cancel rematch' : otherVoted ? 'Accept rematch' : 'Play again';
  }

  const hist = room.history || [];
  $('history-section').hidden = hist.length === 0;
  const list = $('history-list');
  list.innerHTML = '';
  hist.slice(0, 5).forEach((entry) => {
    const row = document.createElement('div');
    row.className = 'history-item';
    const rNum = document.createElement('span');
    rNum.className = 'mono muted';
    rNum.textContent = `R${entry.round}`;
    const label = document.createElement('span');
    label.className = entry.outcome === 'X' ? 'mark-x' : entry.outcome === 'O' ? 'mark-o' : '';
    label.textContent = entry.outcome === 'draw' ? 'Draw' : `${entry.winnerName} (${entry.outcome})`;
    const moves = document.createElement('span');
    moves.className = 'mono muted';
    moves.textContent = `${entry.moves} moves`;
    row.append(rNum, label, moves);
    list.appendChild(row);
  });
}

// --- Events & Boot ---
$('tab-host').addEventListener('click', () => switchTab('host'));
$('tab-join').addEventListener('click', () => switchTab('join'));
$('pick-x').addEventListener('click', () => setMarkChoice('X'));
$('pick-o').addEventListener('click', () => setMarkChoice('O'));
$('panel-host').addEventListener('submit', createRoom);
$('panel-join').addEventListener('submit', joinRoom);
$('open-room-btn').addEventListener('click', () => {
  showMatch();
  if (currentRoom) renderRoom(currentRoom);
});
$('back-btn').addEventListener('click', leaveRoom);
$('brand-home').addEventListener('click', () => { if (inMatch) leaveRoom(); });
$('new-room-btn').addEventListener('click', leaveRoom);
$('rematch-btn').addEventListener('click', toggleRematch);
$('reset-scores-btn').addEventListener('click', resetScores);

$('copy-btn').addEventListener('click', () => activeCode && copyText(shareUrl(activeCode), $('copy-btn'), 'Copy'));
$('match-copy-btn').addEventListener('click', () => activeCode && copyText(shareUrl(activeCode), $('match-copy-btn'), 'Copy'));
$('header-copy-btn').addEventListener('click', () => activeCode && copyText(shareUrl(activeCode), $('header-copy-state'), 'Copy'));

$('mute-btn').textContent = muted ? '🔇' : '🔊';
$('mute-btn').addEventListener('click', () => {
  muted = !muted;
  localStorage.setItem('gridly_muted', muted ? '1' : '0');
  $('mute-btn').textContent = muted ? '🔇' : '🔊';
});

$('join-input').addEventListener('input', (e) => {
  clearTimeout(lookupTimer);
  lookupTimer = setTimeout(() => lookupRoom(e.target.value), 200);
});

const savedName = localStorage.getItem('gridly_name');
if (savedName) $('host-name').value = savedName;

const urlRoom = parseRoomCode(new URLSearchParams(window.location.search).get('room'));
if (urlRoom) {
  const savedToken = sessionStorage.getItem(`gridly_token_${urlRoom}`);
  if (savedToken && isFirebaseConfigured && db) {
    getDoc(doc(db, 'rooms', urlRoom))
      .then((snap) => {
        if (snap.exists()) {
          const r = snap.data();
          const seat = r.players.X?.token === savedToken ? 'X' : r.players.O?.token === savedToken ? 'O' : null;
          if (seat) {
            activeCode = urlRoom;
            myMark = seat;
            myToken = savedToken;
            showMatch();
            subscribeRoom(urlRoom);
            return;
          }
        }
        switchTab('join');
        $('join-input').value = urlRoom;
        lookupRoom(urlRoom);
      })
      .catch(() => {
        switchTab('join');
        $('join-input').value = urlRoom;
        lookupRoom(urlRoom);
      });
  } else {
    switchTab('join');
    $('join-input').value = urlRoom;
    lookupRoom(urlRoom);
  }
}