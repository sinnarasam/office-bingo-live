// Game feel for Office Bingo Club: sound effects, background music, confetti.
// Every sound is synthesized with the Web Audio API, so there are no audio files.
// Browsers only allow audio after a user gesture, so audio starts on the first click/tap.
(() => {
  'use strict';
  const AC = window.AudioContext || window.webkitAudioContext;
  const pref = (key, fallback) => {
    const v = localStorage.getItem(`office-bingo:${key}`);
    return v === null ? fallback : v === '1';
  };
  const savePref = (key, on) => localStorage.setItem(`office-bingo:${key}`, on ? '1' : '0');

  let ctx = null, master = null, sfxBus = null, bgmBus = null;
  let sfxOn = pref('sfx', true);
  let bgmOn = pref('bgm', true);
  let bgmTimer = null, nextNoteTime = 0, step = 0;
  let wantBgm = false; // true while the game screen is showing

  const ensure = () => {
    if (!AC) return null;
    if (!ctx) {
      ctx = new AC();
      master = ctx.createGain(); master.gain.value = 0.9; master.connect(ctx.destination);
      sfxBus = ctx.createGain(); sfxBus.gain.value = 0.55; sfxBus.connect(master);
      bgmBus = ctx.createGain(); bgmBus.gain.value = 0.0; bgmBus.connect(master);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  };

  // One note: oscillator + envelope.
  const tone = (freq, start, dur, { type = 'sine', gain = 0.3, bus, slideTo, attack = 0.005 } = {}) => {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, start);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, start + dur);
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(gain, start + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    o.connect(g); g.connect(bus || sfxBus);
    o.start(start); o.stop(start + dur + 0.02);
  };
  let noiseBuf = null;
  const noise = (start, dur, { gain = 0.2, bus, filter = 6000, type = 'highpass' } = {}) => {
    if (!noiseBuf) {
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    const src = ctx.createBufferSource(); src.buffer = noiseBuf;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = filter;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, start);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    src.connect(f); f.connect(g); g.connect(bus || sfxBus);
    src.start(start); src.stop(start + dur + 0.02);
  };
  const N = semis => 440 * Math.pow(2, (semis - 9) / 12); // semitones from C4 (0 = C4)

  const sounds = {
    click() { const t = ctx.currentTime; tone(N(12), t, 0.08, { type: 'triangle', gain: 0.25, slideTo: N(19) }); },
    hop() { const t = ctx.currentTime; tone(N(7), t, 0.12, { type: 'sine', gain: 0.18, slideTo: N(19) }); },
    stamp() {
      const t = ctx.currentTime;
      tone(180, t, 0.18, { type: 'sine', gain: 0.5, slideTo: 60 });
      noise(t, 0.06, { gain: 0.18, filter: 1200, type: 'lowpass' });
      tone(N(24), t + 0.04, 0.35, { type: 'triangle', gain: 0.16 });
      tone(N(31), t + 0.04, 0.35, { type: 'sine', gain: 0.1 });
    },
    myTurn() {
      const t = ctx.currentTime;
      tone(N(16), t, 0.22, { type: 'triangle', gain: 0.25 });
      tone(N(21), t + 0.12, 0.35, { type: 'triangle', gain: 0.25 });
    },
    line() {
      const t = ctx.currentTime;
      [0, 4, 7, 12, 16].forEach((s, i) => tone(N(12 + s), t + i * 0.07, 0.3, { type: 'square', gain: 0.09 }));
      tone(N(36), t + 0.35, 0.5, { type: 'sine', gain: 0.12 });
    },
    win() {
      const t = ctx.currentTime;
      const mel = [[7, 0.12], [7, 0.12], [7, 0.12], [12, 0.5], [9, 0.15], [11, 0.15], [12, 0.7]];
      let at = t;
      mel.forEach(([s, d]) => { tone(N(12 + s), at, d * 0.95, { type: 'square', gain: 0.12 }); tone(N(s), at, d * 0.95, { type: 'triangle', gain: 0.12 }); at += d; });
      for (let i = 0; i < 6; i++) noise(t + 0.9 + i * 0.09, 0.08, { gain: 0.06 });
    },
    lose() {
      const t = ctx.currentTime;
      [7, 4, 0, -5].forEach((s, i) => tone(N(12 + s), t + i * 0.16, 0.22, { type: 'triangle', gain: 0.18 }));
    },
    start() {
      const t = ctx.currentTime;
      [0, 4, 7, 12].forEach((s, i) => tone(N(s + 12), t + i * 0.09, 0.2, { type: 'square', gain: 0.08 }));
      noise(t + 0.36, 0.25, { gain: 0.08 });
    },
    // "Reach" (one tile from winning): rising tremolo sting.
    reach() {
      const t = ctx.currentTime;
      for (let i = 0; i < 6; i++) tone(N(19 + (i % 2) * 3 + Math.floor(i / 2) * 2), t + i * 0.06, 0.09, { type: 'square', gain: 0.07 });
      tone(N(31), t + 0.38, 0.45, { type: 'triangle', gain: 0.14 });
    },
    // Someone else is one tile from winning: low warning pulse.
    danger() {
      const t = ctx.currentTime;
      [0, 0.22].forEach(d => tone(N(-5), t + d, 0.16, { type: 'sawtooth', gain: 0.07, slideTo: N(-7) }));
    },
    tick() { const t = ctx.currentTime; tone(N(26), t, 0.04, { type: 'square', gain: 0.06 }); },
    tickHigh() { const t = ctx.currentTime; tone(N(31), t, 0.05, { type: 'square', gain: 0.09 }); },
    timeout() {
      const t = ctx.currentTime;
      tone(N(12), t, 0.18, { type: 'sawtooth', gain: 0.08, slideTo: N(5) });
      tone(N(7), t + 0.16, 0.28, { type: 'sawtooth', gain: 0.08, slideTo: N(0) });
    },
    pop() { const t = ctx.currentTime; tone(N(17), t, 0.07, { type: 'sine', gain: 0.18, slideTo: N(29) }); },
  };

  // Background music: a light office-lounge loop (C - Am - F - G), scheduled ahead of time.
  const CHORDS = [[0, 4, 7], [-3, 0, 4], [-7, -3, 0], [-5, -1, 2]];
  const MELODY = [12, 16, 19, 16, 21, 19, 16, 14, 12, 16, 19, 24, 21, 19, 17, 14];
  const TEMPO = 104;
  const eighth = 60 / TEMPO / 2;
  const scheduleStep = (s, t) => {
    const bar = Math.floor(s / 8) % 4;
    const chord = CHORDS[bar];
    const pos = s % 8;
    if (pos === 0 || pos === 4) tone(N(chord[0] - 12), t, eighth * 3.6, { type: 'triangle', gain: 0.32, bus: bgmBus, attack: 0.01 });
    if (pos === 2 || pos === 6) chord.forEach(n => tone(N(n + 12), t, eighth * 1.4, { type: 'sine', gain: 0.07, bus: bgmBus, attack: 0.01 }));
    const m = MELODY[(s + bar * 3) % MELODY.length];
    if (pos % 2 === 0 || Math.random() < 0.25) tone(N(m), t, eighth * 0.9, { type: 'square', gain: 0.045, bus: bgmBus });
    noise(t, 0.03, { gain: pos % 2 ? 0.035 : 0.06, bus: bgmBus, filter: 8000 });
  };
  const tick = () => {
    while (nextNoteTime < ctx.currentTime + 0.15) {
      scheduleStep(step, nextNoteTime);
      nextNoteTime += eighth;
      step = (step + 1) % 64;
    }
  };
  const startBgm = () => {
    if (!ensure() || bgmTimer) return;
    nextNoteTime = ctx.currentTime + 0.05;
    bgmBus.gain.cancelScheduledValues(ctx.currentTime);
    bgmBus.gain.setTargetAtTime(0.5, ctx.currentTime, 0.4);
    bgmTimer = setInterval(tick, 40);
  };
  const stopBgm = () => {
    if (!bgmTimer) return;
    clearInterval(bgmTimer); bgmTimer = null;
    if (ctx) bgmBus.gain.setTargetAtTime(0, ctx.currentTime, 0.1);
  };
  const syncBgm = () => { if (bgmOn && wantBgm && ctx && ctx.state !== 'closed') startBgm(); else stopBgm(); };

  // Unlock audio on the first gesture anywhere on the page.
  const unlock = () => { if (ensure()) syncBgm(); };
  ['pointerdown', 'keydown'].forEach(ev => window.addEventListener(ev, unlock, { capture: true }));

  // Confetti burst (DOM only, removed afterwards).
  const confetti = (count = 90) => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) count = 20;
    const layer = document.createElement('div');
    layer.className = 'confetti-layer';
    const colors = ['#8978ed', '#38c4a0', '#ffcf4a', '#ff7b9c', '#5ab8ff', '#ff9f43'];
    for (let i = 0; i < count; i++) {
      const p = document.createElement('i');
      p.style.left = `${Math.random() * 100}%`;
      p.style.background = colors[i % colors.length];
      p.style.setProperty('--dx', `${(Math.random() - 0.5) * 240}px`);
      p.style.setProperty('--rot', `${Math.random() * 900 - 450}deg`);
      p.style.animationDelay = `${Math.random() * 0.6}s`;
      p.style.animationDuration = `${2.2 + Math.random() * 1.6}s`;
      if (i % 3 === 0) p.style.borderRadius = '50%';
      layer.append(p);
    }
    document.body.append(layer);
    setTimeout(() => layer.remove(), 4800);
  };

  window.BingoFX = {
    play(name) { if (!sfxOn || !ensure() || !sounds[name]) return; try { sounds[name](); } catch { /* audio is optional */ } },
    confetti,
    setScene(inGame) { wantBgm = inGame; syncBgm(); },
    get sfxOn() { return sfxOn; },
    get bgmOn() { return bgmOn; },
    toggleSfx() { sfxOn = !sfxOn; savePref('sfx', sfxOn); if (sfxOn) this.play('click'); return sfxOn; },
    toggleBgm() { bgmOn = !bgmOn; savePref('bgm', bgmOn); ensure(); syncBgm(); return bgmOn; },
  };
})();
