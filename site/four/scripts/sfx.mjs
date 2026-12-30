// 合成官网的七个短音效，写到 src/assets/sfx。随机数种子固定，每次结果一样：npm run sfx
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SR = 44100;
const TAU = Math.PI * 2;
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(HERE, "../src/assets/sfx");

// D major pentatonic palette (Hz)
const NOTE = {
  D3: 146.83,
  A3: 220.00,
  D4: 293.66,
  E4: 329.63,
  Fs4: 369.99,
  A4: 440.00,
  B4: 493.88,
  D5: 587.33,
  E5: 659.25,
  Fs5: 739.99,
  A5: 880.00,
};

// Deterministic PRNG (Mulberry32)
function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function noiseSigned(rng) {
  return rng() * 2 - 1;
}

function dbToLin(db) {
  return Math.pow(10, db / 20);
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function makeBuf(seconds) {
  return new Float64Array(Math.round(seconds * SR));
}

// Biquad filter (Audio EQ Cookbook)
function makeBiquad(type, freq, q = 0.707, gainDb = 0) {
  const f = { type, x1: 0, x2: 0, y1: 0, y2: 0, b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
  setBiquad(f, freq, q, gainDb);
  return f;
}

function setBiquad(f, freq, q = 0.707, gainDb = 0) {
  const fc = clamp(freq, 20, SR * 0.45);
  const w0 = (TAU * fc) / SR;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  const alpha = sin / (2 * Math.max(0.05, q));
  let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;

  if (f.type === "lp") {
    b0 = (1 - cos) / 2;
    b1 = 1 - cos;
    b2 = (1 - cos) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cos;
    a2 = 1 - alpha;
  } else if (f.type === "hp") {
    b0 = (1 + cos) / 2;
    b1 = -(1 + cos);
    b2 = (1 + cos) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cos;
    a2 = 1 - alpha;
  } else if (f.type === "bp") {
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
    a0 = 1 + alpha;
    a1 = -2 * cos;
    a2 = 1 - alpha;
  } else if (f.type === "peak") {
    const A = Math.pow(10, gainDb / 40);
    b0 = 1 + alpha * A;
    b1 = -2 * cos;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cos;
    a2 = 1 - alpha / A;
  }

  f.b0 = b0 / a0;
  f.b1 = b1 / a0;
  f.b2 = b2 / a0;
  f.a1 = a1 / a0;
  f.a2 = a2 / a0;
}

function stepBiquad(f, x) {
  const y = f.b0 * x + f.b1 * f.x1 + f.b2 * f.x2 - f.a1 * f.y1 - f.a2 * f.y2;
  f.x2 = f.x1;
  f.x1 = x;
  f.y2 = f.y1;
  f.y1 = y;
  return y;
}

function filterInPlace(buf, type, freq, q = 0.707, gainDb = 0) {
  const f = makeBiquad(type, freq, q, gainDb);
  for (let i = 0; i < buf.length; i++) {
    buf[i] = stepBiquad(f, buf[i]);
  }
}

// Gentle pixel-craft texture: subtle sample-hold + quantization mixed quietly and smoothed
function applyPixelDust(buf, mix = 0.08, hold = 3, levels = 1024, lpHz = 6500) {
  if (mix <= 0) return;
  const held = new Float64Array(buf.length);
  let last = 0;
  for (let i = 0; i < buf.length; i++) {
    if (i % hold === 0) {
      last = Math.round(buf[i] * levels) / levels;
    }
    held[i] = last;
  }
  filterInPlace(held, "lp", lpHz, 0.7);
  for (let i = 0; i < buf.length; i++) {
    buf[i] = buf[i] * (1 - mix) + held[i] * mix;
  }
}

// Soft triangle wave (-1..1), warmer than square and less plain than pure sine
function tri(phase) {
  const p = phase / TAU - Math.floor(phase / TAU);
  return p < 0.25 ? 4 * p : p < 0.75 ? 2 - 4 * p : 4 * p - 4;
}

// Add a soft filtered noise burst
function addNoiseBurst(buf, rng, opts) {
  const {
    start = 0,
    dur = 0.03,
    amp = 0.2,
    freqStart = 1800,
    freqEnd = 900,
    q = 1.4,
    attackFrac = 0.2,
    curve = 2.0,
    type = "bp",
  } = opts;

  const s0 = Math.max(0, Math.round(start * SR));
  const len = Math.max(1, Math.round(dur * SR));
  const f = makeBiquad(type, freqStart, q);
  const atk = Math.max(1, Math.round(len * attackFrac));

  for (let i = 0; i < len && s0 + i < buf.length; i++) {
    const t = i / len;
    if ((i & 7) === 0) {
      setBiquad(f, lerp(freqStart, freqEnd, t), q);
    }
    let env;
    if (i < atk) {
      env = Math.sin((i / atk) * Math.PI * 0.5);
    } else {
      const r = (i - atk) / Math.max(1, len - atk);
      env = Math.pow(1 - r, curve);
    }
    buf[s0 + i] += stepBiquad(f, noiseSigned(rng)) * env * amp;
  }
}

// Add a wooden/marimba modal tone
function addWoodTone(buf, rng, opts) {
  const {
    start = 0,
    dur = 0.12,
    freq = NOTE.D4,
    amp = 0.4,
    decay = 0.04,
    pitchDrop = 0.07,
    pitchDecay = 0.008,
    triMix = 0.14,
    modeRatio = 2.76,
    modeAmp = 0.14,
    modeDecayRatio = 0.26,
    mode2Ratio = 0,
    mode2Amp = 0,
    mode2DecayRatio = 0.14,
    malletAmp = 0.16,
    malletHz = 2200,
    malletDur = 0.004,
    attackMs = 0.8,
  } = opts;

  const s0 = Math.max(0, Math.round(start * SR));
  const len = Math.max(1, Math.round(dur * SR));
  const atkSamples = Math.max(1, Math.round((attackMs / 1000) * SR));
  let ph1 = 0;
  let ph2 = 0;
  let ph3 = 0;

  for (let i = 0; i < len && s0 + i < buf.length; i++) {
    const t = i / SR;
    const fInst = freq * (1 + pitchDrop * Math.exp(-t / pitchDecay));
    ph1 += (TAU * fInst) / SR;
    ph2 += (TAU * freq * modeRatio) / SR;
    if (mode2Ratio > 0) ph3 += (TAU * freq * mode2Ratio) / SR;

    const atk = i < atkSamples ? Math.sin((i / atkSamples) * Math.PI * 0.5) : 1;
    const env1 = Math.exp(-t / decay);
    const env2 = Math.exp(-t / Math.max(0.003, decay * modeDecayRatio));
    let sig = (Math.sin(ph1) * (1 - triMix) + tri(ph1) * triMix) * env1;
    sig += Math.sin(ph2) * modeAmp * env2;
    if (mode2Ratio > 0 && mode2Amp > 0) {
      sig += Math.sin(ph3) * mode2Amp * Math.exp(-t / Math.max(0.002, decay * mode2DecayRatio));
    }
    buf[s0 + i] += sig * atk * amp;
  }

  if (malletAmp > 0) {
    addNoiseBurst(buf, rng, {
      start,
      dur: malletDur,
      amp: malletAmp,
      freqStart: malletHz,
      freqEnd: malletHz * 0.55,
      q: 1.8,
      attackFrac: 0.15,
      curve: 2.2,
    });
  }
}

// Physical pigeon wingbeat: feathered downstroke air puff + low chest/air thump + feather ribs
function addWingBeat(buf, rng, opts) {
  const {
    start = 0,
    dur = 0.095,
    amp = 0.35,
    dist = 0.0, // 0 = near, 1 = far
    pitchScale = 1.0,
    upstroke = true,
  } = opts;

  const d = clamp(dist, 0, 1);
  const s0 = Math.max(0, Math.round(start * SR));
  const len = Math.max(1, Math.round(dur * SR));

  // Distance attenuation and air darkening
  const distGain = Math.pow(1 - d * 0.72, 1.35);
  const gain = amp * distGain;

  const bodyStartHz = lerp(1080, 480, d) * pitchScale;
  const bodyEndHz = lerp(320, 190, d) * pitchScale;
  const tipStartHz = lerp(2600, 1250, d) * pitchScale;
  const tipEndHz = lerp(1100, 560, d) * pitchScale;
  const tipMix = lerp(0.32, 0.08, d);
  const lpCutoff = lerp(5200, 1300, d);

  const fBody = makeBiquad("bp", bodyStartHz, lerp(1.15, 1.45, d));
  const fTip = makeBiquad("bp", tipStartHz, 1.7);
  const fLp = makeBiquad("lp", lpCutoff, 0.7);
  const fFlutter = makeBiquad("lp", 110, 0.7);

  // Subtle ribbed feather flutter modulation
  const ribHz = lerp(68, 48, d) * (0.92 + rng() * 0.16);
  const ribPhase = rng() * TAU;

  // Low displaced-air "thwup" pulse gives unmistakable flapping bird body
  const thumpF0 = lerp(162, 128, d) * pitchScale;
  const thumpF1 = lerp(70, 58, d) * pitchScale;
  const thumpAmp = gain * lerp(0.42, 0.24, d);
  let thumpPh = 0;

  for (let i = 0; i < len && s0 + i < buf.length; i++) {
    const u = i / len; // 0..1
    const t = i / SR;

    if ((i & 7) === 0) {
      setBiquad(fBody, lerp(bodyStartHz, bodyEndHz, Math.pow(u, 0.85)), lerp(1.15, 1.45, d));
      setBiquad(fTip, lerp(tipStartHz, tipEndHz, u), 1.7);
    }

    // Skewed bell envelope: crisp catch, full sweep, clean tuck
    const rise = Math.pow(Math.sin(Math.PI * clamp(u / 0.34, 0, 1) * 0.5), 1.4);
    const fall = u <= 0.34 ? 1 : Math.pow(Math.cos(Math.PI * clamp((u - 0.34) / 0.66, 0, 1) * 0.5), 1.9);
    const env = rise * fall;

    // Feather ribbing / micro-bursts
    const flutNoise = stepBiquad(fFlutter, noiseSigned(rng));
    const rib = 0.78 + 0.22 * Math.sin(TAU * ribHz * t + ribPhase) + 0.16 * flutNoise;

    const raw = noiseSigned(rng);
    const airBody = stepBiquad(fBody, raw);
    const featherTip = stepBiquad(fTip, noiseSigned(rng)) * Math.pow(Math.max(0, 1 - u * 1.15), 1.2);
    const air = stepBiquad(fLp, (airBody + featherTip * tipMix) * env * Math.max(0.25, rib));

    // Low wing-clap / air-displacement pulse concentrated in the first half of the stroke
    const tf = lerp(thumpF0, thumpF1, Math.min(1, u * 1.4));
    thumpPh += (TAU * tf) / SR;
    const tRise = Math.min(1, u / 0.14);
    const tEnv = Math.sin(tRise * Math.PI * 0.5) * Math.exp(-Math.max(0, u - 0.1) * 5.2);
    const thump = (Math.sin(thumpPh) * 0.86 + tri(thumpPh) * 0.14) * tEnv * thumpAmp;

    buf[s0 + i] += air * gain * 1.55 + thump;
  }

  // Faint secondary upstroke feather tuck (gives natural bird double-texture)
  if (upstroke && d < 0.75) {
    addNoiseBurst(buf, rng, {
      start: start + dur * 0.72,
      dur: dur * 0.34,
      amp: gain * lerp(0.16, 0.05, d),
      freqStart: lerp(1350, 700, d) * pitchScale,
      freqEnd: lerp(720, 420, d) * pitchScale,
      q: 1.9,
      attackFrac: 0.38,
      curve: 1.8,
    });
  }
}

// Dry crisp paper flick (small card / envelope snap)
function addPaperFlick(buf, rng, opts) {
  const { start = 0, amp = 0.45, dur = 0.068, pitchScale = 1.0 } = opts;

  // 1) Crisp initial crease/snap edge (immediate onset)
  addNoiseBurst(buf, rng, {
    start,
    dur: 0.011,
    amp: amp * 0.85,
    freqStart: 3200 * pitchScale,
    freqEnd: 1500 * pitchScale,
    q: 1.3,
    attackFrac: 0.12,
    curve: 2.3,
  });

  // 2) Flexible sheet bow-wave
  addNoiseBurst(buf, rng, {
    start: start + 0.004,
    dur,
    amp: amp * 0.62,
    freqStart: 1900 * pitchScale,
    freqEnd: 680 * pitchScale,
    q: 1.05,
    attackFrac: 0.22,
    curve: 2.1,
  });

  // 3) Subtle card crinkle tick
  addNoiseBurst(buf, rng, {
    start: start + 0.015,
    dur: 0.009,
    amp: amp * 0.36,
    freqStart: 3800 * pitchScale,
    freqEnd: 2100 * pitchScale,
    q: 2.0,
    attackFrac: 0.15,
    curve: 2.4,
  });

  // 4) Soft cardboard thump tuned gently in D family
  const s0 = Math.max(0, Math.round(start * SR));
  const len = Math.round(0.032 * SR);
  let ph = 0;
  for (let i = 0; i < len && s0 + i < buf.length; i++) {
    const t = i / SR;
    const f = lerp(NOTE.Fs4, NOTE.D4 * 0.88, Math.min(1, t / 0.02)) * pitchScale;
    ph += (TAU * f) / SR;
    const env = Math.sin(Math.min(1, t / 0.0012) * Math.PI * 0.5) * Math.exp(-t / 0.0085);
    buf[s0 + i] += Math.sin(ph) * env * amp * 0.22;
  }
}

// DC removal, edge fades, gentle limiter safety, and peak normalization
function finalize(buf, { targetPeakDb = -8.0, fadeInMs = 0.6, fadeOutMs = 18 } = {}) {
  // 1) Remove DC via gentle 24 Hz 1-pole highpass + mean subtraction
  const rc = 1 / (TAU * 24);
  const dt = 1 / SR;
  const a = rc / (rc + dt);
  let prevX = 0;
  let prevY = 0;
  for (let i = 0; i < buf.length; i++) {
    const y = a * (prevY + buf[i] - prevX);
    prevX = buf[i];
    prevY = y;
    buf[i] = y;
  }

  // 2) Edge fades to eliminate clicks
  const inLen = Math.min(buf.length, Math.max(1, Math.round((fadeInMs / 1000) * SR)));
  for (let i = 0; i < inLen; i++) {
    buf[i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / inLen);
  }
  const outLen = Math.min(buf.length, Math.max(1, Math.round((fadeOutMs / 1000) * SR)));
  const outStart = buf.length - outLen;
  for (let i = 0; i < outLen; i++) {
    buf[outStart + i] *= 0.5 + 0.5 * Math.cos((Math.PI * i) / (outLen - 1 || 1));
  }

  // 3) Remove any residual DC offset across active body, then re-zero edges cleanly
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i];
  const mean = sum / buf.length;
  for (let i = 0; i < buf.length; i++) {
    const w = i < inLen ? i / inLen : i >= outStart ? (buf.length - 1 - i) / Math.max(1, outLen - 1) : 1;
    buf[i] -= mean * w;
  }
  buf[0] = 0;
  buf[buf.length - 1] = 0;

  // 4) Scale to target peak (never exceed -6 dBFS)
  let peak = 0;
  for (let i = 0; i < buf.length; i++) {
    const abs = Math.abs(buf[i]);
    if (abs > peak) peak = abs;
  }
  const safeDb = Math.min(targetPeakDb, -6.2);
  const gain = peak > 0 ? dbToLin(safeDb) / peak : 0;
  for (let i = 0; i < buf.length; i++) {
    buf[i] *= gain;
  }

  return buf;
}

// Write 22050 Hz mono 16-bit PCM WAV. Almost nothing lives above 4 kHz, so average sample pairs to halve the download
function writeWav(filePath, full) {
  const rate = SR / 2;
  const samples = Float64Array.from({ length: Math.floor(full.length / 2) }, (_, i) => (full[i * 2] + full[i * 2 + 1]) / 2);
  const numSamples = samples.length;
  const dataSize = numSamples * 2;
  const wav = Buffer.alloc(44 + dataSize);

  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + dataSize, 4);
  wav.write("WAVE", 8);
  wav.write("fmt ", 12);
  wav.writeUInt32LE(16, 16); // PCM chunk size
  wav.writeUInt16LE(1, 20);  // PCM format
  wav.writeUInt16LE(1, 22);  // Mono
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28); // Byte rate
  wav.writeUInt16LE(2, 32);  // Block align
  wav.writeUInt16LE(16, 34); // Bits per sample
  wav.write("data", 36);
  wav.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i++) {
    const s = clamp(samples[i], -1, 1);
    const v = Math.round(s * 32767);
    wav.writeInt16LE(v, 44 + i * 2);
  }
  // Guarantee exact zero end sample
  wav.writeInt16LE(0, 44 + (numSamples - 1) * 2);

  writeFileSync(filePath, wav);
}

