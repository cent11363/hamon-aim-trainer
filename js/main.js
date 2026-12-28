import { World, THREE, EYE } from './world.js';
import { initAudio, setVolume, sfx } from './audio.js';

const $ = (id) => document.getElementById(id);
const rad = THREE.MathUtils.degToRad;
const clamp = THREE.MathUtils.clamp;
const rand = (a, b) => a + Math.random() * (b - a);
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ───────── モードと難易度 ─────────
const DIST = 15;
const HOME_PITCH = rad(6);
const MODES = {
  flick: { name: 'フリック', desc: '3つの的を、好きな順にすばやく撃つ。', count: 3, size: 1 },
  precision: { name: '精密', desc: '縮んで消える小さな的を、1発で仕留める。', count: 1, size: 0.62 },
  tracking: { name: 'トラッキング', desc: '動き続ける的に、照準を重ね続ける。', count: 1, size: 0.95 },
};
const LEVELS = {
  easy: { size: 0.85, life: 2.2, speed: 13 },
  normal: { size: 0.6, life: 1.6, speed: 21 },
  hard: { size: 0.4, life: 1.15, speed: 31 },
};

// ───────── 保存 ─────────
const store = {
  get(key, fallback) {
    try { return JSON.parse(localStorage.getItem(`hamon.${key}`)) ?? fallback; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(`hamon.${key}`, JSON.stringify(value)); } catch { /* 保存できない環境でも遊べるようにする */ }
  },
};
const settings = {
  sens: 1.5, control: matchMedia('(pointer: coarse)').matches ? 'cursor' : 'look',
  level: 'normal', duration: '60', quality: 'high', volume: 0.6, ...store.get('settings', {}),
};
const bestKey = (mode) => `${mode}.${settings.level}.${settings.duration}`;

let world;
try {
  world = new World($('view'));
} catch (e) {
  $('modes').textContent = 'WebGLを使えないため起動できません。ブラウザのハードウェアアクセラレーションを有効にしてください。';
  throw e;
}
if (settings.quality !== 'high') world.setQuality(settings.quality);

// ───────── 状態 ─────────
let state = 'menu';
let mode = 'flick';
let control = settings.control; // このプレイで実際に使う操作方法
let run = null;
let targets = [];
let last = performance.now();
let countdown = 0;
let starting = false;
const aim = { az: 0, pitch: HOME_PITCH };
const cursor = { x: innerWidth / 2, y: innerHeight / 2 };

function setState(s) {
  state = s;
  document.body.dataset.state = s;
  if (s !== 'playing') sfx.track(false);
  if (s !== 'countdown') $('count').textContent = '';
}

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), 4000);
}

// ───────── 角度の計算 ─────────
const dirOf = (az, pitch) => new THREE.Vector3(
  Math.sin(az) * Math.cos(pitch), Math.sin(pitch), -Math.cos(az) * Math.cos(pitch));
const posOf = (az, pitch) => dirOf(az, pitch).multiplyScalar(DIST).add(EYE);

function aimDir() {
  if (control === 'look') return dirOf(aim.az, aim.pitch);
  world.camera.updateMatrixWorld();
  return new THREE.Vector3((cursor.x / innerWidth) * 2 - 1, 1 - (cursor.y / innerHeight) * 2, 0.5)
    .unproject(world.camera).sub(world.camera.position).normalize();
}

// 的の中心から見た照準のずれ。長さ1がちょうど的のふち
function offsetFrom(target, dir) {
  const c = dirOf(target.az, target.pitch);
  const r = Math.asin(target.radius / DIST);
  const angle = c.angleTo(dir) / r;
  const dAz = Math.atan2(dir.x, -dir.z) - target.az;
  const x = Math.atan2(Math.sin(dAz), Math.cos(dAz)) * Math.cos(target.pitch);
  const y = Math.asin(clamp(dir.y, -1, 1)) - target.pitch;
  const len = Math.hypot(x, y) || 1;
  return { x: (x / len) * angle, y: (y / len) * angle, d: angle };
}

