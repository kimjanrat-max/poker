const socket = io();
const STORAGE_KEY = 'poker_session_token';
let adminPeek = false;
let betLimits = { min: 20, max: 1000, pot: 0 };
let lastDealSeq = 0;
let prevMyChips = null;
let lastBetSyncKey = '';

socket.on('connect', () => {
  const savedToken = sessionStorage.getItem(STORAGE_KEY);
  if (savedToken) {
    socket.emit('login', { token: savedToken }, (res) => {
      if (res && res.ok) enterGameUI(res);
      else sessionStorage.removeItem(STORAGE_KEY);
    });
  }
});

function enterGameUI(res) {
  document.getElementById('loginView').classList.add('hidden');
  document.getElementById('gameView').classList.remove('hidden');
  document.getElementById('myName').innerText = res.username + (res.role === 'admin' ? ' (Admin)' : '');
  if (res.role === 'admin') document.getElementById('btnAdminDrawer').classList.remove('hidden');
}

function login() {
  const code = document.getElementById('codeInput').value;
  socket.emit('login', { code }, (res) => {
    if (!res.ok) {
      document.getElementById('loginError').innerText = res.message;
      return;
    }
    sessionStorage.setItem(STORAGE_KEY, res.token);
    enterGameUI(res);
  });
}

function toggleDrawer(id) {
  document.getElementById(id).classList.toggle('hidden');
}

function renderCard(card, small = false, delayMs = 0, animate = false) {
  const smClass = small ? 'sm' : '';
  const animClass = animate ? 'deal-anim' : '';
  const style = animate ? `style="animation-delay:${delayMs}ms"` : '';
  if (card === 'hidden') return `<div class="card ${smClass} back ${animClass}" ${style}></div>`;
  return `<div class="card ${smClass} ${card.color} ${animClass}" ${style}><div class="card-top">${card.rank}${card.suit}</div><div class="card-center">${card.suit}</div></div>`;
}

function rankNameFromVal(val) {
  const map = { 14: 'A', 13: 'K', 12: 'Q', 11: 'J', 10: '10', 9: '9', 8: '8', 7: '7', 6: '6', 5: '5', 4: '4', 3: '3', 2: '2' };
  return map[val] || String(val);
}

function scoreFiveCardsClient(cards) {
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
  const groups = Object.entries(counts)
    .map(([v, c]) => ({ val: Number(v), count: c }))
    .sort((a, b) => b.count - a.count || b.val - a.val);

  if (isStraight && isFlush) return { rank: 8, name: 'Straight Flush', tie: [straightHigh], cards };
  if (groups[0].count === 4) return { rank: 7, name: 'Four of a Kind', tie: [groups[0].val, groups[1].val], cards };
  if (groups[0].count === 3 && groups[1].count === 2) return { rank: 6, name: 'Full House', tie: [groups[0].val, groups[1].val], cards };
  if (isFlush) return { rank: 5, name: 'Flush', tie: vals, cards };
  if (isStraight) return { rank: 4, name: 'Straight', tie: [straightHigh], cards };
  if (groups[0].count === 3) return { rank: 3, name: 'Three of a Kind', tie: [groups[0].val, groups[1].val, groups[2].val], cards };
  if (groups[0].count === 2 && groups[1].count === 2) return { rank: 2, name: 'Two Pair', tie: [groups[0].val, groups[1].val, groups[2].val], cards };
  if (groups[0].count === 2) return { rank: 1, name: 'One Pair', tie: [groups[0].val, groups[1].val, groups[2].val, groups[3].val], cards };
  return { rank: 0, name: 'High Card', tie: vals, cards };
}

function compareScoreClient(a, b) {
  if (a.rank !== b.rank) return a.rank - b.rank;
  for (let i = 0; i < Math.min(a.tie.length, b.tie.length); i++) {
    if (a.tie[i] !== b.tie[i]) return a.tie[i] - b.tie[i];
  }
  return 0;
}

function formatBestHandLabel(sc) {
  const t = sc.tie || [];
  const listStr = (sc.cards || []).map(c => c.rank).join('-');
  switch (sc.rank) {
    case 8: return `Straight Flush (${rankNameFromVal(t[0])} high)`;
    case 7: return `Four of a Kind (${rankNameFromVal(t[0])})`;
    case 6: return `Full House (${rankNameFromVal(t[0])} full of ${rankNameFromVal(t[1])})`;
    case 5: return `Flush (${t.map(rankNameFromVal).join(', ')})`;
    case 4: return `Straight (${rankNameFromVal(t[0])} high)`;
    case 3: return `Three of a Kind (${rankNameFromVal(t[0])})`;
    case 2: return `Two Pair (${rankNameFromVal(t[0])} & ${rankNameFromVal(t[1])})`;
    case 1: return `One Pair (${rankNameFromVal(t[0])})`;
    default: return `High Card (${listStr || t.map(rankNameFromVal).join(', ')})`;
  }
}