// ---------------------------------------------------------------------------
// Sound recipes
// ---------------------------------------------------------------------------

// 1. flap (<= 0.9 s): staggered flock wingbeats moving near -> far
function buildFlap() {
  const rng = createRng(0x50494701);
  const buf = makeBuf(0.86);

  // Use unit amplitude (1.0) when driving distance directly, so beats fade naturally near -> far
  // without double-attenuating. Slightly separated clusters keep clear wingbeat pulses.
  const birdA = [
    { t: 0.001, dur: 0.095, d: 0.04, a: 1.00, p: 1.02 },
    { t: 0.145, dur: 0.098, d: 0.16, a: 0.94, p: 0.98 },
    { t: 0.300, dur: 0.102, d: 0.30, a: 0.86, p: 0.95 },
    { t: 0.460, dur: 0.105, d: 0.46, a: 0.78, p: 0.92 },
    { t: 0.628, dur: 0.108, d: 0.62, a: 0.66, p: 0.89 },
  ];
  for (const w of birdA) {
    addWingBeat(buf, rng, { start: w.t, dur: w.dur, amp: w.a, dist: w.d, pitchScale: w.p, upstroke: true });
  }

  // Bird B (offset flock mate, slightly higher & behind)
  const birdB = [
    { t: 0.072, dur: 0.088, d: 0.24, a: 0.74, p: 1.12 },
    { t: 0.224, dur: 0.092, d: 0.36, a: 0.68, p: 1.08 },
    { t: 0.384, dur: 0.096, d: 0.50, a: 0.60, p: 1.04 },
    { t: 0.548, dur: 0.100, d: 0.64, a: 0.52, p: 1.00 },
  ];
  for (const w of birdB) {
    addWingBeat(buf, rng, { start: w.t, dur: w.dur, amp: w.a, dist: w.d, pitchScale: w.p, upstroke: false });
  }

  // Bird C (trailing far pigeon fading softly out)
  const birdC = [
    { t: 0.422, dur: 0.094, d: 0.58, a: 0.54, p: 1.16 },
    { t: 0.586, dur: 0.098, d: 0.70, a: 0.46, p: 1.12 },
    { t: 0.728, dur: 0.102, d: 0.80, a: 0.40, p: 1.08 },
  ];
  for (const w of birdC) {
    addWingBeat(buf, rng, { start: w.t, dur: w.dur, amp: w.a, dist: w.d, pitchScale: w.p, upstroke: false });
  }

  // Gentle low-end keep-clean & warm airy top
  filterInPlace(buf, "hp", 75, 0.7);
  filterInPlace(buf, "lp", 5600, 0.7);
  applyPixelDust(buf, 0.05, 3, 2048, 4800);

  return finalize(buf, { targetPeakDb: -7.5, fadeInMs: 0.8, fadeOutMs: 55 });
}