// ───────── 的 ─────────
function bounds() {
  return { x: Math.min(rad(27), world.halfFovX * 0.82), lo: rad(-2), hi: rad(17) };
}

function spawn(avoid) {
  const b = bounds();
  const full = LEVELS[settings.level].size * MODES[mode].size;
  let az = 0, pitch = HOME_PITCH;
  if (mode !== 'tracking') {
    const others = [...targets, avoid].filter(Boolean);
    for (let i = 0; i < 60; i++) {
      az = rand(-b.x, b.x);
      pitch = rand(b.lo, b.hi);
      if (others.every((t) => Math.hypot(t.az - az, t.pitch - pitch) > rad(8))) break;
    }
  }
  const t = { az, pitch, full, radius: full, born: run.t, mesh: world.addTarget(posOf(az, pitch), full), vx: 0, vy: 0, turn: 0, gx: 0, gy: 0 };
  targets.push(t);
  return t;
}

function removeTarget(t) {
  world.removeTarget(t.mesh);
  targets = targets.filter((x) => x !== t);
}

function clearTargets() {
  [...targets].forEach(removeTarget);
}

function updateTarget(t, dt) {
  const age = run.t - t.born;
  if (mode === 'precision') {
    const life = LEVELS[settings.level].life;
    t.radius = t.full * (1 - 0.55 * clamp(age / life, 0, 1));
    if (age >= life) {
      run.expired++;
      run.combo = 0;
      sfx.expire();
      removeTarget(t);
      spawn(t);
      return;
    }
  } else if (mode === 'tracking') {
    const b = bounds();
    const speed = rad(LEVELS[settings.level].speed);
    if ((t.turn -= dt) <= 0) {
      const a = rand(0, Math.PI * 2);
      const s = speed * rand(0.65, 1.25);
      t.gx = Math.cos(a) * s;
      t.gy = Math.sin(a) * s * 0.5;
      t.turn = rand(0.5, 1.5);
    }
    if (Math.abs(t.az) > b.x * 0.85) t.gx = -Math.sign(t.az) * Math.max(Math.abs(t.gx), speed * 0.6);
    if (t.pitch > b.hi - rad(2)) t.gy = -Math.abs(t.gy);
    if (t.pitch < b.lo + rad(2)) t.gy = Math.abs(t.gy);
    const k = 1 - Math.exp(-dt * 5);
    t.vx += (t.gx - t.vx) * k;
    t.vy += (t.gy - t.vy) * k;
    t.az = clamp(t.az + t.vx * dt, -b.x, b.x);
    t.pitch = clamp(t.pitch + t.vy * dt, b.lo, b.hi);
    t.mesh.position.copy(posOf(t.az, t.pitch));
  }
  const grow = calm ? 1 : 1 - (1 - clamp(age / 0.13, 0, 1)) ** 3;
  t.mesh.scale.setScalar(t.radius * Math.max(grow, 0.01));
}

// ───────── 進行 ─────────
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ポインターロックを1回試す。成功したら true
function tryLock(options) {
  return new Promise((resolve) => {
    const el = $('view');
    if (!el.requestPointerLock) return resolve(false);
    const done = (ok) => {
      clearTimeout(timer);
      document.removeEventListener('pointerlockchange', change);
      document.removeEventListener('pointerlockerror', fail);
      resolve(ok);
    };
    const change = () => done(document.pointerLockElement === el);
    const fail = () => done(false);
    const timer = setTimeout(fail, 1500);
    document.addEventListener('pointerlockchange', change);
    document.addEventListener('pointerlockerror', fail);
    try { el.requestPointerLock(options)?.catch?.(fail); } catch { fail(); }
  });
}

async function takeControl() {
  control = settings.control;
  if (control !== 'look' || document.pointerLockElement) return;
  // OSのマウス加速を切った入力を優先。Esc直後はブラウザが拒否するので少し待って再試行する
  if (await tryLock({ unadjustedMovement: true }) || await tryLock()) return;
  await wait(1400);
  if (await tryLock()) return;
  control = 'cursor';
  toast('マウスを固定できないため、カーソルで狙う操作に切り替えました。');
}

