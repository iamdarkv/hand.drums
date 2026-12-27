const CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const $ = id => document.getElementById(id);
const video = $('v'), canvas = $('c'), ctx = canvas.getContext('2d'), msg = $('msg');

// ---------- Âm thanh: tổng hợp bằng Web Audio, không cần file ----------
let ac, noise;
function tone(from, to, dur, vol = 1) {
  const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
  o.frequency.setValueAtTime(from, t);
  o.frequency.exponentialRampToValueAtTime(to, t + dur);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(ac.destination);
  o.start(t); o.stop(t + dur);
}
function hiss(freq, dur, vol = 0.7) {
  const s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(), t = ac.currentTime;
  s.buffer = noise; f.type = 'highpass'; f.frequency.value = freq;
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  s.connect(f).connect(g).connect(ac.destination);
  s.start(t); s.stop(t + dur);
}
// Tiếng kim loại: nhiều sóng vuông lệch tần số, lọc cao
function metal(dur, vol, cut) {
  const g = ac.createGain(), f = ac.createBiquadFilter(), t = ac.currentTime;
  f.type = 'highpass'; f.frequency.value = cut;
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  f.connect(g).connect(ac.destination);
  for (const hz of [205, 304, 370, 523, 540, 800]) {
    const o = ac.createOscillator();
    o.type = 'square'; o.frequency.value = hz * 1.7;
    o.connect(f); o.start(t); o.stop(t + dur);
  }
}
const DRUMS = {
  kick:   { name: 'Trống cái',  play: () => tone(150, 40, 0.45) },
  snare:  { name: 'Snare',      play: () => { hiss(1200, 0.2); tone(220, 120, 0.12, 0.6); } },
  rim:    { name: 'Gõ vành',    play: () => { tone(1700, 900, 0.04, 0.6); hiss(3000, 0.03, 0.4); } },
  hat:    { name: 'Hi-hat đóng', play: () => metal(0.07, 0.3, 7000) },
  open:   { name: 'Hi-hat mở',  play: () => metal(0.5, 0.3, 7000) },
  tom1:   { name: 'Tom cao',    play: () => tone(300, 150, 0.28) },
  tom2:   { name: 'Tom trung',  play: () => tone(220, 100, 0.34) },
  floor:  { name: 'Tom sàn',    play: () => tone(140, 60, 0.5) },
  crash:  { name: 'Crash',      play: () => { hiss(4000, 1.3, 0.4); metal(1.0, 0.12, 5000); } },
  ride:   { name: 'Ride',       play: () => { metal(0.9, 0.15, 5000); tone(520, 515, 0.5, 0.12); } },
};

// Vị trí mặt trống (tỉ lệ theo khung hình): chũm choẹ trên, tom giữa, trống dưới
const PADS = [
  ['crash', .12, .28], ['open', .37, .2], ['ride', .87, .28], ['hat', .12, .55],
  ['tom1', .38, .5], ['tom2', .62, .5], ['rim', .13, .83], ['snare', .34, .8],
  ['kick', .6, .83], ['floor', .86, .72],
].map(([id, x, y]) => ({ id, x, y, flash: 0 }));

let mode = 'pad', flashText = '', flashUntil = 0;
const state = {};
function hit(id) {
  DRUMS[id].play();
  flashText = DRUMS[id].name; flashUntil = performance.now() + 500;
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
    if (s.frames === 3 && n !== s.last) { s.last = n; hit(BY_COUNT[key.startsWith('Left') ? 'phai' : 'trai'][n]); }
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
    ctx.fillText(DRUMS[p.id].name, p.x * w, p.y * h);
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
  ac = new AudioContext();
  noise = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
  noise.getChannelData(0).forEach((_, i, d) => d[i] = Math.random() * 2 - 1);
}
for (const [id, drum] of Object.entries(DRUMS)) {
  const btn = document.createElement('button');
  btn.textContent = drum.name;
  btn.onclick = () => { initAudio(); drum.play(); };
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
    const detector = await HandLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: MODEL }, runningMode: 'VIDEO', numHands: 2,
    });
    video.srcObject = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: 640 } });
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