// 2. key (<= 0.05 s): ultra-light dry wooden keycap tap for rapid typing
function buildKey() {
  const rng = createRng(0x50494702);
  const buf = makeBuf(0.045);

  // Soft damped wooden cap click in D family
  addWoodTone(buf, rng, {
    start: 0.0004,
    dur: 0.036,
    freq: NOTE.D5,
    amp: 0.34,
    decay: 0.0055,
    pitchDrop: 0.11,
    pitchDecay: 0.003,
    triMix: 0.12,
    modeRatio: 2.38,
    modeAmp: 0.14,
    modeDecayRatio: 0.35,
    malletAmp: 0.24,
    malletHz: 2350,
    malletDur: 0.0032,
    attackMs: 0.35,
  });

  // Warm soft low-body cushion so it never sounds like a sharp pin click
  addWoodTone(buf, rng, {
    start: 0.0006,
    dur: 0.024,
    freq: NOTE.A3,
    amp: 0.22,
    decay: 0.005,
    pitchDrop: 0.08,
    pitchDecay: 0.003,
    triMix: 0.06,
    modeRatio: 1.5,
    modeAmp: 0.05,
    malletAmp: 0,
    attackMs: 0.4,
  });

  filterInPlace(buf, "lp", 4200, 0.7);
  applyPixelDust(buf, 0.08, 3, 1024, 3800);

  // Deliberately very quiet compared to the rest of the family
  return finalize(buf, { targetPeakDb: -20.0, fadeInMs: 0.3, fadeOutMs: 10 });
}

