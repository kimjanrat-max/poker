const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 5e6 });

app.use(express.static(path.join(__dirname, 'public')));

function hashCode(code) {
  return crypto.createHash('sha256').update(String(code || '').trim()).digest('hex');
}

function makeToken() {
  return crypto.randomBytes(16).toString('hex');
}

const USERS_CONFIG = [
  { username: 'Kim', role: 'admin', hash: hashCode('Kimza_4150') },
  { username: 'Newton', role: 'player', hash: hashCode('P01') },
  { username: 'Ice', role: 'player', hash: hashCode('P02') },
  { username: 'Namk', role: 'player', hash: hashCode('P03') },
  { username: 'white', role: 'player', hash: hashCode('P04') },
  { username: 'Player5', role: 'player', hash: hashCode('P05') },
  { username: 'Player6', role: 'player', hash: hashCode('P06') },
  { username: 'Player7', role: 'player', hash: hashCode('P07') },
  { username: 'Player8', role: 'player', hash: hashCode('P08') },
  { username: 'Player9', role: 'player', hash: hashCode('P09') }
];

const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const RANK_VALUE = {
  '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8,
  '9': 9, '10': 10, 'J': 11, 'Q': 12, 'K': 13, 'A': 14
};

function defaultSettings() {
  return {
    countdownSec: 5,
    turnTimeSec: 20,
    startingChips: 1000,
    smallBlind: 10,
    bigBlind: 20,
    increaseEveryRounds: 2,
    blindMultiplier: 2,
    endOnZeroChips: true
  };
}

let gameState = {
  phase: 'lobby',
  players: [],
  deck: [],
  communityCards: [],
  pot: 0,
  currentBet: 0,
  dealerIndex: -1,
  sbIndex: -1,
  bbIndex: -1,
  turnIndex: -1,
  roundCount: 0,
  turnRemaining: 0,
  countdownRemaining: 0,
  winnerBanner: null,
  winnerHistory: [],
  isAllInShootout: false,
  revealedPlayers: [],
  tableImage: null,
  dealSeq: 0,
  settings: defaultSettings()
};

let timerHandle = null;
let autoNextHandle = null;

function clearAllTimers() {
  if (timerHandle) { clearInterval(timerHandle); timerHandle = null; }
  if (autoNextHandle) { clearTimeout(autoNextHandle); autoNextHandle = null; }
}

function pruneRevealedPlayers() {
  const activeNames = new Set(gameState.players.map(p => p.username));
  gameState.revealedPlayers = [...new Set(
    gameState.revealedPlayers.filter(u => activeNames.has(u) && u !== 'Admin')
  )];
}

function createShuffledDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push({ rank, suit, val: RANK_VALUE[rank], color: (suit === '♥' || suit === '♦') ? 'red' : 'black' });
    }
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function getCombinations(arr, k) {
  const res = [];
  function helper(start, combo) {
    if (combo.length === k) { res.push(combo.slice()); return; }
    for (let i = start; i < arr.length; i++) {
      combo.push(arr[i]);
      helper(i + 1, combo);
      combo.pop();
    }
  }
  helper(0, []);
  return res;
}