async function begin(nextMode) {
  if (starting) return;
  starting = true;
  mode = nextMode;
  initAudio(settings.volume);
  await takeControl();
  starting = false;
  clearTargets();
  run = {
    t: 0, length: Number(settings.duration), score: 0, shots: 0, hits: 0, expired: 0, combo: 0, maxCombo: 0,
    lastHit: 0, times: [], marks: [], onTime: 0, buckets: [],
  };
  aim.az = 0;
  aim.pitch = HOME_PITCH;
  $('h-acc-label').textContent = mode === 'tracking' ? '捕捉率' : '命中率';
  hudText = {};
  startCountdown();
}

function startCountdown() {
  countdown = 3;
  $('count').textContent = '3';
  sfx.count();
  document.activeElement?.blur();
  setState('countdown');
}

async function resume() {
  if (starting) return;
  starting = true;
  initAudio(settings.volume);
  await takeControl();
  starting = false;
  startCountdown();
}

function pause() {
  if (state !== 'playing' && state !== 'countdown') return;
  setState('paused');
  if (document.pointerLockElement) document.exitPointerLock();
  $('resume').focus({ preventScroll: true });
}

function toMenu() {
  clearTargets();
  run = null;
  renderModes();
  setState('menu');
}

function finish() {
  setState('result');
  if (document.pointerLockElement) document.exitPointerLock();
  sfx.end();
  clearTargets();
  showResult();
}

// ───────── 射撃 ─────────
function shoot() {
  if (state !== 'playing' || mode === 'tracking') return;
  const now = run.t + Math.min((performance.now() - last) / 1000, 0.1);
  const dir = aimDir();
  let target = null, off = null;
  for (const t of targets) {
    const o = offsetFrom(t, dir);
    if (!off || o.d < off.d) { target = t; off = o; }
  }
  run.shots++;
  const hit = off && off.d <= 1;
  if (off && off.d < 5) run.marks.push({ x: off.x, y: off.y, hit });
  $('reticle').classList.add('fire');
  setTimeout(() => $('reticle').classList.remove('fire'), 60);

  if (!hit) {
    run.combo = 0;
    const lost = Math.min(run.score, 50);
    run.score -= lost;
    sfx.miss();
    popup(lost ? `−${lost}` : 'ミス', false);
    return;
  }
  run.hits++;
  const since = mode === 'precision' ? now - target.born : now - run.lastHit;
  run.times.push(since);
  run.lastHit = now;
  const quick = mode === 'precision' ? 100 * (1 - clamp(since / LEVELS[settings.level].life, 0, 1)) : 0;
  const gain = Math.round(100 + quick + 50 * (1 - off.d) + Math.min(run.combo, 20) * 5);
  run.score += gain;
  sfx.hit(run.combo);
  run.combo++;
  run.maxCombo = Math.max(run.maxCombo, run.combo);
  popup(`+${gain}`, true);
  world.shatter(target.mesh.position, target.radius);
  removeTarget(target);
  spawn(target);
}

function popup(text, good) {
  const p = $('pop');
  const x = control === 'look' ? innerWidth / 2 : cursor.x;
  const y = control === 'look' ? innerHeight / 2 : cursor.y;
  p.textContent = text;
  p.style.color = good ? '#fff' : '#ffd0c0';
  p.animate([
    { opacity: 1, transform: `translate(${x + 22}px, ${y - 30}px)` },
    { opacity: 0, transform: `translate(${x + 22}px, ${y - (calm ? 30 : 58)}px)` },
  ], { duration: 520, easing: 'ease-out' });
}