// 3. send (<= 0.35 s): dry paper flick + one launching wingbeat
function buildSend() {
  const rng = createRng(0x50494703);
  const buf = makeBuf(0.30);

  // Crisp paper note flick at start (balanced evenly with the following wingbeat)
  addPaperFlick(buf, rng, { start: 0.0008, amp: 0.85, dur: 0.068, pitchScale: 1.04 });

  // Whisper-quiet warm harmonic tie-in (D major fifth: A4 -> D5)
  addWoodTone(buf, rng, {
    start: 0.002,
    dur: 0.09,
    freq: NOTE.A4,
    amp: 0.085,
    decay: 0.026,
    pitchDrop: 0.04,
    triMix: 0.15,
    modeRatio: 3.0,
    modeAmp: 0.08,
    malletAmp: 0,
    attackMs: 1.0,
  });
  addWoodTone(buf, rng, {
    start: 0.062,
    dur: 0.15,
    freq: NOTE.D5,
    amp: 0.10,
    decay: 0.042,
    pitchDrop: 0.025,
    triMix: 0.12,
    modeRatio: 3.0,
    modeAmp: 0.06,
    malletAmp: 0,
    attackMs: 1.5,
  });

  // One brisk takeoff wingbeat following the paper flick
  addWingBeat(buf, rng, {
    start: 0.066,
    dur: 0.140,
    amp: 0.68,
    dist: 0.10,
    pitchScale: 1.06,
    upstroke: true,
  });

  filterInPlace(buf, "hp", 75, 0.7);
  filterInPlace(buf, "lp", 6200, 0.7);
  applyPixelDust(buf, 0.06, 3, 1536, 5200);

  return finalize(buf, { targetPeakDb: -8.0, fadeInMs: 0.5, fadeOutMs: 28 });
}

