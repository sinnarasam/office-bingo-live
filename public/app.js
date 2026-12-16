(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const socket = createRealtime();
  const params = new URLSearchParams(location.search);
  const roomFromLink = (params.get('room') || '').trim().toUpperCase();
  let state = null;
  let currentCode = null;
  let waitingForReply = false;
  let lastWinner = null;
  let lastCalled = 0;
  let selectedOpponent = null;
  let toastTimer = null;
  const fx = window.BingoFX || { play() {}, confetti() {}, setScene() {}, toggleSfx() {}, toggleBgm() {}, sfxOn: false, bgmOn: false };
  // Previous-render values, used to fire sounds/animations only on changes.
  let prev = null;
  let pieceAt = null;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const storageKey = code => `office-bingo:session:${code}`;
  const getSavedSession = code => {
    try { return JSON.parse(localStorage.getItem(storageKey(code)) || 'null'); }
    catch { return null; }
  };
  const setSavedSession = (code, name, token) => localStorage.setItem(storageKey(code), JSON.stringify({ name, token }));
  const removeSavedSession = code => localStorage.removeItem(storageKey(code));
  const toast = message => {
    $('toast').textContent = message;
    $('toast').classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $('toast').classList.add('hidden'), 3300);
  };
  const reply = (event, data) => new Promise((resolve, reject) => {
    if (!socket.connected) return reject(new Error('연결 중이에요. 잠시 후 다시 시도해주세요.'));
    socket.emit(event, data, result => {
      if (!result?.ok) return reject(new Error(result?.error || '요청이 처리되지 않았어요.'));
      resolve(result);
    });
  });
  const nameInput = $('playerName');
  const roomInput = $('roomCode');
  roomInput.value = roomFromLink;
  nameInput.value = localStorage.getItem('office-bingo:name') || '';
  if (roomFromLink) $('joinRoom').textContent = '초대받은 게임방 입장하기 ↗';
  const setBusy = busy => {
    waitingForReply = busy;
    $('createRoom').disabled = busy;
    $('joinRoom').disabled = busy;
  };
  const syncSoundButtons = () => {
    $('sfxToggle').setAttribute('aria-pressed', String(fx.sfxOn));
    $('sfxToggle').classList.toggle('off', !fx.sfxOn);
    $('sfxToggle').title = fx.sfxOn ? '효과음 끄기' : '효과음 켜기';
    $('bgmToggle').setAttribute('aria-pressed', String(fx.bgmOn));
    $('bgmToggle').classList.toggle('off', !fx.bgmOn);
    $('bgmToggle').title = fx.bgmOn ? '배경음 끄기' : '배경음 켜기';
  };
  $('sfxToggle').addEventListener('click', () => { fx.toggleSfx(); syncSoundButtons(); });
  $('bgmToggle').addEventListener('click', () => {
    fx.toggleBgm(); syncSoundButtons();
    toast(fx.bgmOn ? (currentCode ? '🎵 배경음을 켰어요.' : '🎵 배경음을 켰어요. 게임방에 들어가면 흘러나와요.') : '🔇 배경음을 껐어요.');
  });
  syncSoundButtons();
  const join = async create => {
    if (waitingForReply) return;
    const name = nameInput.value.trim();
    if (name.length < 2 || name.length > 16) return toast('닉네임을 2~16자로 입력해주세요.');
    const code = roomInput.value.trim().toUpperCase();
    if (!create && code.length !== 6) return toast('초대 코드 6자리를 입력해주세요.');
    setBusy(true);
    try {
      const saved = create ? null : getSavedSession(code);
      const result = await reply(create ? 'room:create' : 'room:join', create ? { name } : { code, name, token: saved?.token });
      localStorage.setItem('office-bingo:name', name);
      setSavedSession(result.code, saved?.name || name, result.token);
      currentCode = result.code;
      history.replaceState(null, '', `/?room=${encodeURIComponent(currentCode)}`);
      $('welcome').classList.add('hidden');
      $('game').classList.remove('hidden');
    } catch (error) { toast(error.message); }
    finally { setBusy(false); }
  };
  $('createRoom').addEventListener('click', () => join(true));
  $('joinRoom').addEventListener('click', () => join(false));
  [nameInput, roomInput].forEach(el => el.addEventListener('keydown', e => {
    if (e.key === 'Enter') join(false);
  }));
  const sendAction = async (event, data = {}) => {
    try { await reply(event, data); }
    catch (error) { toast(error.message); }
  };
  $('startGame').addEventListener('click', () => sendAction('game:start'));
  $('resetGame').addEventListener('click', () => {
    if (state?.status === 'playing' && !window.confirm('진행 중인 게임을 초기화할까요? 모든 체크가 지워지고 대기 상태로 돌아갑니다.')) return;
    sendAction('game:reset');
  });
  $('endGame').addEventListener('click', () => {
    if (!window.confirm('게임을 지금 종료할까요? 우승자 없이 끝납니다.')) return;
    sendAction('game:end');
  });
  $('skipTurn').addEventListener('click', () => sendAction('turn:skip'));
  const inviteLink = () => `${location.origin}/?room=${encodeURIComponent(currentCode)}`;
  const copyInvite = async () => {
    if (!currentCode) return;
    try { await navigator.clipboard.writeText(inviteLink()); toast('초대 링크가 복사됐어요! 동료에게 보내보세요 🔗'); }
    catch { window.prompt('초대 링크를 복사해주세요.', inviteLink()); }
  };
  $('copyInvite').addEventListener('click', copyInvite);
  $('shareInvite').addEventListener('click', async () => {
    if (!currentCode) return;
    if (!navigator.share) return copyInvite();
    try { await navigator.share({ title: '오피스 빙고 클럽', text: `우리 같이 빙고해요! 게임방 코드: ${currentCode}`, url: inviteLink() }); }
    catch (error) { if (error.name !== 'AbortError') copyInvite(); }
  });
  $('leaveRoom').addEventListener('click', async () => {
    const oldCode = currentCode;
    currentCode = null;
    state = null;
    selectedOpponent = null;
    if (oldCode) removeSavedSession(oldCode);
    try { await reply('room:leave', {}); } catch { /* rejoining is opt-in after a network error */ }
    history.replaceState(null, '', '/');
    $('game').classList.add('hidden');
    $('welcome').classList.remove('hidden');
    $('roomCode').value = '';
    fx.setScene(false);
    prev = null;
    hideResult();
    hidePiece();
    closeModal();
  });
  const lines = [];
  for (let r = 0; r < 5; r++) lines.push(Array.from({ length: 5 }, (_, c) => r * 5 + c));
  for (let c = 0; c < 5; c++) lines.push(Array.from({ length: 5 }, (_, r) => r * 5 + c));
  lines.push([0,6,12,18,24], [4,8,12,16,20]);
  const completedIndices = marks => new Set(lines.filter(line => line.every(index => marks[index])).flat());
  const countLines = marks => lines.filter(line => line.every(i => marks[i])).length;
  // Tiles that would complete at least one line ("리치" tiles).
  const reachTiles = marks => {
    const set = new Set();
    lines.forEach(line => { const open = line.filter(i => !marks[i]); if (open.length === 1) set.add(open[0]); });
    return set;
  };
  // Tiles that would make this board reach the goal (= win) if called next.
  const winTiles = (marks, goal) => {
    const set = new Set();
    reachTiles(marks).forEach(i => { const m = marks.slice(); m[i] = true; if (countLines(m) >= goal) set.add(i); });
    return set;
  };
  // { playerId: [phrases that would make them win] } for everyone one call away from winning.
  const nearWinners = () => {
    const out = {};
    (state?.players || []).forEach(p => {
      const w = winTiles(p.marks, state.goal || 3);
      if (w.size) out[p.id] = [...w].map(i => p.board[i]);
    });
    return out;
  };
  // Name stamp: who picked this situation, in that player's own color (fixed by turn order).
  const STAMP_COLORS = 8;
  const stampColor = id => {
    const order = state?.turnOrder?.length ? state.turnOrder : (state?.players || []).map(p => p.id);
    const i = order.indexOf(id);
    return (i < 0 ? 0 : i) % STAMP_COLORS;
  };
  const makeTile = (text, marked, completed, enabled, onClick, extra = '') => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `bingo-tile${marked ? ' checked' : ''}${completed && marked ? ' completed' : ''}${extra}`;
    button.textContent = text;
    const pick = marked ? state?.picks?.[text] : null;
    if (pick) {
      const stamp = document.createElement('span');
      stamp.className = `tile-stamp stamp-${stampColor(pick.id)}`;
      stamp.textContent = pick.name;
      stamp.setAttribute('aria-hidden', 'true');
      button.title = `${pick.name}님이 고른 상황`;
      button.append(stamp);
    }
    button.disabled = !enabled;
    button.setAttribute('aria-pressed', String(marked));
    if (enabled) button.addEventListener('click', onClick);
    return button;
  };
  // effects: { justIdx, flashSet, delay } — only for my own board.
  const fillBoard = (element, board, marks, enabled, effects = {}) => {
    const completed = completedIndices(marks);
    const fragment = document.createDocumentFragment();
    const reach = effects.tension ? reachTiles(marks) : null;
    const win = effects.tension ? winTiles(marks, state?.goal || 3) : null;
    board.forEach((text, index) => {
      // Only unchecked tiles can be picked, and only on my turn.
      let extra = '';
      if (effects.justIdx === index) extra += ' just-marked';
      if (effects.flashSet?.has(index)) extra += ' line-flash';
      if (win?.has(index)) extra += ' win-tile';
      else if (reach?.has(index)) extra += ' reach-tile';
      if (!marks[index] && effects.danger?.has(text) && !win?.has(index)) extra += ' danger-tile';
      const tile = makeTile(text, marks[index], completed.has(index), enabled && !marks[index], () => pickTile(tile, index), extra);
      if (extra) tile.style.setProperty('--land-delay', `${effects.delay || 0}ms`);
      if (extra.includes('win-tile')) tile.title = '🔥 이 상황이 나오면 내가 우승!';
      else if (extra.includes('danger-tile')) tile.title = `⚠️ 고르면 ${effects.danger.get(text)}님이 우승해요`;
      fragment.append(tile);
    });
    element.replaceChildren(fragment);
    return completed;
  };
  const pickTile = (tile, index) => {
    fx.play('click');
    tile.classList.add('pressed');
    $('board').classList.add('picking');
    sendAction('board:toggle', { index }).finally(() => $('board').classList.remove('picking'));
  };

  // ---- Bingo piece (빙고말): hops across my board to the tile just called ----
  const piece = $('bingoPiece');
  const tileCenter = index => {
    const tile = $('board').children[index];
    if (!tile) return null;
    const stage = $('boardStage').getBoundingClientRect();
    const r = tile.getBoundingClientRect();
    // Rest in the tile's bottom-right corner so the situation text stays readable.
    return { x: r.left - stage.left + r.width - Math.min(18, r.width * 0.22), y: r.top - stage.top + r.height - 4 };
  };
  const placePiece = index => {
    const c = tileCenter(index);
    if (c) piece.style.transform = `translate(${c.x}px, ${c.y}px)`;
  };
  function hidePiece() {
    piece.getAnimations().forEach(a => a.cancel());
    piece.classList.add('hidden');
    pieceAt = null;
  }
  const hopCount = (from, to) => {
    if (from === null) return 1;
    const d = Math.max(Math.abs((from % 5) - (to % 5)), Math.abs(Math.floor(from / 5) - Math.floor(to / 5)));
    return Math.max(1, Math.min(3, Math.ceil(d / 2)));
  };
  const HOP_MS = 330;
  const flightTime = (from, to) => reducedMotion ? 120 : (from === null ? 520 : hopCount(from, to) * HOP_MS);
  const movePiece = (to, label, colorIdx) => {
    const end = tileCenter(to);
    if (!end) return;
    $('pieceLabel').textContent = label;
    piece.dataset.color = String(colorIdx % 4);
    const wasHidden = piece.classList.contains('hidden');
    piece.classList.remove('hidden');
    piece.getAnimations().forEach(a => a.cancel());
    const from = wasHidden ? null : pieceAt;
    const start = from === null ? { x: end.x, y: -70 } : tileCenter(from);
    const hops = hopCount(from, to);
    const duration = flightTime(from, to);
    const frames = [];
    const steps = 10;
    for (let h = 0; h < hops; h++) {
      const a = { x: start.x + (end.x - start.x) * h / hops, y: start.y + (end.y - start.y) * h / hops };
      const b = { x: start.x + (end.x - start.x) * (h + 1) / hops, y: start.y + (end.y - start.y) * (h + 1) / hops };
      const seg = Math.hypot(b.x - a.x, b.y - a.y);
      const height = from === null ? 0 : 34 + seg * 0.35;
      for (let i = h === 0 ? 0 : 1; i <= steps; i++) {
        const t = i / steps;
        const x = a.x + (b.x - a.x) * t;
        const y = a.y + (b.y - a.y) * t - height * 4 * t * (1 - t);
        const squash = i === steps ? 'scale(1.18, .82)' : i === 0 && h > 0 ? 'scale(1.12, .88)' : 'scale(1)';
        // The flight uses the first 92% of the animation; the rest settles the squash.
        frames.push({ transform: `translate(${x}px, ${y}px) ${squash}`, offset: Math.min(0.92, 0.92 * (h + t) / hops) });
      }
    }
    frames.push({ transform: `translate(${end.x}px, ${end.y}px) scale(1)`, offset: 1 });
    pieceAt = to;
    piece.style.transform = `translate(${end.x}px, ${end.y}px)`;
    piece.animate(frames, { duration: duration + 120, easing: 'linear' });
    if (!reducedMotion) for (let h = 0; h < hops; h++) setTimeout(() => fx.play('hop'), h * HOP_MS);
    setTimeout(() => { fx.play('stamp'); piece.classList.remove('landed'); void piece.offsetWidth; piece.classList.add('landed'); }, duration);
  };
  window.addEventListener('resize', () => { if (pieceAt !== null && !piece.classList.contains('hidden')) placePiece(pieceAt); });
  const renderPlayers = players => {
    $('playerCount').textContent = `${players.length}명`;
    const leaders = document.createDocumentFragment();
    const members = document.createDocumentFragment();
    const medals = ['🥇','🥈','🥉'];
    const order = state.turnOrder?.length ? state.turnOrder : [];
    const nearMap = nearWinners();
    players.forEach((player, index) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `leader-row${player.id === state.self.id ? ' self' : ''}${player.id === state.turnId ? ' turn' : ''}${state.status === 'playing' && nearMap[player.id] ? ' near' : ''}`;
      row.title = `${player.name}님의 빙고판 보기`;
      const rank = document.createElement('span');
      rank.className = 'rank'; rank.textContent = medals[index] || String(index + 1);
      const avatar = document.createElement('span');
      avatar.className = `avatar color-${index % 4}`;
      avatar.textContent = [...player.name][0];
      const label = document.createElement('span');
      label.className = 'leader-name';
      const labelName = document.createElement('strong'); labelName.textContent = `${player.name}${player.id === state.self.id ? ' (나)' : ''}`;
      const desc = document.createElement('small'); desc.textContent = `${state.status === 'playing' && nearMap[player.id] ? '🔥 리치 · ' : ''}${player.id === state.turnId ? '🎯 지금 차례 · ' : ''}${player.isHost ? '👑 방장 · ' : ''}${player.connected ? '온라인' : '오프라인'}`;
      label.append(labelName, desc);
      const stats = document.createElement('span'); stats.className = 'leader-stats';
      const bold = document.createElement('strong'); bold.textContent = `${player.lines} 빙고`;
      const small = document.createElement('small'); small.textContent = `${player.checked}칸 체크`;
      stats.append(bold, small);
      row.append(rank, avatar, label, stats);
      row.addEventListener('click', () => openModal(player.id));
      leaders.append(row);
    });
    // Members are listed in turn order (= order of joining) while a game is on.
    const byOrder = order.length ? order.map(id => players.find(p => p.id === id)).filter(Boolean) : players;
    byOrder.forEach((player, index) => {
      const member = document.createElement('span');
      member.className = `member${!player.connected ? ' offline' : ''}${player.id === state.turnId ? ' turn' : ''}`;
      const dot = document.createElement('span'); dot.className = 'online-dot';
      const prefix = order.length ? `${index + 1}. ` : '';
      member.append(dot, document.createTextNode(`${prefix}${player.name}${player.isHost ? ' 👑' : ''}${player.id === state.turnId ? ' 🎯' : ''}`));
      members.append(member);
    });
    $('leaderboard').replaceChildren(leaders);
    $('members').replaceChildren(members);
  };
  // ---- Game-over popup: congratulations, final ranking, new game / quit ----
  let resultTimer = null;
  const resultOpen = () => !$('resultModal').classList.contains('hidden');
  const fillResult = () => {
    if (!state) return;
    const winners = state.winnerIds?.length ? state.winnerIds : (state.winnerId ? [state.winnerId] : []);
    const names = winners.map(id => state.players.find(p => p.id === id)?.name).filter(Boolean);
    const iWon = winners.includes(state.self.id);
    const isHost = state.hostId === state.self.id;
    $('resultModal').classList.toggle('won', iWon);
    if (state.endedByHost) {
      $('resultIcon').textContent = '🛑';
      $('resultTitle').textContent = '게임이 종료됐어요';
      $('resultMessage').textContent = '방장이 게임을 끝냈어요. 지금까지의 순위를 확인해 보세요!';
    } else if (iWon) {
      $('resultIcon').textContent = '🏆';
      $('resultTitle').textContent = names.length > 1 ? '공동 우승! 축하해요!' : '우승을 축하해요!';
      $('resultMessage').textContent = names.length > 1
        ? `🎉 ${names.join(', ')}님이 함께 3빙고를 완성했어요! 오늘의 빙고왕은 바로 여러분!`
        : `🎉 ${names[0]}님, 가장 먼저 3빙고를 완성했어요! 오늘의 빙고왕입니다!`;
    } else {
      $('resultIcon').textContent = '🎉';
      $('resultTitle').textContent = `${names.join(', ') || '동료'}님 우승!`;
      $('resultMessage').textContent = `👏 ${names.join(', ')}님이 먼저 3빙고를 완성했어요. 모두 축하해 주세요! 다음 판은 내가 이길 차례!`;
    }
    $('resultSummary').textContent = `${state.calledCount || 0}개 상황 · ${state.players.length}명 참가`;
    const medals = ['🥇', '🥈', '🥉'];
    const list = document.createDocumentFragment();
    state.players.forEach((player, index) => {
      const li = document.createElement('li');
      li.className = `result-row${winners.includes(player.id) ? ' winner' : ''}${player.id === state.self.id ? ' self' : ''}`;
      li.style.animationDelay = `${0.25 + index * 0.08}s`;
      const rank = document.createElement('span'); rank.className = 'result-rank'; rank.textContent = medals[index] || `${index + 1}위`;
      const name = document.createElement('strong'); name.textContent = `${player.name}${player.id === state.self.id ? ' (나)' : ''}${winners.includes(player.id) ? ' 👑' : ''}`;
      const stat = document.createElement('span'); stat.className = 'result-stat';
      const lines = document.createElement('b'); lines.textContent = `${player.lines} 빙고`;
      const checked = document.createElement('small'); checked.textContent = `${player.checked}칸`;
      stat.append(lines, checked);
      li.append(rank, name, stat);
      list.append(li);
    });
    $('resultRanking').replaceChildren(list);
    $('resultNewGame').textContent = isHost ? '🔄 새로 게임 시작' : '🔄 새 게임 기다리기';
    $('resultNote').textContent = isHost
      ? '👑 방장이 누르면 모두의 판이 새로 섞이고 바로 다음 판이 시작돼요.'
      : '방장이 새 게임을 시작하면 이 창이 닫히고 자동으로 시작돼요.';
  };
  const showResult = () => {
    clearTimeout(resultTimer);
    resultTimer = null;
    if (state?.status !== 'finished') return;
    closeModal();
    fillResult();
    $('resultModal').classList.remove('hidden');
  };
  const hideResult = () => {
    clearTimeout(resultTimer);
    resultTimer = null;
    $('resultModal').classList.add('hidden');
  };
  $('closeResult').addEventListener('click', hideResult);
  $('resultNewGame').addEventListener('click', async () => {
    if (state?.hostId !== state?.self.id) {
      hideResult();
      return toast('방장이 새 게임을 시작하면 바로 알려드릴게요! ⏳');
    }
    const btn = $('resultNewGame');
    btn.disabled = true;
    try {
      await reply('game:reset', {});
      if (state.players.filter(p => p.connected).length >= 2) {
        await reply('game:start', {});
        toast('🚀 새 게임 시작! 판이 새로 섞였어요.');
      } else toast('새 게임을 준비했어요. 동료가 들어오면 시작 버튼을 눌러주세요.');
      hideResult();
    } catch (error) { toast(error.message); }
    finally { btn.disabled = false; }
  });
  $('resultQuit').addEventListener('click', () => { hideResult(); $('leaveRoom').click(); });

  // ---- Tension banner ----
  const renderTension = (myWin, rivals, myTurn) => {
    const bar = $('tensionBar');
    bar.className = 'tension-bar';
    if (myWin) {
      bar.classList.add('mine');
      bar.textContent = `🔥 리치! ${myWin === 1 ? '노란 칸 하나' : `노란 칸 ${myWin}개 중 하나`}만 나오면 우승!${myTurn ? ' 지금 직접 골라 보세요!' : ''}`;
    } else if (rivals.length) {
      bar.classList.add('rival');
      bar.textContent = `⚠️ ${rivals.join(', ')}님 우승 직전! ${myTurn ? '빨간 점선 칸을 고르면 상대가 이겨요.' : '내 차례엔 빨간 점선 칸을 피하세요.'}`;
    } else bar.classList.add('hidden');
  };
  // ---- Turn timer (server is the referee; this is only the countdown display) ----
  let timerDeadline = null, timerTotal = 0, timerRaf = null, lastTickSec = null, timerMine = false;
  const timerLoop = () => {
    timerRaf = null;
    if (timerDeadline === null) return;
    const left = Math.max(0, timerDeadline - performance.now()) / 1000;
    const sec = Math.ceil(left);
    $('timerFill').style.transform = `scaleX(${timerTotal ? Math.min(1, left / timerTotal) : 0})`;
    $('timerText').textContent = `${sec}초`;
    const urgent = left <= 5;
    $('turnTimer').classList.toggle('urgent', urgent);
    $('board').classList.toggle('hurry', urgent && timerMine);
    if (timerMine && urgent && sec !== lastTickSec && sec > 0) { fx.play(sec <= 3 ? 'tickHigh' : 'tick'); lastTickSec = sec; }
    if (left > 0) timerRaf = requestAnimationFrame(timerLoop);
  };
  const syncTimer = myTurn => {
    const on = state?.status === 'playing' && state.turnRemaining !== null && state.turnRemaining !== undefined;
    $('turnTimer').classList.toggle('hidden', !on);
    $('turnTimer').classList.toggle('mine', on && myTurn);
    if (!on) { timerDeadline = null; $('board').classList.remove('hurry'); return; }
    timerMine = myTurn;
    timerTotal = state.turnSeconds || 20;
    timerDeadline = performance.now() + state.turnRemaining * 1000;
    $('timerWho').textContent = myTurn ? '내 차례' : `${state.turnName || ''}님 차례`;
    lastTickSec = null;
    if (!timerRaf) timerRaf = requestAnimationFrame(timerLoop);
  };
  $('turnSeconds').addEventListener('change', e => sendAction('settings:update', { turnSeconds: Number(e.target.value) }));
  $('openScreen').addEventListener('click', () => { if (currentCode) window.open(`/screen?room=${encodeURIComponent(currentCode)}`, '_blank', 'noopener'); });
  // ---- Emoji reactions ----
  const spawnReaction = (emoji, name, mine) => {
    const layer = $('reactionLayer');
    if (layer.childElementCount > 30) layer.firstElementChild.remove();
    const el = document.createElement('div');
    el.className = `reaction-float${mine ? ' mine' : ''}`;
    el.style.left = `${8 + Math.random() * 78}%`;
    el.style.setProperty('--drift', `${(Math.random() * 80 - 40).toFixed(0)}px`);
    const e = document.createElement('span'); e.className = 'reaction-emoji'; e.textContent = emoji;
    const n = document.createElement('span'); n.className = 'reaction-name'; n.textContent = name;
    el.append(e, n);
    layer.append(el);
    setTimeout(() => el.remove(), 2600);
  };
  document.querySelectorAll('#reactionBar button').forEach(btn => btn.addEventListener('click', () => {
    if (!socket.connected || !currentCode) return;
    fx.play('pop');
    const bar = $('reactionBar');
    bar.classList.add('cooling');
    setTimeout(() => bar.classList.remove('cooling'), 700);
    socket.emit('reaction', { emoji: btn.dataset.emoji }, () => {});
  }));
  socket.on('room:reaction', r => {
    if (!state) return;
    const mine = r.id === state.self?.id;
    if (!mine) fx.play('pop');
    spawnReaction(r.emoji, r.name, mine);
  });

  const render = () => {
    if (!state || !currentCode) return;
    const me = state.players.find(player => player.id === state.self.id);
    if (!me) return;
    const playing = state.status === 'playing';
    const waiting = state.status === 'waiting';
    const finished = state.status === 'finished';
    const isHost = state.hostId === state.self.id;
    $('roomLabel').textContent = state.code;
    $('statusBadge').textContent = waiting ? '● 대기 중' : playing ? '● 게임 진행 중' : '★ 게임 종료';
    $('statusBadge').classList.toggle('active', playing);
    $('myName').textContent = me.name;
    $('myLines').textContent = me.lines;
    $('myChecked').textContent = `${me.checked} / 25 체크`;
    const myTurn = playing && state.turnId === state.self.id;
    const last = state.lastCall;
    const lastText = last ? ` 방금 ${last.name}님이 “${last.phrase}” 선택 (${last.n}/25)` : '';
    const notice = $('notice');
    notice.classList.toggle('winner', finished);
    notice.classList.toggle('myturn', myTurn);
    notice.textContent = waiting
      ? `${isHost ? '동료를 초대하고 시작 버튼을 눌러주세요.' : '방장이 게임을 시작하길 기다려주세요.'} 현재 ${state.players.length}명 참가 중! 들어온 순서대로 차례가 돌아가요.`
      : myTurn ? `🎯 내 차례! 빙고판에서 상황 하나를 골라주세요. 고른 상황은 모두의 판에 체크돼요.${lastText}`
      : playing ? `⏳ ${state.turnName || '다음 참가자'}님 차례예요.${lastText}`
      : state.endedByHost ? '🛑 방장이 게임을 종료했어요. 방장이 초기화하면 새 라운드를 시작할 수 있어요.'
      : `🎉 ${state.winnerName}님이 먼저 3빙고 완성! 축하합니다!`;
    // ---- game-feel effects (sounds, piece, stamp, line flash) ----
    fx.setScene(true);
    const first = prev === null;
    const newCall = !first && (state.calledCount || 0) > prev.called && last;
    const justIdx = newCall ? state.self.board.indexOf(last.phrase) : -1;
    const delay = justIdx >= 0 ? flightTime(piece.classList.contains('hidden') ? null : pieceAt, justIdx) : 0;
    const nowCompleted = completedIndices(state.self.marks);
    const flashSet = first ? null : new Set([...nowCompleted].filter(i => !prev.completed.has(i)));
    // ---- tension: my reach tiles, opponents one call from winning ----
    const near = playing ? nearWinners() : {};
    const danger = new Map();
    Object.entries(near).forEach(([id, phrases]) => {
      if (id === state.self.id) return;
      const who = state.players.find(p => p.id === id)?.name || '동료';
      phrases.forEach(ph => danger.set(ph, danger.has(ph) ? `${danger.get(ph)}, ${who}` : who));
    });
    const myWin = playing && near[state.self.id] ? near[state.self.id].length : 0;
    const rivals = Object.keys(near).filter(id => id !== state.self.id).map(id => state.players.find(p => p.id === id)?.name).filter(Boolean);
    renderTension(myWin, rivals, myTurn);
    fillBoard($('board'), state.self.board, state.self.marks, myTurn, { justIdx, flashSet, delay, tension: playing, danger });
    $('board').classList.toggle('waiting-turn', playing && !myTurn);
    $('board').classList.toggle('my-turn', myTurn);
    if (justIdx >= 0) {
      const pickerIndex = state.players.findIndex(p => p.name === last.name);
      try { movePiece(justIdx, [...last.name][0] || '★', Math.max(0, pickerIndex)); }
      catch { placePiece(justIdx); fx.play('stamp'); } // effects must never block the game
    } else if (first && last && (state.calledCount || 0) > 0) {
      // Joined/refreshed mid-game: show the piece resting on the last call without animation.
      const idx = state.self.board.indexOf(last.phrase);
      if (idx >= 0) { $('pieceLabel').textContent = [...last.name][0] || '★'; piece.classList.remove('hidden'); pieceAt = idx; placePiece(idx); }
    }
    if ((state.calledCount || 0) === 0 && !piece.classList.contains('hidden')) hidePiece();
    if (!first && playing) {
      if (myWin && !prev.myWin) { setTimeout(() => { fx.play('reach'); toast(`🔥 리치! ${myWin === 1 ? '이 한 칸' : `${myWin}칸 중 하나`}만 나오면 우승!`); }, delay + 450); }
      const newRivals = rivals.filter(n => !(prev.rivals || []).includes(n));
      if (newRivals.length && !myWin) setTimeout(() => { fx.play('danger'); toast(`⚠️ ${newRivals.join(', ')}님 우승 직전! 내 판의 빨간 점선 칸은 피하세요.`); }, delay + 650);
    }
    if (!first && newCall && last.auto) setTimeout(() => fx.play('timeout'), 0);
    if (!first) {
      if (prev.status === 'waiting' && playing) fx.play('start');
      if (flashSet?.size && me.lines > prev.lines) setTimeout(() => fx.play('line'), delay + 120);
      if (myTurn && !prev.myTurn && !finished) setTimeout(() => fx.play('myTurn'), delay + (newCall ? 380 : 0));
      if (finished && prev.status !== 'finished') {
        const iWon = (state.winnerIds || [state.winnerId]).includes(state.self.id);
        setTimeout(() => {
          if (state.endedByHost) fx.play('lose');
          else if (iWon) { fx.play('win'); fx.confetti(140); }
          else { fx.play('lose'); fx.confetti(50); }
        }, delay + 500);
      }
    }
    if (finished && (first || prev.status !== 'finished')) {
      clearTimeout(resultTimer);
      resultTimer = setTimeout(showResult, first ? 300 : delay + (state.endedByHost ? 600 : 1600));
    } else if (!finished && (resultOpen() || resultTimer)) hideResult();
    else if (finished && resultOpen()) fillResult();
    prev = { called: state.calledCount || 0, status: state.status, lines: me.lines, myTurn, completed: nowCompleted, myWin, rivals };
    syncTimer(myTurn);
    $('hostActions').classList.toggle('hidden', !isHost);
    $('startGame').classList.toggle('hidden', !waiting);
    $('startGame').disabled = state.players.filter(p => p.connected).length < 2;
    $('skipTurn').classList.toggle('hidden', !playing);
    $('openScreen').classList.toggle('hidden', !isHost);
    if (document.activeElement !== $('turnSeconds')) $('turnSeconds').value = String(state.turnSeconds ?? 20);
    $('endGame').classList.toggle('hidden', !playing);
    $('resetGame').classList.toggle('hidden', waiting);
    $('resetGame').textContent = playing ? '🔄 게임 초기화' : '🔄 초기화하고 새 라운드 준비';
    if ((state.calledCount || 0) > lastCalled && last && last.auto) {
      toast(`⏰ 시간 초과! ${last.name}님 대신 “${last.phrase}” 자동 선택${myTurn ? ' → 이제 내 차례예요!' : ''}`);
    } else if ((state.calledCount || 0) > lastCalled && last) {
      toast(myTurn ? `📣 ${last.name}님: “${last.phrase}” → 이제 내 차례예요!` : `📣 ${last.name}님: “${last.phrase}”`);
    } else if (myTurn && state.calledCount === 0 && lastCalled === 0 && !render.announcedStart) {
      toast('🎯 첫 번째 차례예요! 상황 하나를 골라주세요.');
    }
    render.announcedStart = playing;
    lastCalled = state.calledCount || 0;
    renderPlayers(state.players);
    if (selectedOpponent) showOpponent(selectedOpponent);
    if (finished && state.winnerId && lastWinner !== state.winnerId) toast(`🏆 ${state.winnerName}님이 승리했습니다!`);
    lastWinner = finished ? state.winnerId : null;
  };
  const showOpponent = id => {
    const player = state?.players.find(p => p.id === id);
    if (!player) return closeModal();
    $('opponentTitle').textContent = `${player.name}님의 빙고판`;
    $('opponentInfo').textContent = `${player.lines}빙고 · ${player.checked}칸 체크 · ${player.connected ? '온라인' : '오프라인'}`;
    fillBoard($('opponentBoard'), player.board, player.marks, false);
  };
  const openModal = id => {
    selectedOpponent = id;
    showOpponent(id);
    $('opponentModal').classList.remove('hidden');
  };
  function closeModal() {
    selectedOpponent = null;
    $('opponentModal').classList.add('hidden');
  }
  $('closeModal').addEventListener('click', closeModal);
  $('modalBackdrop').addEventListener('click', closeModal);
  document.addEventListener('keydown', event => { if (event.key === 'Escape') { closeModal(); hideResult(); } });
  socket.on('room:state', next => {
    // The first room-state event can race with the successful join ack.
    if (!currentCode || next.code !== currentCode) return;
    state = next;
    render();
  });
  socket.on('room:replaced', () => toast('다른 탭에서 이 참가자로 입장했어요.'));
  socket.on('disconnect', () => { if (currentCode) toast('연결이 끊어졌어요. 재연결 중입니다…'); });
  socket.on('connect', async () => {
    if (!currentCode) return;
    const saved = getSavedSession(currentCode);
    if (!saved) return;
    try {
      const result = await reply('room:join', { code: currentCode, token: saved.token, name: saved.name });
      setSavedSession(result.code, saved.name, result.token);
    } catch (error) { toast(`재입장 실패: ${error.message}`); }
  });
  // Restore an existing participant automatically on refresh. A new invited guest
  // must enter their name and opt into joining a game room themselves.
  if (roomFromLink) {
    const saved = getSavedSession(roomFromLink);
    if (saved) {
      currentCode = roomFromLink;
      nameInput.value = saved.name;
      $('welcome').classList.add('hidden');
      $('game').classList.remove('hidden');
      if (socket.connected) socket.emit('room:join', { code: currentCode, token: saved.token, name: saved.name }, result => {
        if (!result?.ok) { currentCode = null; $('game').classList.add('hidden'); $('welcome').classList.remove('hidden'); toast(result?.error || '재입장할 수 없어요.'); }
      });
    }
  }
})();
