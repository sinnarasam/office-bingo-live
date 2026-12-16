// Socket-style event wrapper backed by browser-native WebSocket.
// Messages use {event, data, requestId} and server acks are correlated by id.
(() => {
  window.createRealtime = () => {
    const listeners = new Map();
    const pending = new Map();
    let conn = null;
    let requestId = 0;
    let delay = 500;
    let stopped = false;
    const api = {
      connected: false,
      on(event, callback) {
        if (!listeners.has(event)) listeners.set(event, []);
        listeners.get(event).push(callback);
      },
      emit(event, data, callback) {
        if (!api.connected || !conn || conn.readyState !== WebSocket.OPEN) {
          callback?.({ ok: false, error: '연결 중이에요. 잠시 후 다시 시도해주세요.' });
          return;
        }
        const id = ++requestId;
        if (callback) {
          const timer = setTimeout(() => {
            pending.delete(id);
            callback({ ok: false, error: '서버 응답이 지연되고 있어요. 다시 시도해주세요.' });
          }, 6000);
          pending.set(id, { callback, timer });
        }
        conn.send(JSON.stringify({ event, data, requestId: id }));
      }
    };
    const fire = (event, data) => (listeners.get(event) || []).forEach(fn => fn(data));
    const connect = () => {
      if (stopped) return;
      conn = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`);
      conn.addEventListener('open', () => { delay = 500; api.connected = true; fire('connect'); });
      conn.addEventListener('message', msg => {
        let message;
        try { message = JSON.parse(msg.data); } catch { return; }
        if (message.event === 'ack') {
          const item = pending.get(message.requestId);
          if (item) { pending.delete(message.requestId); clearTimeout(item.timer); item.callback(message.data); }
        } else fire(message.event, message.data);
      });
      conn.addEventListener('close', () => {
        const wasConnected = api.connected;
        api.connected = false;
        for (const item of pending.values()) {
          clearTimeout(item.timer);
          item.callback({ ok: false, error: '연결이 끊어졌어요. 재시도해주세요.' });
        }
        pending.clear();
        if (wasConnected) fire('disconnect');
        if (!stopped) {
          setTimeout(connect, delay);
          delay = Math.min(delay * 2, 8000);
        }
      });
    };
    connect();
    return api;
  };
})();