// 4. pick (<= 0.12 s): light tactile lift picking up / selecting a pigeon
function buildPick() {
  const rng = createRng(0x50494704);
  const buf = makeBuf(0.108);

  // Brief soft feather/paper brush
  addNoiseBurst(buf, rng, {
    start: 0.0005,
    dur: 0.020,
    amp: 0.24,
    freqStart: 2050,
    freqEnd: 1100,
    q: 1.4,
    attackFrac: 0.22,
    curve: 2.0,
  });

  // Light rising wood-marimba double pip: D5 -> F#5 (warm major third lift)
  addWoodTone(buf, rng, {
    start: 0.001,
    dur: 0.055,
    freq: NOTE.D5,
    amp: 0.42,
    decay: 0.017,
    pitchDrop: 0.06,
    pitchDecay: 0.005,
    triMix: 0.18,
    modeRatio: 2.76,
    modeAmp: 0.12,
    malletAmp: 0.10,
    malletHz: 2500,
    malletDur: 0.003,
    attackMs: 0.6,
  });

  addWoodTone(buf, rng, {
    start: 0.028,
    dur: 0.075,
    freq: NOTE.Fs5,
    amp: 0.48,
    decay: 0.024,
    pitchDrop: 0.035,
    pitchDecay: 0.005,
    triMix: 0.14,
    modeRatio: 2.85,
    modeAmp: 0.10,
    malletAmp: 0.06,
    malletHz: 2800,
    malletDur: 0.0025,
    attackMs: 0.8,
  });

  filterInPlace(buf, "lp", 6400, 0.7);
  applyPixelDust(buf, 0.08, 3, 1024, 5200);

  return finalize(buf, { targetPeakDb: -9.5, fadeInMs: 0.4, fadeOutMs: 18 });
}

