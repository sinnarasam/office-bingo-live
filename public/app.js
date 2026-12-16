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
    closeModal();
  });
  const lines = [];
  for (let r = 0; r < 5; r++) lines.push(Array.from({ length: 5 }, (_, c) => r * 5 + c));
  for (let c = 0; c < 5; c++) lines.push(Array.from({ length: 5 }, (_, r) => r * 5 + c));
  lines.push([0,6,12,18,24], [4,8,12,16,20]);
  const completedIndices = marks => new Set(lines.filter(line => line.every(index => marks[index])).flat());
  const makeTile = (text, marked, completed, enabled, onClick) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `bingo-tile${marked ? ' checked' : ''}${completed && marked ? ' completed' : ''}`;
    button.textContent = text;
    button.disabled = !enabled;
    button.setAttribute('aria-pressed', String(marked));
    if (enabled) button.addEventListener('click', onClick);
    return button;
  };
  const fillBoard = (element, board, marks, enabled) => {
    const completed = completedIndices(marks);
    const fragment = document.createDocumentFragment();
    board.forEach((text, index) => {
      // Only unchecked tiles can be picked, and only on my turn.
      fragment.append(makeTile(text, marks[index], completed.has(index), enabled && !marks[index], () => sendAction('board:toggle', { index })));
    });
    element.replaceChildren(fragment);
  };
  const renderPlayers = players => {
    $('playerCount').textContent = `${players.length}명`;
    const leaders = document.createDocumentFragment();
    const members = document.createDocumentFragment();
    const medals = ['🥇','🥈','🥉'];
    const order = state.turnOrder?.length ? state.turnOrder : [];
    players.forEach((player, index) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `leader-row${player.id === state.self.id ? ' self' : ''}${player.id === state.turnId ? ' turn' : ''}`;
      row.title = `${player.name}님의 빙고판 보기`;
      const rank = document.createElement('span');
      rank.className = 'rank'; rank.textContent = medals[index] || String(index + 1);
      const avatar = document.createElement('span');
      avatar.className = `avatar color-${index % 4}`;
      avatar.textContent = [...player.name][0];
      const label = document.createElement('span');
      label.className = 'leader-name';
      const labelName = document.createElement('strong'); labelName.textContent = `${player.name}${player.id === state.self.id ? ' (나)' : ''}`;
      const desc = document.createElement('small'); desc.textContent = `${player.id === state.turnId ? '🎯 지금 차례 · ' : ''}${player.isHost ? '👑 방장 · ' : ''}${player.connected ? '온라인' : '오프라인'}`;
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
    fillBoard($('board'), state.self.board, state.self.marks, myTurn);
    $('board').classList.toggle('waiting-turn', playing && !myTurn);
    $('hostActions').classList.toggle('hidden', !isHost);
    $('startGame').classList.toggle('hidden', !waiting);
    $('startGame').disabled = state.players.filter(p => p.connected).length < 2;
    $('skipTurn').classList.toggle('hidden', !playing);
    $('endGame').classList.toggle('hidden', !playing);
    $('resetGame').classList.toggle('hidden', waiting);
    $('resetGame').textContent = playing ? '🔄 게임 초기화' : '🔄 초기화하고 새 라운드 준비';
    if ((state.calledCount || 0) > lastCalled && last) {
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
  document.addEventListener('keydown', event => { if (event.key === 'Escape') closeModal(); });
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