function scoreFiveCards(cards) {
  const vals = cards.map(c => c.val).sort((a, b) => b - a);
  const suits = cards.map(c => c.suit);
  const isFlush = suits.every(s => s === suits[0]);
  const uniqueVals = [...new Set(vals)];
  let isStraight = false, straightHigh = 0;
  if (uniqueVals.length === 5) {
    if (uniqueVals[0] - uniqueVals[4] === 4) { isStraight = true; straightHigh = uniqueVals[0]; }
    else if (uniqueVals.join(',') === '14,5,4,3,2') { isStraight = true; straightHigh = 5; }
  }
  const counts = {};
  vals.forEach(v => { counts[v] = (counts[v] || 0) + 1; });
  const groups = Object.entries(counts).map(([v, c]) => ({ val: Number(v), count: c })).sort((a, b) => b.count - a.count || b.val - a.val);

  if (isStraight && isFlush) return { rank: 8, name: 'Straight Flush', tie: [straightHigh] };
  if (groups[0].count === 4) return { rank: 7, name: 'Four of a Kind', tie: [groups[0].val, groups[1].val] };
  if (groups[0].count === 3 && groups[1].count === 2) return { rank: 6, name: 'Full House', tie: [groups[0].val, groups[1].val] };
  if (isFlush) return { rank: 5, name: 'Flush', tie: vals };
  if (isStraight) return { rank: 4, name: 'Straight', tie: [straightHigh] };
  if (groups[0].count === 3) return { rank: 3, name: 'Three of a Kind', tie: [groups[0].val, groups[1].val, groups[2].val] };
  if (groups[0].count === 2 && groups[1].count === 2) return { rank: 2, name: 'Two Pair', tie: [groups[0].val, groups[1].val, groups[2].val] };
  if (groups[0].count === 2) return { rank: 1, name: 'One Pair', tie: [groups[0].val, groups[1].val, groups[2].val, groups[3].val] };
  return { rank: 0, name: 'High Card', tie: vals };
}

function compareScore(a, b) {
  if (a.rank !== b.rank) return a.rank - b.rank;
  for (let i = 0; i < Math.min(a.tie.length, b.tie.length); i++) {
    if (a.tie[i] !== b.tie[i]) return a.tie[i] - b.tie[i];
  }
  return 0;
}

function evaluateBestHand(cards) {
  let best = null;
  for (const combo of getCombinations(cards, 5)) {
    const sc = scoreFiveCards(combo);
    if (!best || compareScore(sc, best) > 0) best = sc;
  }
  return best;
}

function activeNonFoldedIndices() {
  return gameState.players.map((p, i) => (!p.folded && !p.spectatorOnly ? i : -1)).filter(i => i !== -1);
}
function canActIndices() {
  return gameState.players.map((p, i) => (!p.folded && !p.allIn && !p.spectatorOnly ? i : -1)).filter(i => i !== -1);
}
function isAllInShowdownActive() {
  const contenders = activeNonFoldedIndices().filter(i => Array.isArray(gameState.players[i].hand) && gameState.players[i].hand.length === 2);
  if (contenders.length < 2) return false;
  const hasAllIn = contenders.some(i => gameState.players[i].allIn);
  return hasAllIn && canActIndices().length === 0;
}