// 5. drop (<= 0.2 s): dry gentle wood knock (hard-hat / cap settling on head)
function buildDrop() {
  const rng = createRng(0x50494705);
  const buf = makeBuf(0.155);

  // Main hollow wood knock on D4 with slight woodblock second mode
  addWoodTone(buf, rng, {
    start: 0.0008,
    dur: 0.115,
    freq: NOTE.D4,
    amp: 0.68,
    decay: 0.026,
    pitchDrop: 0.14,
    pitchDecay: 0.007,
    triMix: 0.16,
    modeRatio: 1.58,
    modeAmp: 0.24,
    modeDecayRatio: 0.42,
    mode2Ratio: 2.74,
    mode2Amp: 0.11,
    mode2DecayRatio: 0.20,
    malletAmp: 0.28,
    malletHz: 1750,
    malletDur: 0.0045,
    attackMs: 0.45,
  });

  // Soft low cap-cushion thump on A3
  addWoodTone(buf, rng, {
    start: 0.001,
    dur: 0.085,
    freq: NOTE.A3,
    amp: 0.34,
    decay: 0.021,
    pitchDrop: 0.10,
    pitchDecay: 0.006,
    triMix: 0.08,
    modeRatio: 2.0,
    modeAmp: 0.04,
    malletAmp: 0,
    attackMs: 0.7,
  });

  // Subtle brim settle tap 50 ms later
  addWoodTone(buf, rng, {
    start: 0.050,
    dur: 0.088,
    freq: NOTE.A3 * 1.12, // slightly darker rounded settle
    amp: 0.28,
    decay: 0.019,
    pitchDrop: 0.09,
    pitchDecay: 0.005,
    triMix: 0.14,
    modeRatio: 1.62,
    modeAmp: 0.16,
    malletAmp: 0.12,
    malletHz: 1400,
    malletDur: 0.0035,
    attackMs: 0.5,
  });

  filterInPlace(buf, "hp", 75, 0.7);
  filterInPlace(buf, "lp", 5200, 0.7);
  applyPixelDust(buf, 0.06, 3, 1536, 4600);

  return finalize(buf, { targetPeakDb: -8.5, fadeInMs: 0.4, fadeOutMs: 24 });
}

