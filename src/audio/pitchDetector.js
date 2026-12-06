/**
 * YIN Fundamental Frequency (f0) Detector for Human Singing Voice (80 Hz - 1100 Hz)
 * Reference: de Cheveigné & Kawahara (2002), JASA
 * Zero dependencies, runs cleanly at 60fps in Web Audio API.
 */

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function hzToMidi(hz) {
  if (!Number.isFinite(hz) || hz <= 0) return null;
  return 69 + 12 * Math.log2(hz / 440);
}

export function midiToHz(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function midiToNoteName(midi) {
  if (midi == null || !Number.isFinite(midi)) return '--';
  const rounded = Math.round(midi);
  const name = NOTE_NAMES[((rounded % 12) + 12) % 12];
  const octave = Math.floor(rounded / 12) - 1;
  return `${name}${octave}`;
}

/**
 * Octave-tolerant semitone difference in [-6, 6] using O(1) modular arithmetic.
 * Safe against non-finite inputs (never loops).
 */
export function octaveAlignedDiff(sungMidi, targetMidi) {
  if (!Number.isFinite(sungMidi) || !Number.isFinite(targetMidi)) return 0;
  let diff = ((sungMidi - targetMidi) % 12 + 18) % 12 - 6;
  if (diff === -6 && sungMidi > targetMidi) diff = 6;
  return diff;
}

/**
 * Compute Root Mean Square amplitude of a Float32 PCM buffer.
 */
export function computeRms(buffer) {
  if (!buffer || buffer.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < buffer.length; i++) {
    const v = buffer[i];
    if (!Number.isFinite(v)) return 0;
    sum += v * v;
  }
  return Math.sqrt(sum / buffer.length);
}

/**
 * Detect fundamental pitch in Hz using the YIN algorithm.
 */
export function detectPitchYIN(buffer, sampleRate, opts = {}) {
  const rmsThreshold = opts.rmsThreshold ?? 0.012;
  const yinThreshold = opts.yinThreshold ?? 0.14;
  const maxCmndf = opts.maxCmndf ?? 0.28;
  const minHz = opts.minHz ?? 80;
  const maxHz = opts.maxHz ?? 1100;

  if (!buffer || buffer.length < 64 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return { pitchHz: null, confidence: 0, rms: 0, db: -100 };
  }

  const rms = computeRms(buffer);
  const safeRms = Number.isFinite(rms) ? rms : 0;
  const db = safeRms > 1e-6 ? 20 * Math.log10(safeRms) : -100;

  if (safeRms < rmsThreshold) {
    return { pitchHz: null, confidence: 0, rms: safeRms, db };
  }

  const halfLen = Math.floor(buffer.length / 2);
  const minTau = Math.max(2, Math.floor(sampleRate / maxHz));
  const maxTau = Math.min(halfLen - 1, Math.ceil(sampleRate / minHz));

  if (maxTau <= minTau + 2) {
    return { pitchHz: null, confidence: 0, rms, db };
  }

  const cmndf = new Float32Array(maxTau + 1);
  cmndf[0] = 1;
  let runningSum = 0;
  const windowSize = Math.min(halfLen, 1024);

  for (let tau = 1; tau <= maxTau; tau++) {
    let diffSum = 0;
    for (let i = 0; i < windowSize; i++) {
      const delta = buffer[i] - buffer[i + tau];
      diffSum += delta * delta;
    }
    runningSum += diffSum;
    cmndf[tau] = runningSum > 0 ? (diffSum * tau) / runningSum : 1;
  }

  let bestTau = -1;
  for (let tau = minTau; tau <= maxTau; tau++) {
    if (cmndf[tau] < yinThreshold) {
      while (tau + 1 <= maxTau && cmndf[tau + 1] < cmndf[tau]) {
        tau++;
      }
      bestTau = tau;
      break;
    }
  }

  if (bestTau === -1) {
    let minVal = 1;
    for (let tau = minTau; tau <= maxTau; tau++) {
      if (cmndf[tau] < minVal) {
        minVal = cmndf[tau];
        bestTau = tau;
      }
    }
    if (minVal > maxCmndf || bestTau === -1) {
      return { pitchHz: null, confidence: Math.max(0, 1 - minVal), rms: safeRms, db };
    }
  }

  // Convex parabolic interpolation clamped to [-0.5, +0.5]
  let betterTau = bestTau;
  if (bestTau > minTau && bestTau < maxTau) {
    const s0 = cmndf[bestTau - 1];
    const s1 = cmndf[bestTau];
    const s2 = cmndf[bestTau + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (denom < -1e-9) {
      const shift = Math.max(-0.5, Math.min(0.5, (s0 - s2) / denom));
      betterTau = bestTau + shift;
    }
  }

  const pitchHz = sampleRate / betterTau;
  const confidence = Math.max(0, Math.min(1, 1 - cmndf[bestTau]));

  if (!Number.isFinite(pitchHz) || pitchHz < minHz || pitchHz > maxHz) {
    return { pitchHz: null, confidence: 0, rms, db };
  }

  return { pitchHz, confidence, rms, db };
}