function broadcastState() {
  pruneRevealedPlayers();
  const revealedSet = new Set(gameState.revealedPlayers);
  const contenders = activeNonFoldedIndices().filter(i => Array.isArray(gameState.players[i].hand) && gameState.players[i].hand.length === 2);
  const wonByFold = gameState.phase === 'showdown' && contenders.length <= 1;
  const shootout = !wonByFold && (isAllInShowdownActive() || gameState.isAllInShootout);

  gameState.players.forEach((recipient) => {
    if (!recipient.connected || !recipient.socketId) return;
    const isAdmin = recipient.role === 'admin';
    const sanitizedPlayers = gameState.players.map((p, idx) => {
      const isSelf = p.username === recipient.username;
      const isBust = (p.chips || 0) <= 0 && (p.bet || 0) === 0 && (p.contributed || 0) === 0;
      const isRevealedToAll = revealedSet.has(p.username);
      const isContender = !p.folded && !p.spectatorOnly && Array.isArray(p.hand) && p.hand.length === 2;

      const showCards =
        (!isBust && !p.spectatorOnly && isSelf) ||
        isRevealedToAll ||
        (shootout && isContender) ||
        (!wonByFold && ['showdown', 'gameover'].includes(gameState.phase) && isContender);

      return {
        username: p.username,
        role: p.role,
        connected: p.connected,
        chips: p.chips,
        bet: p.bet,
        contributed: p.contributed || 0,
        lastGain: p.lastGain || 0,
        folded: p.folded,
        allIn: p.allIn,
        isSpectator: Boolean(p.spectatorOnly) || ((p.chips || 0) <= 0 && !p.allIn && (p.bet || 0) === 0),
        isSelf,
        isRevealedToAll: isAdmin ? isRevealedToAll : false,
        isTurn: idx === gameState.turnIndex && ['preflop', 'flop', 'turn', 'river'].includes(gameState.phase),
        isDealer: idx === gameState.dealerIndex,
        isSB: idx === gameState.sbIndex,
        isBB: idx === gameState.bbIndex,
        hand: showCards ? p.hand : (p.hand.length ? ['hidden', 'hidden'] : []),
        adminPeekHand: isAdmin ? p.hand : null
      };
    });

    io.to(recipient.socketId).emit('stateUpdate', {
      phase: gameState.phase,
      communityCards: gameState.communityCards,
      pot: gameState.pot,
      currentBet: gameState.currentBet,
      settings: gameState.settings,
      roundCount: gameState.roundCount,
      turnRemaining: gameState.turnRemaining,
      turnTimeSec: gameState.settings.turnTimeSec,
      countdownRemaining: gameState.countdownRemaining,
      winnerBanner: gameState.winnerBanner,
      winnerHistory: gameState.winnerHistory,
      tableImage: gameState.tableImage,
      dealSeq: gameState.dealSeq,
      players: sanitizedPlayers,
      myRole: recipient.role,
      myUsername: recipient.username
    });
  });
}

function startTurnTimer() {
  clearAllTimers();
  if (gameState.turnIndex < 0 || !['preflop', 'flop', 'turn', 'river'].includes(gameState.phase)) return;
  gameState.turnRemaining = gameState.settings.turnTimeSec;
  broadcastState();

  timerHandle = setInterval(() => {
    gameState.turnRemaining -= 1;
    if (gameState.turnRemaining <= 0) {
      clearAllTimers();
      const p = gameState.players[gameState.turnIndex];
      if (p) {
        const toCall = gameState.currentBet - p.bet;
        handlePlayerAction(p.username, toCall === 0 ? 'call' : 'fold', 0);
      }
    } else {
      broadcastState();
    }
  }, 1000);
}

function resetGameToLobby(reasonMessage) {
  clearAllTimers();
  gameState.phase = 'lobby';
  gameState.deck = [];
  gameState.communityCards = [];
  gameState.pot = 0;
  gameState.currentBet = 0;
  gameState.dealerIndex = -1;
  gameState.sbIndex = -1;
  gameState.bbIndex = -1;
  gameState.turnIndex = -1;
  gameState.roundCount = 0;
  gameState.turnRemaining = 0;
  gameState.countdownRemaining = 0;
  gameState.winnerBanner = null;
  gameState.winnerHistory = [];
  gameState.isAllInShootout = false;
  gameState.revealedPlayers = [];
  gameState.players.forEach((p) => {
    p.chips = gameState.settings.startingChips;
    p.spectatorOnly = false;
    p.hand = []; p.bet = 0; p.contributed = 0; p.lastGain = 0; p.folded = false; p.acted = false; p.allIn = false;
  });
  if (reasonMessage) io.emit('systemMessage', reasonMessage);
  broadcastState();
}