function updateTracking(dt) {
  const t = targets[0];
  const on = offsetFrom(t, aimDir()).d <= 1;
  const i = Math.min(Math.floor(run.t), run.length - 1);
  run.buckets[i] ??= { on: 0, all: 0 };
  run.buckets[i].all += dt;
  if (on) {
    run.onTime += dt;
    run.buckets[i].on += dt;
    run.score = Math.round(run.onTime * 300);
  }
  t.mesh.material.emissiveIntensity = on ? 0.75 : 0.16;
  $('reticle').classList.toggle('on', on);
  sfx.track(on);
}

// ───────── 毎フレーム ─────────
let hudText = {};
let slow = 1 / 60; // 1フレームにかかる時間の移動平均
function put(id, text) {
  if (hudText[id] !== text) $(id).textContent = hudText[id] = text;
}
const percent = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '–');

function updateHud() {
  put('h-score', run.score.toLocaleString());
  put('h-time', String(Math.ceil(run.length - run.t)));
  put('h-acc', mode === 'tracking' ? percent(run.onTime, run.t) : percent(run.hits, run.shots));
  if (hudText.combo !== run.combo) {
    hudText.combo = run.combo;
    $('h-combo').classList.toggle('on', run.combo >= 3);
    if (run.combo >= 3) $('h-combo').innerHTML = `${run.combo}<small>連続命中</small>`;
  }
}

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(Math.max(now - last, 0) / 1000, 0.1);
  last = now;
  const cam = world.camera;

  if (state === 'countdown') {
    const before = Math.ceil(countdown);
    countdown -= dt * 1.4;
    const n = Math.ceil(countdown);
    if (countdown <= 0) {
      setState('playing');
      sfx.go();
      if (!targets.length) for (let i = 0; i < MODES[mode].count; i++) spawn();
    } else if (n !== before) {
      $('count').textContent = n;
      sfx.count();
    }
  } else if (state === 'playing') {
    run.t += dt;
    slow += (dt - slow) * 0.02;
    if (slow > 1 / 45) world.easeLoad();
    if (run.t >= run.length) finish();
    else {
      [...targets].forEach((t) => updateTarget(t, dt));
      if (mode === 'tracking') updateTracking(dt);
    }
  }

  world.updateDecor(state === 'menu', calm);
  const idle = state === 'menu' || state === 'result';
  if (idle) {
    const s = calm ? 0 : world.time;
    cam.rotation.set(rad(7) + Math.sin(s * 0.21) * 0.012, Math.sin(s * 0.13) * 0.06, 0);
    if (!calm && Math.random() < dt * 0.5) world.ripple(rand(-14, 14), rand(-30, -8), 0.8);
  } else {
    if (control === 'look') cam.rotation.set(aim.pitch, -aim.az, 0);
    else cam.rotation.set(HOME_PITCH, 0, 0);
    updateHud();
    const r = control === 'look' ? [innerWidth / 2, innerHeight / 2] : [cursor.x, cursor.y];
    $('reticle').style.transform = `translate(${r[0]}px, ${r[1]}px)`;
  }
  world.render(dt);
}

// ───────── 結果 ─────────
function showResult() {
  const key = bestKey(mode);
  const best = store.get('best', {});
  const prev = best[key];
  const isBest = run.score > (prev ?? 0);
  if (isBest) store.set('best', { ...best, [key]: run.score });
  const level = { easy: 'やさしい', normal: 'ふつう', hard: 'むずかしい' }[settings.level];
  $('r-mode').textContent = `${MODES[mode].name}（${level}・${run.length}秒）`;
  $('r-score').textContent = run.score.toLocaleString();
  $('r-best').textContent = isBest
    ? (prev ? `自己ベスト更新。前回の記録を${(run.score - prev).toLocaleString()}上回りました。` : '最初の記録です。')
    : `自己ベストは${(prev ?? 0).toLocaleString()}です。`;

  const avg = run.times.length ? run.times.reduce((a, b) => a + b, 0) / run.times.length : 0;
  const stats = mode === 'tracking'
    ? [['捕捉率', percent(run.onTime, run.t)], ['捕捉時間', `${run.onTime.toFixed(1)}秒`]]
    : [['命中率', percent(run.hits, run.shots)], ['命中', `${run.hits}`],
      [mode === 'precision' ? '平均反応' : '命中間隔', avg ? `${Math.round(avg * 1000)}ms` : '–'],
      mode === 'precision' ? ['逃した的', `${run.expired}`] : ['最大連続', `${run.maxCombo}`]];
  $('r-stats').innerHTML = stats.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
  if (mode === 'tracking') drawTimeline(); else drawMarks();
  $('again').focus({ preventScroll: true });
}