function computeBestFiveInfo(hand, communityCards) {
  const validHand = (hand || []).filter(c => c && c !== 'hidden' && c.val);
  const validBoard = (communityCards || []).filter(c => c && c !== 'hidden' && c.val);
  if (validHand.length < 2) return null;

  const combined = [...validHand, ...validBoard];
  if (combined.length < 5) {
    const sorted = [...validHand].sort((a, b) => b.val - a.val);
    if (sorted[0].val === sorted[1].val) return `One Pair (${sorted[0].rank})`;
    return `High Card (${sorted.map(c => c.rank).join(', ')})`;
  }

  let bestScore = null;
  const n = combined.length;
  function pick(start, combo) {
    if (combo.length === 5) {
      const sc = scoreFiveCardsClient(combo.slice());
      if (!bestScore || compareScoreClient(sc, bestScore) > 0) bestScore = sc;
      return;
    }
    for (let i = start; i < n; i++) {
      combo.push(combined[i]);
      pick(i + 1, combo);
      combo.pop();
    }
  }
  pick(0, []);
  return bestScore ? formatBestHandLabel(bestScore) : null;
}

function saveSettings() {
  socket.emit('adminUpdateSettings', {
    countdownSec: document.getElementById('setCountdown').value,
    turnTimeSec: document.getElementById('setTurnTime').value,
    startingChips: document.getElementById('setStartChips').value,
    smallBlind: document.getElementById('setSB').value,
    bigBlind: document.getElementById('setBB').value,
    increaseEveryRounds: document.getElementById('setRounds').value,
    blindMultiplier: 2,
    endOnZeroChips: document.getElementById('setEndOnZero').checked
  });
}

function startGame() { socket.emit('adminStartGame'); toggleDrawer('adminDrawer'); }

function resetGame() {
  document.getElementById('winnerHistory').innerHTML = 'ยังไม่มีผลการแข่งขัน';
  document.getElementById('winnerBanner').classList.add('hidden');
  socket.emit('adminResetGame');
  toggleDrawer('adminDrawer');
}

function uploadTableTheme(input) {
  const file = input.files && input.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    socket.emit('adminSetTableTheme', reader.result);
    input.value = '';
  };
  reader.readAsDataURL(file);
}

function resetTableTheme() {
  socket.emit('adminResetTableTheme');
}

function toggleRevealPlayer(username, currentlyRevealed) {
  socket.emit('adminRevealPlayerHand', { username, reveal: !currentlyRevealed });
}

function clearRevealedHands() {
  socket.emit('adminClearRevealedHands');
}

function togglePeek() {
  adminPeek = !adminPeek;
  document.getElementById('peekBtn').innerText = `ดูไพ่ทุกคน: ${adminPeek ? 'เปิด' : 'ปิด'}`;
  if (window.lastState) renderState(window.lastState);
}

function syncBet(val) {
  let num = parseInt(val, 10);
  if (Number.isNaN(num)) num = betLimits.min;
  if (num < betLimits.min) num = betLimits.min;
  if (num > betLimits.max) num = betLimits.max;
  document.getElementById('raiseSlider').value = num;
  document.getElementById('raiseInput').value = num;
  document.getElementById('btnRaiseVal').innerText = num;
}

function setQuickBet(type) {
  if (type === 'min') syncBet(betLimits.min);
  else if (type === 'half') syncBet(Math.round(betLimits.pot / 2));
  else if (type === 'pot') syncBet(betLimits.pot);
  else if (type === 'allin') syncBet(betLimits.max);
}

function sendAction(action) {
  socket.emit('playerAction', { action, amount: document.getElementById('raiseInput').value });
}