function startNewHand() {
  clearAllTimers();
  gameState.revealedPlayers = [];
  gameState.isAllInShootout = false;

  const funded = gameState.players.filter(p => !p.spectatorOnly && p.chips > 0);
  if (funded.length < 2) {
    gameState.phase = 'gameover';
    gameState.turnIndex = -1;
    const totalTableChips = gameState.players.reduce((s, p) => s + p.chips, 0) + gameState.pot;
    const champIdx = gameState.players.reduce((best, p, i) => (p.chips > gameState.players[best].chips ? i : best), 0);
    const champ = gameState.players[champIdx];
    gameState.players.forEach((p, i) => { p.chips = i === champIdx ? totalTableChips : 0; p.bet = 0; p.contributed = 0; p.hand = []; });
    gameState.pot = 0;
    gameState.winnerBanner = {
      winners: champ ? [champ.username] : ['-'],
      handName: 'แชมป์คนเดียวของโต๊ะ',
      amount: totalTableChips,
      share: totalTableChips,
      round: gameState.roundCount,
      isGameOver: true
    };
    broadcastState();
    return;
  }

  const n = gameState.players.length;
  gameState.deck = createShuffledDeck();
  gameState.communityCards = [];
  gameState.pot = 0;
  gameState.winnerBanner = null;
  gameState.phase = 'preflop';
  gameState.dealSeq += 1;

  do { gameState.dealerIndex = (gameState.dealerIndex + 1) % n; }
  while (gameState.players[gameState.dealerIndex].spectatorOnly || gameState.players[gameState.dealerIndex].chips <= 0);

  gameState.players.forEach((p) => {
    if (!p.spectatorOnly && p.chips > 0) { p.hand = [gameState.deck.pop(), gameState.deck.pop()]; p.folded = false; p.allIn = false; }
    else { p.hand = []; p.folded = true; p.allIn = false; }
    p.bet = 0; p.contributed = 0; p.lastGain = 0; p.acted = false;
  });

  const findNextFunded = (fromIdx) => {
    let idx = fromIdx;
    for (let i = 0; i < n; i++) {
      idx = (idx + 1) % n;
      if (!gameState.players[idx].spectatorOnly && !gameState.players[idx].folded) return idx;
    }
    return fromIdx;
  };

  gameState.sbIndex = funded.length === 2 ? gameState.dealerIndex : findNextFunded(gameState.dealerIndex);
  gameState.bbIndex = findNextFunded(gameState.sbIndex);

  const sbP = gameState.players[gameState.sbIndex];
  const bbP = gameState.players[gameState.bbIndex];
  const sbPay = Math.min(sbP.chips, gameState.settings.smallBlind);
  sbP.chips -= sbPay; sbP.bet = sbPay; sbP.contributed = sbPay; if (sbP.chips === 0) sbP.allIn = true;
  const bbPay = Math.min(bbP.chips, gameState.settings.bigBlind);
  bbP.chips -= bbPay; bbP.bet = bbPay; bbP.contributed = bbPay; if (bbP.chips === 0) bbP.allIn = true;

  gameState.pot = sbPay + bbPay;
  gameState.currentBet = Math.max(sbPay, bbPay);
  gameState.turnIndex = findNextFunded(gameState.bbIndex);
  startTurnTimer();
}

function buildPotsAndPayouts(handScores) {
  const players = gameState.players;
  const payouts = new Array(players.length).fill(0);

  const nonFoldedContribs = players.map(p => (!p.folded && !p.spectatorOnly ? p.contributed : 0)).filter(v => v > 0);
  const maxEligibleContrib = nonFoldedContribs.length ? Math.max(...nonFoldedContribs) : 0;

  const workingContrib = players.map(p => p.contributed);
  players.forEach((p, i) => {
    if (workingContrib[i] > maxEligibleContrib) {
      const refund = workingContrib[i] - maxEligibleContrib;
      payouts[i] += refund;
      workingContrib[i] = maxEligibleContrib;
    }
  });

  const levels = [...new Set(workingContrib.filter(v => v > 0))].sort((a, b) => a - b);
  let prevLevel = 0;

  for (const level of levels) {
    const slice = level - prevLevel;
    let potChunk = 0;
    const eligible = [];

    players.forEach((p, i) => {
      if (workingContrib[i] > prevLevel) {
        potChunk += Math.min(workingContrib[i] - prevLevel, slice);
        if (!p.folded && !p.spectatorOnly) eligible.push(i);
      }
    });

    if (potChunk > 0 && eligible.length > 0) {
      let bestScore = null;
      let winners = [];
      for (const idx of eligible) {
        const sc = handScores[idx];
        if (!sc) continue;
        if (!bestScore || compareScore(sc, bestScore) > 0) { bestScore = sc; winners = [idx]; }
        else if (compareScore(sc, bestScore) === 0) winners.push(idx);
      }
      if (winners.length === 0) winners = [eligible[0]];
      const share = Math.floor(potChunk / winners.length);
      const rem = potChunk % winners.length;
      winners.forEach((wIdx, k) => { payouts[wIdx] += share + (k === 0 ? rem : 0); });
    }
    prevLevel = level;
  }

  return payouts;
}

