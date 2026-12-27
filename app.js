const CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const $ = id => document.getElementById(id);
const video = $('v'), canvas = $('c'), ctx = canvas.getContext('2d'), msg = $('msg');

// ---------- Tiếng trống rock: tính sẵn một lần, khi đánh chỉ phát lại ----------
let ac, out;
const buffers = {};
const TAU = Math.PI * 2;
// Trống da: cao độ rơi nhanh + tiếng dùi (click) + tiếng ồn (dây/mặt trống)
const skin = (f0, f1, decay, noiseAmt = 0, noiseDecay = 0.1, click = 0.5) => {
  let ph = 0;
  return (t, n, sr) => {
    ph += TAU * (f1 + (f0 - f1) * Math.exp(-t * 30)) / sr;
    return Math.sin(ph) * Math.exp(-t / decay) * 1.3
      + n * noiseAmt * Math.exp(-t / noiseDecay)
      + n * click * Math.exp(-t / 0.004);
  };
};
// Chũm choẹ: tiếng ồn sáng + nhiều sóng lệch tần số
const cymbal = (decay, ring = 0.35, bell = 0) => {
  let prev = 0;
  return (t, n) => {
    const hp = n - prev; prev = n;
    let m = 0;
    for (const f of [3150, 4270, 5330, 6710, 8190, 9870]) m += Math.sign(Math.sin(TAU * f * t));
    return (hp * 0.45 + m / 6 * ring) * Math.exp(-t / decay)
      + bell * Math.sin(TAU * 540 * t) * Math.exp(-t / 0.5);
  };
};
// [tên, độ dài (giây), độ méo, độ vang phòng, âm lượng, hàm tạo sóng]
const DRUMS = {
  kick:  ['Trống cái',   0.6, 3.0, 0.10, 1.0, () => skin(170, 48, 0.18, 0, 0.1, 0.9)],
  snare: ['Snare',       0.6, 2.8, 0.30, 0.9, () => skin(330, 185, 0.09, 1.1, 0.13, 0.8)],
  rim:   ['Gõ vành',     0.25, 2.0, 0.25, 0.7, () => skin(1800, 850, 0.02, 0.3, 0.02, 1)],
  hat:   ['Hi-hat đóng', 0.15, 1.5, 0.05, 0.5, () => cymbal(0.035)],
  open:  ['Hi-hat mở',   0.9, 1.5, 0.08, 0.5, () => cymbal(0.3)],
  tom1:  ['Tom cao',     0.7, 2.2, 0.25, 0.9, () => skin(300, 170, 0.18, 0.25, 0.04)],
  tom2:  ['Tom trung',   0.8, 2.2, 0.25, 0.9, () => skin(230, 125, 0.22, 0.25, 0.04)],
  floor: ['Tom sàn',     1.0, 2.4, 0.25, 1.0, () => skin(160, 80, 0.3, 0.25, 0.05)],
  crash: ['Crash',       2.2, 1.4, 0.20, 0.7, () => cymbal(0.7, 0.3)],
  ride:  ['Ride',        1.8, 1.2, 0.10, 0.5, () => cymbal(0.45, 0.25, 0.5)],
};
function render([, dur, drive, room, vol, make]) {
  const sr = ac.sampleRate, len = Math.floor(dur * sr), gen = make();
  const buf = ac.createBuffer(1, len, sr), d = buf.getChannelData(0);
  for (let i = 0; i < len; i++)
    d[i] = Math.tanh(gen(i / sr, Math.random() * 2 - 1, sr) * drive);
  for (const [sec, g] of [[0.029, 1], [0.043, 0.8]]) { // vang phòng
    const k = Math.floor(sec * sr);
    for (let i = k; i < len; i++) d[i] += d[i - k] * room * g;
  }
  let peak = 0;
  for (const v of d) peak = Math.max(peak, Math.abs(v));
  const fade = Math.floor(sr * 0.02);
  for (let i = 0; i < len; i++) d[i] *= vol / peak * Math.min(1, (len - i) / fade);
  return buf;
}
let openHat;
function play(id) {
  const src = ac.createBufferSource();
  src.buffer = buffers[id]; src.connect(out); src.start();
  if (id === 'hat') try { openHat?.stop(); } catch {} // đóng hi-hat thì tắt tiếng mở
  if (id === 'open') openHat = src;
}

// Vị trí mặt trống (tỉ lệ theo khung hình): chũm choẹ trên, tom giữa, trống dưới
const PADS = [
  ['crash', .12, .28], ['open', .37, .2], ['ride', .87, .28], ['hat', .12, .55],
  ['tom1', .38, .5], ['tom2', .62, .5], ['rim', .13, .83], ['snare', .34, .8],
  ['kick', .6, .83], ['floor', .86, .72],
].map(([id, x, y]) => ({ id, x, y, flash: 0 }));

let mode = 'pad', flashText = '', flashUntil = 0;
const state = {};
function hit(id) {
  play(id);
  flashText = DRUMS[id][0]; flashUntil = performance.now() + 500;
  PADS.find(p => p.id === id).flash = performance.now() + 150;
}

// ---------- Nhận diện ----------
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
// Đếm ngón duỗi (trỏ, giữa, áp út, út); ngón cái được bỏ qua
const countFingers = h => [[8, 6], [12, 10], [16, 14], [20, 18]]
  .filter(([tip, pip]) => dist(h[tip], h[0]) > dist(h[pip], h[0]) * 1.15).length;