function renderState(state) {
  window.lastState = state;

  const tableEl = document.getElementById('tableWrapper');
  tableEl.style.backgroundImage = state.tableImage
    ? `url("${state.tableImage}")`
    : 'radial-gradient(circle, #22794c 0%, #0d3620 78%)';
  tableEl.style.backgroundSize = 'cover';
  tableEl.style.backgroundPosition = 'center';

  const shouldAnimate = state.dealSeq !== lastDealSeq;
  if (shouldAnimate) lastDealSeq = state.dealSeq;

  document.getElementById('phaseText').innerText = state.phase.toUpperCase();
  document.getElementById('startChipsText').innerText = state.settings.startingChips;
  document.getElementById('potText').innerText = Number(state.pot || 0).toLocaleString();
  document.getElementById('blindText').innerText = `${state.settings.smallBlind}/${state.settings.bigBlind}`;
  document.getElementById('roundText').innerText = state.roundCount;
  document.getElementById('countdownDisplay').innerText =
    state.phase === 'countdown' ? `เริ่มใน ${state.countdownRemaining}s` : '';

  const me = state.players.find(p => p.isSelf);
  const canEvalMe =
    me &&
    !me.folded &&
    !me.isSpectator &&
    ['preflop', 'flop', 'turn', 'river', 'showdown'].includes(state.phase);
  const bestLabel = canEvalMe ? computeBestFiveInfo(me.hand, state.communityCards) : null;

  const rankBar = document.getElementById('myHandRankBar');
  if (rankBar) {
    if (bestLabel) {
      rankBar.classList.remove('hidden');
      rankBar.innerText = `ไพ่ดีที่สุดของคุณ: ${bestLabel}`;
    } else {
      rankBar.classList.add('hidden');
      rankBar.innerText = '';
    }
  }

  document.getElementById('communityCards').innerHTML = state.communityCards
    .map((c, i) => renderCard(c, false, i * 80, shouldAnimate))
    .join('');

  const banner = document.getElementById('winnerBanner');
  if (state.winnerBanner) {
    banner.classList.remove('hidden');
    banner.innerText = state.winnerBanner.isGameOver
      ? `จบเกม! แชมป์: ${state.winnerBanner.winners.join(', ')} (${state.winnerBanner.handName})`
      : `ตา ${state.winnerBanner.round} ชนะ: ${state.winnerBanner.winners.join(', ')} (${state.winnerBanner.handName}) +${Number(state.winnerBanner.share || 0).toLocaleString()}`;
  } else {
    banner.classList.add('hidden');
  }

  const histEl = document.getElementById('winnerHistory');
  histEl.innerHTML = (state.winnerHistory && state.winnerHistory.length)
    ? state.winnerHistory.map(h => `<div class="history-item"><strong>ตา ${h.round}:</strong> ${h.winners.join(', ')} — ${h.handName} (+${Number(h.share || 0).toLocaleString()})</div>`).join('')
    : 'ยังไม่มีผลการแข่งขัน';

  if (me) {
    const bigEl = document.getElementById('myChipsBig');
    const pillEl = document.getElementById('myBankrollPill');
    bigEl.innerText = Number(me.chips || 0).toLocaleString();
    if (prevMyChips !== null && me.chips !== prevMyChips) {
      pillEl.classList.remove('flash');
      void pillEl.offsetWidth;
      pillEl.classList.add('flash');
    }
    prevMyChips = me.chips;
  }

  if (state.myRole === 'admin') {
    const revealListEl = document.getElementById('adminRevealList');
    if (revealListEl) {
      const targets = state.players.filter(p => p.username !== state.myUsername);
      revealListEl.innerHTML = targets.length
        ? targets.map(p => `
            <button type="button"
              class="reveal-btn ${p.isRevealedToAll ? 'active' : ''}"
              data-username="${encodeURIComponent(p.username)}"
              data-revealed="${Boolean(p.isRevealedToAll)}">
              ${p.username}: ${p.isRevealedToAll ? 'เปิดอยู่' : 'เปิดไพ่'}
            </button>
          `).join('')
        : '<span class="hint">ยังไม่มีผู้เล่นอื่นในโต๊ะ</span>';

      revealListEl.querySelectorAll('.reveal-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const uname = decodeURIComponent(btn.dataset.username || '');
          const isRev = btn.dataset.revealed === 'true';
          toggleRevealPlayer(uname, isRev);
        });
      });
    }
  }

  const seatsLayer = document.getElementById('seatsLayer');
  const count = state.players.length || 1;
  const selfIdx = Math.max(0, state.players.findIndex(p => p.isSelf));

  const rect = tableEl.getBoundingClientRect();
  const isPortrait = rect.height > rect.width * 0.9;
  const isPhone = Math.min(window.innerWidth, window.innerHeight) < 640;
  const isTablet = !isPhone && Math.max(window.innerWidth, window.innerHeight) <= 1366 && rect.width < 1024;

  const rx = isPhone ? (isPortrait ? 31 : 37) : (isTablet ? 39 : 41);
  const ry = isPhone ? (isPortrait ? 39 : 36) : (isTablet ? 39 : 39);
  const chipFactorX = isPhone ? 0.56 : 0.64;
  const chipFactorY = isPhone ? 0.56 : 0.62;

  const totalTurn = Math.max(1, state.turnTimeSec || 20);
  const pct = Math.max(0, Math.min(100, (state.turnRemaining / totalTurn) * 100));
  const barColor = pct > 50 ? '#27ae60' : (pct > 25 ? '#f1c40f' : '#e74c3c');

  seatsLayer.innerHTML = state.players.map((p, idx) => {
    const relIdx = (idx - selfIdx + count) % count;
    const angle = (relIdx / count) * (Math.PI * 2) + Math.PI / 2;
    const leftPct = 50 + Math.cos(angle) * rx;
    const topPct = 50 + Math.sin(angle) * ry;
    const chipLeftPct = 50 + Math.cos(angle) * (rx * chipFactorX);
    const chipTopPct = 50 + Math.sin(angle) * (ry * chipFactorY);
    const showCards = (state.myRole === 'admin' && adminPeek && p.adminPeekHand) ? p.adminPeekHand : p.hand;

    const chipStackHtml = p.bet > 0
      ? `<div class="seat-chip-stack" style="left:${chipLeftPct}%; top:${chipTopPct}%;">${Number(p.bet).toLocaleString()}</div>`
      : '';

    return `
      ${chipStackHtml}
      <div class="player-seat ${p.isSelf ? 'self' : ''} ${p.isTurn ? 'turn' : ''} ${p.folded ? 'folded' : ''} ${!p.connected ? 'offline' : ''}"
           style="left:${leftPct}%; top:${topPct}%;">
        ${p.lastGain > 0 ? `<div class="gain-pop">+${Number(p.lastGain).toLocaleString()}</div>` : ''}
        ${p.isTurn ? `
          <div class="head-timer">
            <div class="head-timer-fill" style="width:${pct}%; background:${barColor};"></div>
            <span class="head-timer-text">${state.turnRemaining}s</span>
          </div>` : ''}
        <div class="seat-name">
          <strong>${p.username}</strong>
          ${p.isSelf ? '<span class="you-tag">YOU</span>' : ''}
          ${p.isSpectator ? '<span class="spec-tag">ดูอยู่</span>' : ''}
          ${p.isDealer ? '<span class="badge d">D</span>' : ''}
          ${p.isSB ? '<span class="badge sb">SB</span>' : ''}
          ${p.isBB ? '<span class="badge bb">BB</span>' : ''}
        </div>
        <div class="seat-chips">${Number(p.chips || 0).toLocaleString()}</div>
        <div class="cards-row">${showCards.map((c, i) => renderCard(c, true, (idx * 2 + i) * 60, shouldAnimate)).join('')}</div>
      </div>
    `;
  }).join('');

  const isMyTurn = me && me.isTurn;
  document.getElementById('btnFold').disabled = !isMyTurn;
  document.getElementById('btnCall').disabled = !isMyTurn;
  document.getElementById('btnRaise').disabled = !isMyTurn || (me && me.chips === 0);

  if (me) {
    const toCall = Math.max(0, state.currentBet - me.bet);
    document.getElementById('btnCall').innerText = toCall === 0 ? 'ผ่าน' : `ตาม ${toCall}`;
    const maxBet = me.chips + me.bet;
    const minBet = Math.min(maxBet, state.currentBet + state.settings.bigBlind);
    betLimits = { min: minBet, max: maxBet, pot: state.pot };
    const slider = document.getElementById('raiseSlider');
    slider.min = minBet;
    slider.max = maxBet;
    slider.step = Math.max(1, state.settings.smallBlind);

    const betSyncKey = `${state.roundCount}|${state.phase}|${state.currentBet}|${isMyTurn ? '1' : '0'}|${minBet}|${maxBet}`;
    if (betSyncKey !== lastBetSyncKey) {
      lastBetSyncKey = betSyncKey;
      document.getElementById('raiseInput').value = 0;
      document.getElementById('raiseSlider').value = minBet;
      syncBet(minBet);
    } else {
      syncBet(document.getElementById('raiseInput').value);
    }
  }
}

socket.on('stateUpdate', renderState);
socket.on('systemMessage', (msg) => {
  document.getElementById('sysMsg').innerText = msg;
  setTimeout(() => { document.getElementById('sysMsg').innerText = ''; }, 4000);
});

window.addEventListener('resize', () => {
  if (window.lastState) renderState(window.lastState);
});
window.addEventListener('orientationchange', () => {
  setTimeout(() => { if (window.lastState) renderState(window.lastState); }, 120);
});