function finishHandWithWinners(fallbackIndices, handName) {
  clearAllTimers();
  gameState.turnIndex = -1;
  const potTotal = gameState.pot;

  const contenders = activeNonFoldedIndices();
  const handScores = {};
  let topScore = null;
  let topWinners = [];

  if (contenders.length === 1) {
    topWinners = [contenders[0]];
  } else {
    for (const idx of contenders) {
      const sc = evaluateBestHand([...gameState.players[idx].hand, ...gameState.communityCards]);
      handScores[idx] = sc;
      if (!topScore || compareScore(sc, topScore) > 0) { topScore = sc; topWinners = [idx]; }
      else if (compareScore(sc, topScore) === 0) topWinners.push(idx);
    }
  }
  if (topWinners.length === 0) topWinners = fallbackIndices.length ? fallbackIndices : [0];

  const payouts = buildPotsAndPayouts(handScores);
  const winnerNames = [];

  gameState.players.forEach((p, i) => {
    const pay = payouts[i] || 0;
    p.chips += pay;
    p.lastGain = topWinners.includes(i) ? pay : 0;
    if (topWinners.includes(i)) winnerNames.push(p.username);
    p.bet = 0; p.contributed = 0; p.acted = false; p.allIn = false;
  });

  gameState.roundCount += 1;
  const fundedAfter = gameState.players.filter(p => !p.spectatorOnly && p.chips > 0);
  const isGameOver = gameState.settings.endOnZeroChips && fundedAfter.length <= 1;

  const effectiveName = contenders.length === 1 ? 'คู่แข่งหมอบทั้งหมด' : (topScore ? topScore.name : handName);
  const totalPaid = payouts.reduce((s, v) => s + v, 0);
  const shareDisplay = winnerNames.length ? Math.floor(totalPaid / winnerNames.length) : potTotal;

  const banner = {
    winners: winnerNames, handName: effectiveName, amount: totalPaid || potTotal,
    share: shareDisplay, round: gameState.roundCount, isGameOver
  };
  gameState.winnerBanner = banner;
  gameState.winnerHistory = [banner, ...gameState.winnerHistory].slice(0, 8);
  gameState.pot = 0;
  gameState.isAllInShootout = false;

  if (isGameOver) {
    gameState.phase = 'gameover';
    broadcastState();
    return;
  }

  gameState.phase = 'showdown';
  if (gameState.roundCount % gameState.settings.increaseEveryRounds === 0) {
    gameState.settings.smallBlind *= gameState.settings.blindMultiplier;
    gameState.settings.bigBlind *= gameState.settings.blindMultiplier;
    io.emit('systemMessage', `ขึ้นระดับ Blind! ${gameState.settings.smallBlind}/${gameState.settings.bigBlind}`);
  }
  broadcastState();
  autoNextHandle = setTimeout(() => startNewHand(), 5500);
}

