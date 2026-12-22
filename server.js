const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

// ฟังก์ชันเข้ารหัส (Hash) รหัสเข้าห้องด้วย SHA-256
function hashCode(code) {
  return crypto.createHash('sha256').update(code.trim()).digest('hex');
}

// 10 รหัสผูกกับ User (แก้รหัสผ่านจริงได้ตรงนี้)
// ค่าเริ่มต้น: Admin = ADMIN-001 | ผู้เล่น = P01 ถึง P09
const USERS_CONFIG = [
  { username: 'Admin', role: 'admin', hash: hashCode('ADMIN-001') },
  { username: 'Player1', role: 'player', hash: hashCode('P01') },
  { username: 'Player2', role: 'player', hash: hashCode('P02') },
  { username: 'Player3', role: 'player', hash: hashCode('P03') },
  { username: 'Player4', role: 'player', hash: hashCode('P04') },
  { username: 'Player5', role: 'player', hash: hashCode('P05') },
  { username: 'Player6', role: 'player', hash: hashCode('P06') },
  { username: 'Player7', role: 'player', hash: hashCode('P07') },
  { username: 'Player8', role: 'player', hash: hashCode('P08') },
  { username: 'Player9', role: 'player', hash: hashCode('P09') }
];

// สถานะห้องเกม
let gameState = {
  phase: 'lobby', // lobby, countdown, preflop, flop, turn, river, showdown
  players: [],    // { socketId, username, role, chips, hand, bet, folded }
  deck: [],
  communityCards: [],
  pot: 0,
  currentBet: 0,
  dealerIndex: 0,
  turnIndex: 0,
  roundCount: 0,
  settings: {
    countdownSec: 5,
    smallBlind: 10,
    bigBlind: 20,
    increaseEveryRounds: 1,
    blindMultiplier: 2
  },
  countdownTimer: null,
  countdownRemaining: 0
};

