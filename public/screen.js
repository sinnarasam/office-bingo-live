// Projector screen for Office Bingo Club: a read-only spectator of one room.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const socket = createRealtime();
  const fx = window.BingoFX || { play() {}, confetti() {}, setScene() {}, toggleSfx() {}, toggleBgm() {}, sfxOn: false, bgmOn: false };
  let code = (new URLSearchParams(location.search).get('room') || '').trim().toUpperCase();
  let state = null;
  let prev = null;
  let toastTimer = null;

  const toast = msg => {
    $('toast').textContent = msg;
    $('toast').classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $('toast').classList.add('hidden'), 4000);
  };
  $('joinHost').textContent = location.host;

  // ---- sound controls (browsers allow audio only after a click) ----
  const syncSound = () => {
    $('sfxBtn').classList.toggle('off', !fx.sfxOn);
    $('bgmBtn').classList.toggle('off', !fx.bgmOn);
  };
  $('sfxBtn').addEventListener('click', e => { e.stopPropagation(); fx.toggleSfx(); syncSound(); });
  $('bgmBtn').addEventListener('click', e => { e.stopPropagation(); fx.toggleBgm(); syncSound(); });
  $('fullBtn').addEventListener('click', e => {
    e.stopPropagation();
    if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.();
  });
  document.addEventListener('click', () => { $('soundHint').classList.add('hidden'); fx.play('pop'); }, { once: true });
  syncSound();

  // ---- bingo math (same rules as the server) ----
  const lines = [];
  for (let r = 0; r < 5; r++) lines.push(Array.from({ length: 5 }, (_, c) => r * 5 + c));
  for (let c = 0; c < 5; c++) lines.push(Array.from({ length: 5 }, (_, r) => r * 5 + c));
  lines.push([0, 6, 12, 18, 24], [4, 8, 12, 16, 20]);
  const countLines = marks => lines.filter(l => l.every(i => marks[i])).length;
  const isNearWin = (marks, goal) => lines.some(l => {
    const open = l.filter(i => !marks[i]);
    if (open.length !== 1) return false;
    const m = marks.slice(); m[open[0]] = true;
    return countLines(m) >= goal;
  });
  const colorOf = id => {
    const order = state?.turnOrder?.length ? state.turnOrder : (state?.players || []).map(p => p.id);
    const i = order.indexOf(id);
    return (i < 0 ? 0 : i) % 8;
  };

  // ---- connect as a watcher ----
  const watch = () => {
    if (!code || !socket.connected) return;
    socket.emit('room:watch', { code }, res => {
      if (!res?.ok) {
        $('stage').classList.add('hidden');
        $('pickCode').classList.remove('hidden');
        $('codeInput').value = code;
        toast(res?.error || '게임방에 연결할 수 없어요.');
        return;
      }
      history.replaceState(null, '', `/screen?room=${encodeURIComponent(code)}`);
      $('pickCode').classList.add('hidden');
      $('stage').classList.remove('hidden');
      $('joinCode').textContent = code;
    });
  };
  socket.on('connect', watch);
  socket.on('disconnect', () => toast('연결이 끊어졌어요. 다시 연결하는 중…'));
  if (!code) $('pickCode').classList.remove('hidden');
  const go = () => {
    const v = $('codeInput').value.trim().toUpperCase();
    if (v.length !== 6) return toast('코드 6자리를 입력해주세요.');
    code = v;
    // A socket can watch only one room; reload so the new code gets a fresh connection.
    if (state) location.href = `/screen?room=${encodeURIComponent(code)}`; else watch();
  };
  $('codeGo').addEventListener('click', go);
  $('codeInput').addEventListener('keydown', e => { if (e.key === 'Enter') go(); });

  // ---- turn ring countdown ----
  const RING = 2 * Math.PI * 52;
  $('ringFg').style.strokeDasharray = String(RING);
  let deadline = null, total = 0, raf = null, lastSec = null;
  const ringLoop = () => {
    raf = null;
    if (deadline === null) return;
    const left = Math.max(0, deadline - performance.now()) / 1000;
    const sec = Math.ceil(left);
    $('ringFg').style.strokeDashoffset = String(RING * (1 - (total ? Math.min(1, left / total) : 0)));
    $('ringText').textContent = String(sec);
    document.querySelector('.turn-ring').classList.toggle('urgent', left <= 5);
    if (left <= 5 && sec > 0 && sec !== lastSec) { fx.play(sec <= 3 ? 'tickHigh' : 'tick'); lastSec = sec; }
    if (left > 0) raf = requestAnimationFrame(ringLoop);
  };
  const syncRing = () => {
    const on = state.status === 'playing' && state.turnRemaining !== null && state.turnRemaining !== undefined;
    document.querySelector('.turn-ring').classList.toggle('off', !on);
    if (!on) { deadline = null; $('ringText').textContent = state.status === 'playing' ? '∞' : '--'; $('ringFg').style.strokeDashoffset = '0'; return; }
    total = state.turnSeconds || 20;
    deadline = performance.now() + state.turnRemaining * 1000;
    lastSec = null;
    if (!raf) raf = requestAnimationFrame(ringLoop);
  };

  // ---- rendering ----
  const nextPlayerName = () => {
    const order = (state.turnOrder || []).map(id => state.players.find(p => p.id === id)).filter(Boolean);
    const i = order.findIndex(p => p.id === state.turnId);
    if (i < 0) return '';
    for (let s = 1; s < order.length; s++) {
      const p = order[(i + s) % order.length];
      if (p.connected) return p.id === state.turnId ? '' : p.name;
    }
    return '';
  };
  const renderRanking = () => {
    const medals = ['🥇', '🥈', '🥉'];
    const goal = state.goal || 3;
    const frag = document.createDocumentFragment();
    state.players.forEach((p, i) => {
      const li = document.createElement('li');
      const near = state.status === 'playing' && isNearWin(p.marks, goal);
      li.className = `rank-row${p.id === state.turnId ? ' turn' : ''}${near ? ' near' : ''}${(state.winnerIds || []).includes(p.id) ? ' winner' : ''}${p.connected ? '' : ' offline'}`;
      const rank = document.createElement('span'); rank.className = 'r-rank'; rank.textContent = medals[i] || String(i + 1);
      const dot = document.createElement('span'); dot.className = `r-dot c-${colorOf(p.id)}`; dot.textContent = [...p.name][0];
      const name = document.createElement('span'); name.className = 'r-name';
      name.textContent = `${p.name}${p.isHost ? ' 👑' : ''}`;
      const badge = document.createElement('span'); badge.className = 'r-badge';
      badge.textContent = (state.winnerIds || []).includes(p.id) ? '우승' : near ? '🔥 리치' : p.id === state.turnId ? '🎯 차례' : '';
      const pips = document.createElement('span'); pips.className = 'r-pips';
      for (let k = 0; k < goal; k++) { const b = document.createElement('i'); if (k < p.lines) b.className = 'on'; pips.append(b); }
      const checked = document.createElement('small'); checked.className = 'r-checked'; checked.textContent = `${p.checked}칸`;
      li.append(rank, dot, name, badge, pips, checked);
      frag.append(li);
    });
    $('ranking').replaceChildren(frag);
    $('playerCount').textContent = `${state.players.length}명`;
  };
  const renderHistory = () => {
    const picks = state.picks || {};
    const frag = document.createDocumentFragment();
    const entries = Object.entries(picks);
    entries.slice().reverse().forEach(([phrase, who], i) => {
      const chip = document.createElement('span');
      chip.className = `hist-chip c-${colorOf(who.id)}${i === 0 ? ' latest' : ''}`;
      const n = document.createElement('b'); n.textContent = String(entries.length - i);
      chip.append(n, document.createTextNode(` ${phrase} · ${who.name}`));
      frag.append(chip);
    });
    $('history').replaceChildren(frag);
  };
  const renderWaiting = () => {
    const frag = document.createDocumentFragment();
    state.players.forEach((p, i) => {
      const s = document.createElement('span');
      s.className = `w-name c-${i % 8}${p.connected ? '' : ' offline'}`;
      s.style.animationDelay = `${Math.min(i, 10) * 0.05}s`;
      s.textContent = `${p.name}${p.isHost ? ' 👑' : ''}`;
      frag.append(s);
    });
    $('waitingNames').replaceChildren(frag);
  };
  const showWin = () => {
    const winners = state.winnerIds?.length ? state.winnerIds : (state.winnerId ? [state.winnerId] : []);
    const names = winners.map(id => state.players.find(p => p.id === id)?.name).filter(Boolean);
    if (state.endedByHost) {
      $('winIcon').textContent = '🛑';
      $('winTitle').textContent = '게임 종료';
      $('winSub').textContent = '방장이 게임을 끝냈어요. 최종 순위입니다.';
    } else {
      $('winIcon').textContent = '🏆';
      $('winTitle').textContent = names.length > 1 ? `${names.join(', ')} 공동 우승!` : `${names[0] || ''}님 우승!`;
      $('winSub').textContent = `${state.calledCount}번째 상황에서 3빙고 완성! 모두 박수 👏`;
    }
    const medals = ['🥇', '🥈', '🥉'];
    const frag = document.createDocumentFragment();
    state.players.slice(0, 5).forEach((p, i) => {
      const li = document.createElement('li');
      li.style.animationDelay = `${0.3 + i * 0.1}s`;
      li.textContent = `${medals[i] || `${i + 1}위`}  ${p.name}  ·  ${p.lines}빙고 ${p.checked}칸`;
      frag.append(li);
    });
    $('winRanking').replaceChildren(frag);
    $('winOverlay').classList.remove('hidden');
  };

  const render = () => {
    const playing = state.status === 'playing';
    const waiting = state.status === 'waiting';
    const finished = state.status === 'finished';
    $('joinCode').textContent = state.code;
    $('statusLine').textContent = waiting ? '● 참가 대기 중' : playing ? '● 게임 진행 중' : '★ 게임 종료';
    $('statusLine').className = `status-line${playing ? ' live' : ''}`;
    $('waitingPanel').classList.toggle('hidden', !waiting);
    $('callPanel').classList.toggle('hidden', waiting);
    fx.setScene(true);
    if (waiting) renderWaiting();

    // the latest call
    const last = state.lastCall;
    $('callCount').textContent = `${state.calledCount || 0} / 25`;
    const newCall = prev && (state.calledCount || 0) > prev.called && last;
    if (last) {
      $('callText').textContent = last.phrase;
      $('callStamp').textContent = last.name;
      $('callStamp').className = `call-stamp c-${colorOf(last.id)}`;
      $('callAuto').classList.toggle('hidden', !last.auto);
    } else {
      $('callText').textContent = playing ? '첫 번째 상황을 기다리는 중…' : '';
      $('callStamp').className = 'call-stamp hidden';
      $('callAuto').classList.add('hidden');
    }
    if (newCall) {
      const card = $('callCard');
      card.classList.remove('flip'); void card.offsetWidth; card.classList.add('flip');
      fx.play(last.auto ? 'timeout' : 'stamp');
    }
    $('turnName').textContent = playing ? (state.turnName || '-') : finished ? '게임 종료' : '-';
    const nx = playing ? nextPlayerName() : '';
    $('nextName').textContent = nx ? `다음: ${nx}` : '';
    syncRing();

    // tension line
    const goal = state.goal || 3;
    const near = playing ? state.players.filter(p => isNearWin(p.marks, goal)).map(p => p.name) : [];
    $('alertLine').classList.toggle('hidden', !near.length);
    $('alertLine').textContent = near.length ? `🔥 리치! ${near.join(', ')}님 한 칸만 더 나오면 우승!` : '';
    if (prev && playing && near.some(n => !prev.near.includes(n))) setTimeout(() => fx.play('reach'), 500);

    renderRanking();
    renderHistory();

    if (prev && waiting && prev.status !== 'waiting') { $('winOverlay').classList.add('hidden'); }
    if (prev && prev.status === 'waiting' && playing) { fx.play('start'); $('winOverlay').classList.add('hidden'); }
    if (finished && (!prev || prev.status !== 'finished')) {
      setTimeout(() => {
        showWin();
        if (!state.endedByHost) { fx.play('win'); fx.confetti(200); } else fx.play('lose');
      }, prev ? 900 : 0);
    }
    if (!finished) $('winOverlay').classList.add('hidden');
    prev = { called: state.calledCount || 0, status: state.status, near };
  };

  socket.on('room:state', next => {
    if (next.code !== code) return;
    state = next;
    render();
  });

  // ---- reactions: bigger on the projector ----
  socket.on('room:reaction', r => {
    fx.play('pop');
    const layer = $('reactionLayer');
    if (layer.childElementCount > 40) layer.firstElementChild.remove();
    const el = document.createElement('div');
    el.className = 'reaction-float';
    el.style.left = `${5 + Math.random() * 85}%`;
    el.style.setProperty('--drift', `${(Math.random() * 120 - 60).toFixed(0)}px`);
    const e = document.createElement('span'); e.className = 'reaction-emoji'; e.textContent = r.emoji;
    const n = document.createElement('span'); n.className = 'reaction-name'; n.textContent = r.name;
    el.append(e, n);
    layer.append(el);
    setTimeout(() => el.remove(), 3200);
  });
})();