function advancePhase() {
  gameState.players.forEach((p) => { p.bet = 0; p.acted = false; });
  gameState.currentBet = 0;

  if (gameState.phase === 'preflop') {
    gameState.communityCards.push(gameState.deck.pop(), gameState.deck.pop(), gameState.deck.pop());
    gameState.phase = 'flop'; gameState.dealSeq += 1;
  } else if (gameState.phase === 'flop') {
    gameState.communityCards.push(gameState.deck.pop());
    gameState.phase = 'turn'; gameState.dealSeq += 1;
  } else if (gameState.phase === 'turn') {
    gameState.communityCards.push(gameState.deck.pop());
    gameState.phase = 'river'; gameState.dealSeq += 1;
  } else if (gameState.phase === 'river') {
    return finishHandWithWinners([], 'Showdown');
  }

  if (canActIndices().length === 0) {
    gameState.isAllInShootout = isAllInShowdownActive();
    gameState.turnIndex = -1; broadcastState();
    autoNextHandle = setTimeout(() => advancePhase(), 1200);
    return;
  }

  const n = gameState.players.length;
  let nextIdx = gameState.dealerIndex;
  for (let i = 0; i < n; i++) {
    nextIdx = (nextIdx + 1) % n;
    if (!gameState.players[nextIdx].spectatorOnly && !gameState.players[nextIdx].folded && !gameState.players[nextIdx].allIn) { gameState.turnIndex = nextIdx; break; }
  }
  startTurnTimer();
}

function handlePlayerAction(username, action, amount) {
  const currentPlayer = gameState.players[gameState.turnIndex];
  if (!currentPlayer || currentPlayer.username !== username || currentPlayer.spectatorOnly) return;
  if (!['preflop', 'flop', 'turn', 'river'].includes(gameState.phase)) return;

  if (action === 'fold') {
    currentPlayer.folded = true; currentPlayer.acted = true;
  } else if (action === 'call') {
    const pay = Math.min(currentPlayer.chips, Math.max(0, gameState.currentBet - currentPlayer.bet));
    currentPlayer.chips -= pay; currentPlayer.bet += pay; currentPlayer.contributed += pay; gameState.pot += pay;
    if (currentPlayer.chips === 0) currentPlayer.allIn = true;
    currentPlayer.acted = true;
  } else if (action === 'raise') {
    const minRaise = gameState.currentBet + gameState.settings.bigBlind;
    const targetBet = Math.max(minRaise, parseInt(amount, 10) || minRaise);
    const pay = Math.min(currentPlayer.chips, Math.max(0, targetBet - currentPlayer.bet));
    currentPlayer.chips -= pay; currentPlayer.bet += pay; currentPlayer.contributed += pay; gameState.pot += pay;
    if (currentPlayer.bet > gameState.currentBet) {
      gameState.currentBet = currentPlayer.bet;
      gameState.players.forEach((p) => {
        if (p.username !== currentPlayer.username && !p.spectatorOnly && !p.folded && !p.allIn) p.acted = false;
      });
    }
    if (currentPlayer.chips === 0) currentPlayer.allIn = true;
    currentPlayer.acted = true;
  }

  const survivors = activeNonFoldedIndices();
  if (survivors.length === 1) {
    gameState.isAllInShootout = false;
    return finishHandWithWinners(survivors, 'คู่แข่งหมอบทั้งหมด');
  }

  const needToAct = canActIndices();
  const roundComplete = needToAct.every(i => gameState.players[i].acted && gameState.players[i].bet === gameState.currentBet);
  if (roundComplete || needToAct.length === 0) {
    gameState.isAllInShootout = isAllInShowdownActive();
    clearAllTimers(); gameState.turnIndex = -1; broadcastState();
    autoNextHandle = setTimeout(() => advancePhase(), 800);
    return;
  }

  const n = gameState.players.length;
  let nextIdx = gameState.turnIndex;
  for (let i = 0; i < n; i++) {
    nextIdx = (nextIdx + 1) % n;
    if (!gameState.players[nextIdx].spectatorOnly && !gameState.players[nextIdx].folded && !gameState.players[nextIdx].allIn) { gameState.turnIndex = nextIdx; break; }
  }
  startTurnTimer();
}