// 6. join (<= 0.8 s): three pieces locking into one page, last one most solid
function buildJoin() {
  const rng = createRng(0x50494706);
  const buf = makeBuf(0.72);

  // Piece 1: light dry snap on A4
  addPaperFlick(buf, rng, { start: 0.0008, amp: 0.24, dur: 0.032, pitchScale: 1.08 });
  addWoodTone(buf, rng, {
    start: 0.0015,
    dur: 0.16,
    freq: NOTE.A4,
    amp: 0.62,
    decay: 0.036,
    pitchDrop: 0.085,
    pitchDecay: 0.006,
    triMix: 0.18,
    modeRatio: 2.68,
    modeAmp: 0.18,
    modeDecayRatio: 0.28,
    malletAmp: 0.22,
    malletHz: 2150,
    malletDur: 0.004,
    attackMs: 0.5,
  });

  // Piece 2: slightly firmer snap on B4
  addPaperFlick(buf, rng, { start: 0.192, amp: 0.28, dur: 0.036, pitchScale: 1.0 });
  addWoodTone(buf, rng, {
    start: 0.193,
    dur: 0.18,
    freq: NOTE.B4,
    amp: 0.76,
    decay: 0.044,
    pitchDrop: 0.08,
    pitchDecay: 0.006,
    triMix: 0.16,
    modeRatio: 2.74,
    modeAmp: 0.16,
    modeDecayRatio: 0.28,
    malletAmp: 0.26,
    malletHz: 2050,
    malletDur: 0.004,
    attackMs: 0.5,
  });

  // Piece 3: most solid, grounded latch home on tonic D (D5 + D4 wood body + soft D3 thump)
  addPaperFlick(buf, rng, { start: 0.390, amp: 0.26, dur: 0.042, pitchScale: 0.90 });
  // Tiny mechanical wood-latch pre-click (7 ms before main lock)
  addWoodTone(buf, rng, {
    start: 0.390,
    dur: 0.04,
    freq: NOTE.A4,
    amp: 0.22,
    decay: 0.008,
    pitchDrop: 0.08,
    triMix: 0.20,
    modeRatio: 2.2,
    modeAmp: 0.12,
    malletAmp: 0.14,
    malletHz: 2400,
    malletDur: 0.003,
    attackMs: 0.3,
  });
  // Grounded D4 wood block core
  addWoodTone(buf, rng, {
    start: 0.398,
    dur: 0.30,
    freq: NOTE.D4,
    amp: 0.72,
    decay: 0.074,
    pitchDrop: 0.08,
    pitchDecay: 0.008,
    triMix: 0.15,
    modeRatio: 2.0,
    modeAmp: 0.16,
    modeDecayRatio: 0.45,
    mode2Ratio: 3.0,
    mode2Amp: 0.09,
    mode2DecayRatio: 0.22,
    malletAmp: 0.26,
    malletHz: 1850,
    malletDur: 0.005,
    attackMs: 0.6,
  });
  // Crisp D5 top note for musical resolution
  addWoodTone(buf, rng, {
    start: 0.398,
    dur: 0.31,
    freq: NOTE.D5,
    amp: 0.56,
    decay: 0.088,
    pitchDrop: 0.045,
    pitchDecay: 0.006,
    triMix: 0.12,
    modeRatio: 3.0,
    modeAmp: 0.10,
    modeDecayRatio: 0.22,
    malletAmp: 0,
    attackMs: 0.8,
  });
  // Gentle D3 desk/table weight
  addWoodTone(buf, rng, {
    start: 0.398,
    dur: 0.18,
    freq: NOTE.D3,
    amp: 0.36,
    decay: 0.044,
    pitchDrop: 0.09,
    pitchDecay: 0.007,
    triMix: 0.06,
    modeRatio: 2.0,
    modeAmp: 0.04,
    malletAmp: 0,
    attackMs: 0.9,
  });

  filterInPlace(buf, "hp", 70, 0.7);
  filterInPlace(buf, "lp", 5800, 0.7);
  applyPixelDust(buf, 0.07, 3, 1536, 5000);

  return finalize(buf, { targetPeakDb: -6.8, fadeInMs: 0.5, fadeOutMs: 36 });
}