function chart() {
  const c = $('r-chart');
  const g = c.getContext('2d');
  g.clearRect(0, 0, 640, 640);
  g.font = '500 24px "Zen Kaku Gothic New", sans-serif';
  g.textAlign = 'center';
  return g;
}

// 的の中心を基準に、撃った場所を重ねて表示する
function drawMarks() {
  const g = chart();
  const R = 145;
  const circle = (x, y, r) => { g.beginPath(); g.arc(x, y, r, 0, 7); };
  g.fillStyle = 'rgb(255 106 64 / .22)';
  circle(320, 320, R); g.fill();
  g.strokeStyle = '#ff6a40'; g.lineWidth = 3; g.stroke();
  g.strokeStyle = 'rgb(243 247 241 / .22)'; g.lineWidth = 2;
  circle(320, 320, R * 2); g.stroke();
  g.beginPath(); g.moveTo(20, 320); g.lineTo(620, 320); g.moveTo(320, 20); g.lineTo(320, 620); g.stroke();
  for (const m of run.marks) {
    const s = Math.min(1, 2.1 / Math.hypot(m.x, m.y));
    const x = 320 + m.x * s * R, y = 320 - m.y * s * R;
    if (m.hit) { g.fillStyle = 'rgb(243 247 241 / .85)'; circle(x, y, 6); g.fill(); } else {
      g.strokeStyle = '#ffb199'; g.lineWidth = 3;
      g.beginPath(); g.moveTo(x - 6, y - 6); g.lineTo(x + 6, y + 6); g.moveTo(x + 6, y - 6); g.lineTo(x - 6, y + 6); g.stroke();
    }
  }
  $('r-chart').setAttribute('aria-label', '的に対する着弾位置の図');
  $('r-advice').textContent = `的に対する着弾位置です。丸は命中、×はミス。${adviceForMarks()}`;
}

function adviceForMarks() {
  if (run.marks.length < 8) return 'もう少し撃つと、ずれの傾向がわかります。';
  const mean = (k) => run.marks.reduce((a, m) => a + m[k], 0) / run.marks.length;
  const x = mean('x'), y = mean('y');
  if (Math.hypot(x, y) > 0.25) {
    const side = Math.abs(x) > Math.abs(y) ? (x > 0 ? '右' : '左') : (y > 0 ? '上' : '下');
    return `全体に${side}へ寄っています。撃つ直前に${{ 右: '左', 左: '右', 上: '下', 下: '上' }[side]}へ少し戻す意識を持ってみてください。`;
  }
  const acc = run.hits / run.shots;
  if (acc < 0.8) return '偏りはありませんが、ばらつきが大きめです。照準を止めてから撃ちましょう。';
  if (acc > 0.95) return 'とても正確です。次は速さを上げてみてください。';
  return '偏りの少ない、よい狙いです。';
}

