// 効果音はすべて Web Audio で合成する（音声ファイル不要）
let ctx, master, hum, humGain;

export function initAudio(volume) {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.connect(ctx.destination);
    hum = ctx.createOscillator();
    hum.type = 'sine';
    hum.frequency.value = 330;
    humGain = ctx.createGain();
    humGain.gain.value = 0;
    hum.connect(humGain).connect(master);
    hum.start();
  }
  if (ctx.state === 'suspended') ctx.resume();
  setVolume(volume);
}

export function setVolume(v) {
  if (master) master.gain.value = v * v;
}

function tone(freq, dur, { type = 'sine', gain = 0.3, to = freq, delay = 0 } = {}) {
  if (!ctx) return;
  const t = ctx.currentTime + delay;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  o.frequency.exponentialRampToValueAtTime(to, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + dur + 0.02);
}

function noise(dur, freq, gain) {
  if (!ctx) return;
  const n = Math.floor(ctx.sampleRate * dur);
  const buf = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n) ** 3;
  const s = ctx.createBufferSource();
  const f = ctx.createBiquadFilter();
  const g = ctx.createGain();
  s.buffer = buf;
  f.type = 'bandpass';
  f.frequency.value = freq;
  g.gain.value = gain;
  s.connect(f).connect(g).connect(master);
  s.start();
}

// コンボが続くほど、五音音階で音が上がっていく
const SCALE = [0, 2, 4, 7, 9];
export const sfx = {
  hit(combo) {
    const i = Math.min(combo, 14);
    const semi = SCALE[i % 5] + 12 * Math.floor(i / 5);
    const f = 392 * 2 ** (semi / 12);
    tone(f, 0.32, { gain: 0.22 });
    tone(f * 2.76, 0.14, { gain: 0.07 });
    noise(0.12, 4200, 0.35);
  },
  miss() { tone(150, 0.12, { type: 'triangle', gain: 0.25, to: 70 }); },
  expire() { tone(260, 0.2, { gain: 0.12, to: 180 }); },
  count() { tone(523, 0.12, { gain: 0.2 }); },
  go() { tone(1046, 0.35, { gain: 0.22 }); },
  end() { [523, 659, 784].forEach((f, i) => tone(f, 0.6, { gain: 0.16, delay: i * 0.09 })); },
  track(on) { if (humGain) humGain.gain.setTargetAtTime(on ? 0.07 : 0, ctx.currentTime, 0.03); },
};