// Số ngón 0..4 cho từng tay của người chơi
const BY_COUNT = {
  phai: ['kick', 'snare', 'hat', 'open', 'crash'],
  trai: ['floor', 'tom1', 'tom2', 'rim', 'ride'],
};

function handle(hand, key) {
  const s = state[key] ??= { y: null, pad: null, cand: null, frames: 0, last: null };
  const x = (1 - hand[8].x) * canvas.width, y = hand[8].y * canvas.height; // lật gương
  if (mode === 'pad') {
    const r = canvas.width * 0.085;
    const pad = PADS.find(p => Math.hypot(x - p.x * canvas.width, y - p.y * canvas.height) < r);
    // Chỉ kêu khi ngón trỏ vừa đi vào mặt trống theo hướng xuống
    if (pad && pad.id !== s.pad && s.y !== null && y - s.y > canvas.height * 0.012) hit(pad.id);
    s.pad = pad?.id ?? null; s.y = y;
  } else {
    const n = countFingers(hand);
    s.frames = n === s.cand ? s.frames + 1 : 1; s.cand = n;
    if (s.frames === 2 && n !== s.last) { s.last = n; hit(BY_COUNT[key.startsWith('Left') ? 'phai' : 'trai'][n]); }
  }
  ctx.fillStyle = '#e0a526';
  ctx.beginPath(); ctx.arc(x, y, 12, 0, 7); ctx.fill();
}

function draw(hands, labels) {
  const { width: w, height: h } = canvas, now = performance.now();
  ctx.save(); ctx.translate(w, 0); ctx.scale(-1, 1);
  ctx.drawImage(video, 0, 0, w, h); ctx.restore();
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  if (mode === 'pad') for (const p of PADS) {
    ctx.beginPath(); ctx.arc(p.x * w, p.y * h, w * 0.085, 0, 7);
    ctx.fillStyle = p.flash > now ? '#e0a526' : 'rgba(241,223,189,.45)';
    ctx.fill();
    ctx.lineWidth = 8; ctx.strokeStyle = '#a8231f'; ctx.stroke();
    ctx.fillStyle = '#2a0f12'; ctx.font = `bold ${w * 0.028}px sans-serif`;
    ctx.fillText(DRUMS[p.id][0], p.x * w, p.y * h);
  }
  const seen = new Set();
  hands.forEach((hand, i) => { const k = labels[i]; seen.add(k); handle(hand, k); });
  for (const k in state) if (!seen.has(k)) delete state[k];
  if (flashUntil > now) {
    ctx.font = `bold ${w * 0.07}px Georgia`; ctx.fillStyle = '#fff';
    ctx.fillText(flashText, w / 2, h * 0.14);
  }
}

// ---------- Âm thanh khởi tạo và nút nghe thử ----------
function initAudio() {
  if (ac) return ac.resume();
  ac = new AudioContext({ latencyHint: 'interactive' });
  out = ac.createDynamicsCompressor(); // ép tiếng cho chắc, không bị vỡ
  out.threshold.value = -12; out.ratio.value = 4; out.attack.value = 0.003;
  out.connect(ac.destination);
  for (const id in DRUMS) buffers[id] = render(DRUMS[id]);
}
for (const [id, [name]] of Object.entries(DRUMS)) {
  const btn = document.createElement('button');
  btn.textContent = name;
  btn.onpointerdown = () => { initAudio(); play(id); };
  $('kit').append(btn);
}

// ---------- Khởi động ----------
function setMode(m) {
  mode = m;
  for (const k in state) delete state[k];
  $('pad').classList.toggle('on', m === 'pad');
  $('gest').classList.toggle('on', m === 'gest');
  msg.textContent = m === 'pad'
    ? 'Vung ngón trỏ từ trên xuống mặt trống.'
    : 'Tay phải (nắm, 1–4 ngón): Trống cái, Snare, Hi-hat đóng, Hi-hat mở, Crash. '
      + 'Tay trái: Tom sàn, Tom cao, Tom trung, Gõ vành, Ride.';
}
$('pad').onclick = () => setMode('pad');
$('gest').onclick = () => setMode('gest');

$('start').onclick = async () => {
  $('start').disabled = true;
  msg.textContent = 'Đang tải mô hình nhận diện tay…';
  try {
    initAudio();
    const { HandLandmarker, FilesetResolver } = await import(`${CDN}/vision_bundle.mjs`);
    const files = await FilesetResolver.forVisionTasks(`${CDN}/wasm`);
    const create = delegate => HandLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: MODEL, delegate }, runningMode: 'VIDEO', numHands: 2,
    });
    const detector = await create('GPU').catch(() => create('CPU'));
    video.srcObject = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 480 }, height: { ideal: 360 }, frameRate: { ideal: 60 } } });
    await video.play();
    canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    $('start').hidden = true;
    setMode(mode);
    let lastTime = -1;
    (function loop() {
      if (video.currentTime !== lastTime) {
        lastTime = video.currentTime;
        const r = detector.detectForVideo(video, performance.now());
        draw(r.landmarks, r.handednesses.map((c, i) => c[0].categoryName + i));
      }
      requestAnimationFrame(loop);
    })();
  } catch (e) {
    msg.textContent = 'Không khởi động được: ' + e.message + '. Kiểm tra quyền camera và mạng rồi thử lại.';
    $('start').disabled = false;
  }
};