io.on('connection', (socket) => {
  socket.on('login', ({ code, token }, callback) => {
    if (token) {
      const existing = gameState.players.find(p => p.token === token);
      if (existing) {
        if (existing.disconnectTimer) { clearTimeout(existing.disconnectTimer); existing.disconnectTimer = null; }
        existing.socketId = socket.id; existing.connected = true;
        callback({ ok: true, username: existing.username, role: existing.role, token: existing.token });
        broadcastState();
        return;
      }
    }

    const hashed = hashCode(code || '');
    const matched = USERS_CONFIG.find(u => u.hash === hashed);
    if (!matched) return callback({ ok: false, message: 'รหัสไม่ถูกต้อง' });

    const alreadyIn = gameState.players.find(p => p.username === matched.username);
    if (alreadyIn && alreadyIn.connected) return callback({ ok: false, message: 'รหัสนี้กำลังใช้งานอยู่ในห้องแล้ว' });

    const joinMidGame = gameState.phase !== 'lobby';
    const newToken = makeToken();
    if (alreadyIn) {
      if (alreadyIn.disconnectTimer) { clearTimeout(alreadyIn.disconnectTimer); alreadyIn.disconnectTimer = null; }
      alreadyIn.socketId = socket.id; alreadyIn.token = newToken; alreadyIn.connected = true;
      if (joinMidGame) {
        alreadyIn.spectatorOnly = true;
        alreadyIn.chips = 0;
        alreadyIn.hand = [];
        alreadyIn.bet = 0;
        alreadyIn.contributed = 0;
        alreadyIn.folded = true;
        alreadyIn.allIn = false;
      }
    } else {
      gameState.players.push({
        socketId: socket.id, token: newToken, connected: true, disconnectTimer: null,
        username: matched.username, role: matched.role,
        chips: joinMidGame ? 0 : gameState.settings.startingChips,
        spectatorOnly: joinMidGame,
        hand: [], bet: 0, contributed: 0, lastGain: 0, folded: joinMidGame, acted: false, allIn: false
      });
    }

    callback({ ok: true, username: matched.username, role: matched.role, token: newToken });
    if (joinMidGame) {
      socket.emit('systemMessage', 'เกมกำลังดำเนินอยู่ คุณเข้ามานั่งดู (ดูอยู่) ก่อนจนกว่าจะเริ่มเกมใหม่');
    }
    broadcastState();
  });

  const getAuthedPlayer = () => gameState.players.find(p => p.socketId === socket.id);

  socket.on('adminUpdateSettings', (s) => {
    const player = getAuthedPlayer();
    if (!player || player.role !== 'admin') return;
    gameState.settings.countdownSec = Math.max(0, parseInt(s.countdownSec, 10) || 5);
    gameState.settings.turnTimeSec = Math.max(5, parseInt(s.turnTimeSec, 10) || 20);
    gameState.settings.startingChips = Math.max(20, parseInt(s.startingChips, 10) || 1000);
    gameState.settings.smallBlind = Math.max(1, parseInt(s.smallBlind, 10) || 10);
    gameState.settings.bigBlind = Math.max(2, parseInt(s.bigBlind, 10) || 20);
    gameState.settings.increaseEveryRounds = Math.max(1, parseInt(s.increaseEveryRounds, 10) || 2);
    gameState.settings.blindMultiplier = Math.max(2, parseInt(s.blindMultiplier, 10) || 2);
    gameState.settings.endOnZeroChips = Boolean(s.endOnZeroChips);
    if (gameState.phase === 'lobby') gameState.players.forEach(p => { p.chips = gameState.settings.startingChips; });
    io.emit('systemMessage', `อัปเดตตั้งค่าแล้ว: งบ ${gameState.settings.startingChips} | Blind ${gameState.settings.smallBlind}/${gameState.settings.bigBlind}`);
    broadcastState();
  });

  socket.on('adminStartGame', () => {
    const player = getAuthedPlayer();
    if (!player || player.role !== 'admin') return;
    if (gameState.players.length < 2) return socket.emit('systemMessage', 'ต้องมีผู้เล่นอย่างน้อย 2 คน');
    clearAllTimers();
    gameState.players.forEach(p => {
      p.chips = gameState.settings.startingChips;
      p.spectatorOnly = false;
      p.lastGain = 0;
      p.contributed = 0;
    });
    gameState.winnerHistory = [];
    gameState.revealedPlayers = [];
    gameState.isAllInShootout = false;
    gameState.dealerIndex = -1;
    gameState.roundCount = 0;
    gameState.countdownRemaining = gameState.settings.countdownSec;
    if (gameState.countdownRemaining <= 0) return startNewHand();
    gameState.phase = 'countdown';
    broadcastState();
    timerHandle = setInterval(() => {
      gameState.countdownRemaining -= 1;
      if (gameState.countdownRemaining <= 0) { clearAllTimers(); startNewHand(); }
      else broadcastState();
    }, 1000);
  });

  socket.on('adminResetGame', () => {
    const player = getAuthedPlayer();
    if (!player || player.role !== 'admin') return;
    const base = defaultSettings();
    gameState.settings.smallBlind = base.smallBlind;
    gameState.settings.bigBlind = base.bigBlind;
    resetGameToLobby('Admin รีเซ็ตเกมใหม่ทั้งหมดและล้างประวัติแล้ว');
  });

  socket.on('adminSetTableTheme', (dataUrl) => {
    const player = getAuthedPlayer();
    if (!player || player.role !== 'admin') return;
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) return;
    gameState.tableImage = dataUrl;
    io.emit('systemMessage', 'Admin เปลี่ยนลายโต๊ะแล้ว');
    broadcastState();
  });

  socket.on('adminResetTableTheme', () => {
    const player = getAuthedPlayer();
    if (!player || player.role !== 'admin') return;
    gameState.tableImage = null;
    io.emit('systemMessage', 'Admin รีลายโต๊ะกลับเป็นแบบเดิมแล้ว');
    broadcastState();
  });

  socket.on('adminRevealPlayerHand', (payload) => {
    const player = getAuthedPlayer();
    if (!player || player.role !== 'admin') return;
    const username = payload && typeof payload.username === 'string' ? payload.username : '';
    const reveal = Boolean(payload && payload.reveal);
    if (!username || username === player.username) return;

    const target = gameState.players.find(p => p.username === username);
    if (!target) return;

    if (reveal) {
      if (!gameState.revealedPlayers.includes(username)) gameState.revealedPlayers.push(username);
    } else {
      gameState.revealedPlayers = gameState.revealedPlayers.filter(u => u !== username);
    }
    broadcastState();
  });

  socket.on('adminClearRevealedHands', () => {
    const player = getAuthedPlayer();
    if (!player || player.role !== 'admin') return;
    gameState.revealedPlayers = [];
    broadcastState();
  });

  socket.on('playerAction', ({ action, amount }) => {
    const player = getAuthedPlayer();
    if (!player) return;
    handlePlayerAction(player.username, action, amount);
  });

  socket.on('disconnect', () => {
    const player = getAuthedPlayer();
    if (!player) return;
    player.connected = false;
    player.disconnectTimer = setTimeout(() => {
      gameState.players = gameState.players.filter(p => p.username !== player.username);
      pruneRevealedPlayers();
      const fundedRemaining = gameState.players.filter(p => !p.spectatorOnly && p.chips > 0);
      if (fundedRemaining.length < 2) resetGameToLobby();
      else if (gameState.turnIndex >= gameState.players.length) gameState.turnIndex = 0;
      broadcastState();
    }, 20000);
    broadcastState();
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Poker Server running at http://localhost:${PORT}`));