// สร้างสำรับไพ่มาตรฐาน 52 ใบ และสับด้วย Fisher-Yates Shuffle (ไม่ซ้ำ)
function createShuffledDeck() {
  const suits = ['♠', '♥', '♦', '♣'];
  const ranks = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
  const deck = [];
  for (const suit of suits) {
    for (const rank of ranks) {
      const color = (suit === '♥' || suit === '♦') ? 'red' : 'black';
      deck.push({ rank, suit, color });
    }
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

// ส่งสถานะห้องให้ทุกคนแยกตามสิทธิ์ (Admin Peek Mode ส่งเฉพาะ Admin)
function broadcastState() {
  gameState.players.forEach((recipient) => {
    const isAdmin = recipient.role === 'admin';
    const sanitizedPlayers = gameState.players.map((p) => {
      const isSelf = p.socketId === recipient.socketId;
      const showCards = isSelf || gameState.phase === 'showdown';
      return {
        username: p.username,
        role: p.role,
        chips: p.chips,
        bet: p.bet,
        folded: p.folded,
        isSelf,
        isTurn:
          gameState.players[gameState.turnIndex]?.socketId === p.socketId &&
          ['preflop', 'flop', 'turn', 'river'].includes(gameState.phase),
        isDealer: gameState.players[gameState.dealerIndex]?.socketId === p.socketId,
        hand: showCards ? p.hand : (p.hand.length ? ['hidden', 'hidden'] : []),
        adminPeekHand: isAdmin ? p.hand : null
      };
    });

    io.to(recipient.socketId).emit('stateUpdate', {
      phase: gameState.phase,
      communityCards: gameState.communityCards, // ทุกคนเห็นไพ่กองกลางเหมือนกัน
      pot: gameState.pot,
      currentBet: gameState.currentBet,
      settings: gameState.settings,
      roundCount: gameState.roundCount,
      countdownRemaining: gameState.countdownRemaining,
      players: sanitizedPlayers,
      myRole: recipient.role,
      myUsername: recipient.username
    });
  });
}

function startNewHand() {
  if (gameState.players.length < 2) {
    gameState.phase = 'lobby';
    broadcastState();
    return;
  }

  gameState.deck = createShuffledDeck();
  gameState.communityCards = [];
  gameState.pot = 0;
  gameState.currentBet = gameState.settings.bigBlind;
  gameState.phase = 'preflop';

  // แจกไพ่คนละ 2 ใบจากสำรับ 52 ใบ
  gameState.players.forEach((p) => {
    p.hand = [gameState.deck.pop(), gameState.deck.pop()];
    p.bet = 0;
    p.folded = false;
  });

  // เก็บ Small Blind & Big Blind
  const sbIndex = (gameState.dealerIndex + 1) % gameState.players.length;
  const bbIndex = (gameState.dealerIndex + 2) % gameState.players.length;

  const sbPlayer = gameState.players[sbIndex];
  const bbPlayer = gameState.players[bbIndex];
  const sbAmount = Math.min(sbPlayer.chips, gameState.settings.smallBlind);
  const bbAmount = Math.min(bbPlayer.chips, gameState.settings.bigBlind);

  sbPlayer.chips -= sbAmount;
  sbPlayer.bet = sbAmount;
  bbPlayer.chips -= bbAmount;
  bbPlayer.bet = bbAmount;
  gameState.pot = sbAmount + bbAmount;

  gameState.turnIndex = (bbIndex + 1) % gameState.players.length;
  broadcastState();
}

function advancePhase() {
  gameState.players.forEach((p) => { p.bet = 0; });
  gameState.currentBet = 0;

  if (gameState.phase === 'preflop') {
    // Flop: 3 ใบ
    gameState.communityCards.push(
      gameState.deck.pop(),
      gameState.deck.pop(),
      gameState.deck.pop()
    );
    gameState.phase = 'flop';
  } else if (gameState.phase === 'flop') {
    // Turn: 1 ใบ
    gameState.communityCards.push(gameState.deck.pop());
    gameState.phase = 'turn';
  } else if (gameState.phase === 'turn') {
    // River: 1 ใบ
    gameState.communityCards.push(gameState.deck.pop());
    gameState.phase = 'river';
  } else if (gameState.phase === 'river') {
    gameState.phase = 'showdown';
    gameState.dealerIndex = (gameState.dealerIndex + 1) % gameState.players.length;
    if (gameState.dealerIndex === 0) {
      gameState.roundCount += 1;
      if (gameState.roundCount % gameState.settings.increaseEveryRounds === 0) {
        gameState.settings.smallBlind *= gameState.settings.blindMultiplier;
        gameState.settings.bigBlind *= gameState.settings.blindMultiplier;
        io.emit(
          'systemMessage',
          `ขึ้นระดับ Blind! SB: ${gameState.settings.smallBlind} / BB: ${gameState.settings.bigBlind}`
        );
      }
    }
  }
  gameState.turnIndex = (gameState.dealerIndex + 1) % gameState.players.length;
  broadcastState();
}

io.on('connection', (socket) => {
  // ล็อกอินด้วยรหัส
  socket.on('login', (code, callback) => {
    const hashed = hashCode(code || '');
    const matched = USERS_CONFIG.find((u) => u.hash === hashed);
    if (!matched) {
      return callback({ ok: false, message: 'รหัสไม่ถูกต้อง' });
    }
    const alreadyIn = gameState.players.find((p) => p.username === matched.username);
    if (alreadyIn) {
      return callback({ ok: false, message: 'รหัสนี้กำลังใช้งานอยู่ในห้องแล้ว' });
    }

    gameState.players.push({
      socketId: socket.id,
      username: matched.username,
      role: matched.role,
      chips: 1000,
      hand: [],
      bet: 0,
      folded: false
    });

    callback({ ok: true, username: matched.username, role: matched.role });
    broadcastState();
  });

  // Admin ตั้งค่าห้อง
  socket.on('adminUpdateSettings', (newSettings) => {
    const player = gameState.players.find((p) => p.socketId === socket.id);
    if (!player || player.role !== 'admin') return;

    gameState.settings.countdownSec = Math.max(0, parseInt(newSettings.countdownSec) || 0);
    gameState.settings.smallBlind = Math.max(1, parseInt(newSettings.smallBlind) || 10);
    gameState.settings.bigBlind = Math.max(2, parseInt(newSettings.bigBlind) || 20);
    gameState.settings.increaseEveryRounds = Math.max(1, parseInt(newSettings.increaseEveryRounds) || 1);
    gameState.settings.blindMultiplier = Math.max(2, parseInt(newSettings.blindMultiplier) || 2);
    broadcastState();
  });

  // Admin กดเริ่มเกม (นับถอยหลัง)
  socket.on('adminStartGame', () => {
    const player = gameState.players.find((p) => p.socketId === socket.id);
    if (!player || player.role !== 'admin') return;
    if (gameState.players.length < 2) {
      return socket.emit('systemMessage', 'ต้องมีผู้เล่นอย่างน้อย 2 คนจึงจะเริ่มเกมได้');
    }

    if (gameState.countdownTimer) clearInterval(gameState.countdownTimer);
    gameState.countdownRemaining = gameState.settings.countdownSec;

    if (gameState.countdownRemaining <= 0) {
      return startNewHand();
    }

    gameState.phase = 'countdown';
    broadcastState();

    gameState.countdownTimer = setInterval(() => {
      gameState.countdownRemaining -= 1;
      if (gameState.countdownRemaining <= 0) {
        clearInterval(gameState.countdownTimer);
        startNewHand();
      } else {
        broadcastState();
      }
    }, 1000);
  });

  // Admin กดเปิดไพ่รอบถัดไป / มือใหม่
  socket.on('adminNextPhase', () => {
    const player = gameState.players.find((p) => p.socketId === socket.id);
    if (!player || player.role !== 'admin') return;
    if (gameState.phase === 'showdown') {
      startNewHand();
    } else if (['preflop', 'flop', 'turn', 'river'].includes(gameState.phase)) {
      advancePhase();
    }
  });

  // แอคชันผู้เล่น: Fold / Call / Raise
  socket.on('playerAction', ({ action, amount }) => {
    const currentPlayer = gameState.players[gameState.turnIndex];
    if (!currentPlayer || currentPlayer.socketId !== socket.id) return;

    if (action === 'fold') {
      currentPlayer.folded = true;
    } else if (action === 'call') {
      const toCall = gameState.currentBet - currentPlayer.bet;
      const pay = Math.min(currentPlayer.chips, toCall);
      currentPlayer.chips -= pay;
      currentPlayer.bet += pay;
      gameState.pot += pay;
    } else if (action === 'raise') {
      const raiseTo = Math.max(gameState.currentBet + gameState.settings.bigBlind, parseInt(amount) || 0);
      const diff = raiseTo - currentPlayer.bet;
      const pay = Math.min(currentPlayer.chips, diff);
      currentPlayer.chips -= pay;
      currentPlayer.bet += pay;
      gameState.pot += pay;
      gameState.currentBet = currentPlayer.bet;
    }

    // ย้ายเทิร์นไปคนถัดไปที่ยังไม่หมอบ
    let next = (gameState.turnIndex + 1) % gameState.players.length;
    let safety = 0;
    while (gameState.players[next].folded && safety < gameState.players.length) {
      next = (next + 1) % gameState.players.length;
      safety++;
    }
    gameState.turnIndex = next;
    broadcastState();
  });

  // ผู้เล่นออกจากห้อง
  socket.on('disconnect', () => {
    gameState.players = gameState.players.filter((p) => p.socketId !== socket.id);
    if (gameState.turnIndex >= gameState.players.length) gameState.turnIndex = 0;
    if (gameState.dealerIndex >= gameState.players.length) gameState.dealerIndex = 0;
    broadcastState();
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Poker Server running at http://localhost:${PORT}`);
});