// 1秒ごとの捕捉率を棒で表示する
function drawTimeline() {
  const g = chart();
  const n = run.length;
  const w = 600 / n;
  g.fillStyle = 'rgb(243 247 241 / .1)';
  g.fillRect(20, 120, 600, 400);
  for (let i = 0; i < n; i++) {
    const b = run.buckets[i];
    if (!b) continue;
    const h = 400 * (b.on / b.all);
    g.fillStyle = '#ff6a40';
    g.fillRect(20 + i * w + 1, 520 - h, w - 2, h);
  }
  g.fillStyle = '#c4dbd2';
  g.textAlign = 'left'; g.fillText('100%', 20, 104); g.fillText('0秒', 20, 556);
  g.textAlign = 'right'; g.fillText(`${n}秒`, 620, 556);
  const half = (a, z) => {
    const s = run.buckets.slice(a, z).filter(Boolean);
    return s.reduce((v, b) => v + b.on, 0) / (s.reduce((v, b) => v + b.all, 0) || 1);
  };
  const first = half(0, n / 2), second = half(n / 2, n);
  const tip = second < first - 0.08 ? '後半に落ちています。手の力を抜いて、最後まで同じ速さで追いましょう。'
    : second > first + 0.08 ? '後半に伸びています。動きに慣れてきました。'
      : '最後まで安定しています。';
  $('r-chart').setAttribute('aria-label', '1秒ごとの捕捉率のグラフ');
  $('r-advice').textContent = `1秒ごとの捕捉率です。${tip}`;
}

// ───────── メニューと設定 ─────────
function renderModes() {
  const best = store.get('best', {});
  $('modes').innerHTML = Object.entries(MODES).map(([id, m]) => {
    const b = best[bestKey(id)];
    return `<button class="mode" type="button" data-mode="${id}"><strong>${m.name}</strong><span>${m.desc}</span>`
      + `<span class="best">${b ? `自己ベスト<b>${Number(b).toLocaleString()}</b>` : 'まだ記録がありません'}</span></button>`;
  }).join('');
}

const form = $('settings').querySelector('form');
function showOutputs() {
  $('o-sens').textContent = Number(settings.sens).toFixed(2);
  $('o-volume').textContent = `${Math.round(settings.volume * 100)}%`;
}
function openSettings() {
  for (const [k, v] of Object.entries(settings)) if (form.elements[k]) form.elements[k].value = v;
  // プレイの途中で条件が変わると記録が不公平になるため固定する
  form.querySelectorAll('[name="level"], [name="duration"]').forEach((el) => { el.disabled = state === 'paused'; el.closest('fieldset').style.opacity = state === 'paused' ? 0.45 : 1; });
  showOutputs();
  $('settings').showModal();
}
form.addEventListener('input', (e) => {
  const { name, value, type } = e.target;
  settings[name] = type === 'range' ? Number(value) : value;
  store.set('settings', settings);
  showOutputs();
  if (name === 'volume') setVolume(settings.volume);
  if (name === 'quality') world.setQuality(value);
  if ((name === 'level' || name === 'duration') && state === 'menu') renderModes();
});

$('modes').addEventListener('click', (e) => {
  const b = e.target.closest('[data-mode]');
  if (b) begin(b.dataset.mode);
});
$('open-settings').addEventListener('click', openSettings);
$('pause-settings').addEventListener('click', openSettings);
$('resume').addEventListener('click', resume);
$('quit').addEventListener('click', toMenu);
$('to-menu').addEventListener('click', toMenu);
$('again').addEventListener('click', () => begin(mode));

// ───────── 入力 ─────────
const active = () => state === 'playing' || state === 'countdown';
document.addEventListener('mousemove', (e) => {
  if (!document.pointerLockElement || !active()) return;
  const k = rad(0.022 * settings.sens); // Source系と同じ 1カウント0.022度
  aim.az += e.movementX * k;
  aim.pitch = clamp(aim.pitch - e.movementY * k, rad(-85), rad(85));
});
document.addEventListener('pointermove', (e) => { cursor.x = e.clientX; cursor.y = e.clientY; });
document.addEventListener('pointerdown', (e) => {
  if (!document.pointerLockElement) { cursor.x = e.clientX; cursor.y = e.clientY; }
  if (e.button === 0) shoot();
});
document.addEventListener('contextmenu', (e) => { if (active()) e.preventDefault(); });
document.addEventListener('pointerlockchange', () => {
  if (!document.pointerLockElement && control === 'look') pause();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && active()) pause(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
addEventListener('blur', pause);

renderModes();
requestAnimationFrame(frame);