// 7. done (<= 0.6 s): warm two-note little wooden xylophone (A4 -> D5)
function buildDone() {
  const rng = createRng(0x50494707);
  const buf = makeBuf(0.58);

  // Note 1: A4 (gentle lead-in)
  addWoodTone(buf, rng, {
    start: 0.001,
    dur: 0.32,
    freq: NOTE.A4,
    amp: 0.56,
    decay: 0.085,
    pitchDrop: 0.028,
    pitchDecay: 0.005,
    triMix: 0.10,
    modeRatio: 3.0, // wooden xylophone odd harmonic
    modeAmp: 0.13,
    modeDecayRatio: 0.19,
    mode2Ratio: 4.0, // subtle marimba bar sheen
    mode2Amp: 0.06,
    mode2DecayRatio: 0.12,
    malletAmp: 0.14,
    malletHz: 2450,
    malletDur: 0.0038,
    attackMs: 0.9,
  });

  // Note 2: D5 (warm tonic resolution, slightly stronger & lingering)
  addWoodTone(buf, rng, {
    start: 0.155,
    dur: 0.41,
    freq: NOTE.D5,
    amp: 0.68,
    decay: 0.125,
    pitchDrop: 0.024,
    pitchDecay: 0.005,
    triMix: 0.09,
    modeRatio: 3.0,
    modeAmp: 0.11,
    modeDecayRatio: 0.18,
    mode2Ratio: 4.0,
    mode2Amp: 0.05,
    mode2DecayRatio: 0.11,
    malletAmp: 0.16,
    malletHz: 2700,
    malletDur: 0.0038,
    attackMs: 0.9,
  });

  // Faint supportive D4 body underneath note 2 for extra warmth on repeat plays
  addWoodTone(buf, rng, {
    start: 0.155,
    dur: 0.28,
    freq: NOTE.D4,
    amp: 0.13,
    decay: 0.080,
    pitchDrop: 0.018,
    triMix: 0.05,
    modeRatio: 2.0,
    modeAmp: 0.04,
    malletAmp: 0,
    attackMs: 1.5,
  });

  filterInPlace(buf, "hp", 80, 0.7);
  filterInPlace(buf, "lp", 5600, 0.7);
  applyPixelDust(buf, 0.06, 3, 2048, 4800);

  return finalize(buf, { targetPeakDb: -8.0, fadeInMs: 0.6, fadeOutMs: 40 });
}

// ---------------------------------------------------------------------------
// Generate all files
// ---------------------------------------------------------------------------

const SOUNDS = [
  ["flap", buildFlap],
  ["key", buildKey],
  ["send", buildSend],
  ["pick", buildPick],
  ["drop", buildDrop],
  ["join", buildJoin],
  ["done", buildDone],
];

mkdirSync(OUT_DIR, { recursive: true });

for (const [name, builder] of SOUNDS) {
  const samples = builder();
  const outPath = join(OUT_DIR, `${name}.wav`);
  writeWav(outPath, samples);
  console.log(`wrote src/assets/sfx/${name}.wav (${(samples.length / SR).toFixed(3)} s)`);
}
