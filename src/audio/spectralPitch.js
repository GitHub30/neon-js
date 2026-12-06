/**
 * Fast Radix-2 FFT & Harmonic Salience Vocal Melody Pitch Extractor.
 *
 * Why this exists alongside time-domain YIN:
 *  - YIN is ideal for solo singing voices (sub-cent f0 precision), but breaks down on
 *    polyphonic mixes (uploaded MP3/MP4 songs with drums/bass/guitars, or a phone mic
 *    picking up YouTube speakers + singing simultaneously).
 *  - Spectral local-baseline whitening removes broadband percussion & room noise.
 *  - Stereo center-channel isolation (|Mid| - 0.75 * |Side|) separates center-panned
 *    lead vocals / guide melodies from wide-panned guitars, synths, and reverb.
 *  - Subharmonic-penalized harmonic summation + Viterbi continuity tracking locks onto
 *    the true vocal register instead of low intro bass notes.
 */

const fftTableCache = new Map();
const hannCache = new Map();

function getFftTables(n) {
  let entry = fftTableCache.get(n);
  if (entry) return entry;

  const bits = Math.round(Math.log2(n));
  if ((1 << bits) !== n) {
    throw new Error(`FFT size must be a power of 2 (got ${n})`);
  }

  const bitRev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let x = i;
    let rev = 0;
    for (let b = 0; b < bits; b++) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = rev;
  }

  const half = n >> 1;
  const cos = new Float32Array(half);
  const sin = new Float32Array(half);
  for (let i = 0; i < half; i++) {
    const angle = (-2 * Math.PI * i) / n;
    cos[i] = Math.cos(angle);
    sin[i] = Math.sin(angle);
  }

  entry = { bitRev, cos, sin };
  fftTableCache.set(n, entry);
  return entry;
}

export function getHannWindow(n) {
  let win = hannCache.get(n);
  if (win) return win;
  win = new Float32Array(n);
  const denom = Math.max(1, n - 1);
  for (let i = 0; i < n; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / denom));
  }
  hannCache.set(n, win);
  return win;
}

/**
 * In-place iterative Cooley-Tukey Radix-2 FFT.
 */
export function fftRadix2(re, im) {
  const n = re.length;
  const { bitRev, cos, sin } = getFftTables(n);

  for (let i = 0; i < n; i++) {
    const j = bitRev[i];
    if (j > i) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let i = 0; i < n; i += size) {
      for (let j = 0; j < half; j++) {
        const twIdx = j * step;
        const wr = cos[twIdx];
        const wi = sin[twIdx];
        const k = i + j + half;
        const xr = re[k] * wr - im[k] * wi;
        const xi = re[k] * wi + im[k] * wr;
        re[k] = re[i + j] - xr;
        im[k] = im[i + j] - xi;
        re[i + j] += xr;
        im[i + j] += xi;
      }
    }
  }
}

const HARMONIC_WEIGHTS = [1.0, 0.78, 0.54, 0.34, 0.20];

/**
 * Extract dominant melody pitch candidates from a linear magnitude spectrum using
 * O(N) local-baseline whitening and subharmonic-guarded harmonic summation.
 */
export function computeSpectralPitchCandidates(mag, sampleRate, fftSize, opts = {}) {
  const minMidi = opts.minMidi ?? 48; // C3 (130.8 Hz)
  const maxMidi = opts.maxMidi ?? 84; // C6 (1046.5 Hz)
  const stepMidi = opts.stepMidi ?? 1.0;
  const minPeakRatio = opts.minPeakRatio ?? 2.1;
  const minLocalSnr = opts.minLocalSnr ?? 5.2;
  const minHarmonicSnr = opts.minHarmonicSnr ?? 0;
  const useMedianFloor = Boolean(opts.useMedianFloor);
  const centerPriorMidi = opts.centerPriorMidi ?? 68; // G#4 (balanced pop/vocaloid range)
  const topK = opts.topK ?? 3;
  const halfBins = Math.min(mag.length - 1, fftSize >> 1);
  const binHz = sampleRate / fftSize;

  if (!Number.isFinite(binHz) || binHz <= 0 || halfBins < 16) {
    return { best: null, candidates: [], peakRatio: 0, maxLocalSnr: 0 };
  }

  const lowHz = 440 * Math.pow(2, (minMidi - 2 - 69) / 12);
  const highHz = Math.min(sampleRate * 0.45, 440 * Math.pow(2, (maxMidi - 69) / 12) * 5.2);
  const minBin = Math.max(2, Math.floor(lowHz / binHz));
  const maxBin = Math.min(halfBins - 2, Math.ceil(highHz / binHz));
  if (maxBin <= minBin + 4) {
    return { best: null, candidates: [], peakRatio: 0, maxLocalSnr: 0 };
  }

  const excess = opts._excess && opts._excess.length >= halfBins + 1
    ? opts._excess
    : new Float32Array(halfBins + 1);
  const snrArr = useMedianFloor
    ? (opts._snr && opts._snr.length >= halfBins + 1 ? opts._snr : new Float32Array(halfBins + 1))
    : null;
  let totalExcess = 0;
  let maxLocalSnr = 0;

  if (useMedianFloor) {
    // Strided 45th-percentile local noise floor (excludes ±2 Blackman mainlobe & ignores neighboring chord harmonics!)
    const sb = opts._medBuf || new Float32Array(16);
    for (let k = minBin; k <= maxBin; k++) {
      let len = 0;
      for (let d = 3; d <= 17; d += 2) {
        if (k - d >= 2) sb[len++] = mag[k - d];
        if (k + d <= halfBins) sb[len++] = mag[k + d];
      }
      for (let i = 1; i < len; i++) {
        const v = sb[i];
        let j = i - 1;
        while (j >= 0 && sb[j] > v) {
          sb[j + 1] = sb[j];
          j -= 1;
        }
        sb[j + 1] = v;
      }
      const fl = len > 0 ? sb[Math.floor(len * 0.45)] : 0;
      const snr = fl > 1e-10 ? Math.min(25, mag[k] / fl) : 0;
      snrArr[k] = snr;
      if (snr > maxLocalSnr) maxLocalSnr = snr;
      const raw = mag[k] - fl * 1.35;
      const val = raw > 0 ? Math.sqrt(raw) : 0;
      excess[k] = val;
      totalExcess += val;
    }
  } else {
    // O(N) prefix-sum local baseline whitening (excluding ±2 Hann mainlobe bins around k)
    const winRadius = Math.max(6, Math.min(14, Math.round(100 / binHz)));
    const startP = Math.max(0, minBin - winRadius);
    const endP = Math.min(halfBins, maxBin + winRadius);
    const lenP = endP - startP + 1;
    const prefix = opts._prefix && opts._prefix.length >= lenP + 1
      ? opts._prefix
      : new Float32Array(lenP + 1);
    prefix[0] = 0;
    for (let i = 0; i < lenP; i++) {
      const v = mag[startP + i];
      prefix[i + 1] = prefix[i] + (Number.isFinite(v) && v > 0 ? v : 0);
    }

    const guard = 2;
    for (let k = minBin; k <= maxBin; k++) {
      const lo = Math.max(startP, k - winRadius) - startP;
      const hi = Math.min(endP, k + winRadius) - startP;
      const gLo = Math.max(startP, k - guard) - startP;
      const gHi = Math.min(endP, k + guard) - startP;
      const outerSum = (prefix[hi + 1] - prefix[lo]) - (prefix[gHi + 1] - prefix[gLo]);
      const outerCount = (hi - lo + 1) - (gHi - gLo + 1);
      const localAvg = outerCount > 0 ? outerSum / outerCount : 0;
      const snr = localAvg > 1e-10 ? mag[k] / localAvg : 0;
      if (snr > maxLocalSnr) maxLocalSnr = snr;

      const raw = mag[k] - localAvg * 1.35;
      const val = raw > 0 ? Math.sqrt(raw) : 0;
      excess[k] = val;
      totalExcess += val;
    }
  }

  if (totalExcess <= 1e-6 || (!useMedianFloor && maxLocalSnr < minLocalSnr)) {
    return { best: null, candidates: [], peakRatio: 0, maxLocalSnr };
  }

  const count = Math.floor((maxMidi - minMidi) / stepMidi) + 1;
  const scores = new Float32Array(count);
  let scoreSum = 0;
  let bestIdx = -1;
  let bestScore = 0;
  let bestHarmSnr = 0;

  for (let idx = 0; idx < count; idx++) {
    const midi = minMidi + idx * stepMidi;
    const f0 = 440 * Math.pow(2, (midi - 69) / 12);
    let s = 0;
    let hSnr = 0;
    let h1 = 0;
    let h2 = 0;

    for (let h = 0; h < HARMONIC_WEIGHTS.length; h++) {
      const freq = f0 * (h + 1);
      const exactBin = freq / binHz;
      const b = Math.round(exactBin);
      if (b < minBin || b > maxBin) break;

      let peak = excess[b];
      if (b - 1 >= minBin) {
        const left = excess[b - 1] * 0.86;
        if (left > peak) peak = left;
      }
      if (b + 1 <= maxBin) {
        const right = excess[b + 1] * 0.86;
        if (right > peak) peak = right;
      }

      if (snrArr && h < 3) {
        let spk = snrArr[b];
        if (b - 1 >= minBin && snrArr[b - 1] > spk) spk = snrArr[b - 1];
        if (b + 1 <= maxBin && snrArr[b + 1] > spk) spk = snrArr[b + 1];
        hSnr += Math.max(0, spk - 1.4) * (h === 0 ? 1.0 : h === 1 ? 0.75 : 0.5);
      }

      if (h === 0) h1 = peak;
      else if (h === 1) h2 = peak;
      s += peak * HARMONIC_WEIGHTS[h];
    }

    // Penalize missing-fundamental subharmonics so C5 isn't misread as C4
    if (h1 <= 1e-7) {
      s *= 0.25;
    } else if (h2 > 0 && h1 < h2 * 0.14) {
      s *= 0.42;
    }

    // Gentle melody register preference (keeps lead vocals above bass accompaniment)
    const regDist = Math.min(1, Math.abs(midi - centerPriorMidi) / 26);
    s *= 1.0 - 0.18 * regDist;

    scores[idx] = s;
    scoreSum += s;
    if (s > bestScore) {
      bestScore = s;
      bestIdx = idx;
      bestHarmSnr = hSnr;
    }
  }

  const meanScore = scoreSum / Math.max(1, count);
  const peakRatio = meanScore > 1e-9 ? bestScore / meanScore : 0;

  if (bestIdx < 0 || peakRatio < minPeakRatio) {
    return { best: null, candidates: [], peakRatio, maxLocalSnr };
  }
  if (useMedianFloor && minHarmonicSnr > 0 && bestHarmSnr < minHarmonicSnr) {
    return { best: null, candidates: [], peakRatio, maxLocalSnr };
  }

  // Refine best pitch with 3-point parabolic interpolation for smooth cents tracking
  let refinedMidi = minMidi + bestIdx * stepMidi;
  if (bestIdx > 0 && bestIdx < count - 1) {
    const s0 = scores[bestIdx - 1];
    const s1 = scores[bestIdx];
    const s2 = scores[bestIdx + 1];
    const denom = 2 * (2 * s1 - s0 - s2);
    if (denom > 1e-9) {
      const shift = Math.max(-0.5, Math.min(0.5, (s2 - s0) / denom));
      refinedMidi += shift * stepMidi;
    }
  }

  const snrBasis = useMedianFloor ? bestHarmSnr : maxLocalSnr;
  const snrFloor = useMedianFloor ? minHarmonicSnr : minLocalSnr;
  const snrNorm = Math.min(1, Math.max(0, (snrBasis - snrFloor) / 14));
  const confidence = Math.max(0.46, Math.min(0.92, 0.46 + snrNorm * 0.46));
  const best = {
    midi: refinedMidi,
    pitchHz: 440 * Math.pow(2, (refinedMidi - 69) / 12),
    score: bestScore,
    confidence,
  };

  // Pick top-K separated local peaks for offline Viterbi tracking
  const candidates = [];
  if (topK > 1) {
    for (let i = 0; i < count; i++) {
      const sc = scores[i];
      if (sc < bestScore * 0.62) continue;
      const isPeak = (i === 0 || sc >= scores[i - 1]) && (i === count - 1 || sc >= scores[i + 1]);
      if (!isPeak) continue;
      candidates.push({
        midi: Math.round(minMidi + i * stepMidi),
        normScore: sc / bestScore,
        confidence,
      });
    }
    candidates.sort((a, b) => b.normScore - a.normScore);
    if (candidates.length > topK) candidates.length = topK;
  }

  return { best, candidates, peakRatio, maxLocalSnr };
}

/**
 * Convenience wrapper for Web Audio AnalyserNode.getFloatFrequencyData() dB buffers.
 * Uses strided 45th-percentile median floor + multi-harmonic SNR to stay locked on
 * dense Blackman-windowed speaker/reverb karaoke mixes while rejecting room noise.
 */
export function detectPitchFromDbSpectrum(dbBins, magScratch, sampleRate, fftSize, opts = {}) {
  const len = Math.min(dbBins.length, magScratch.length);
  for (let i = 0; i < len; i++) {
    const db = dbBins[i];
    // Clamp below -105 dB to 0 to suppress denormals & floor noise
    magScratch[i] = Number.isFinite(db) && db > -105 ? Math.pow(10, db / 20) : 0;
  }
  const res = computeSpectralPitchCandidates(magScratch, sampleRate, fftSize, {
    minMidi: opts.minMidi ?? 48,
    maxMidi: opts.maxMidi ?? 86,
    stepMidi: opts.stepMidi ?? 0.5,
    minPeakRatio: opts.minPeakRatio ?? 1.85,
    minHarmonicSnr: opts.minHarmonicSnr ?? 5.6,
    useMedianFloor: true,
    centerPriorMidi: opts.centerPriorMidi ?? 70,
    topK: 1,
    _prefix: opts._prefix,
    _excess: opts._excess,
    _snr: opts._snr,
    _medBuf: opts._medBuf,
  });
  return res.best;
}

/**
 * Extract dense quantized JOYSOUND melody pitch bars from raw mono/stereo PCM channels.
 * Pure JS (no AudioContext needed), fast, works on full polyphonic music mixes.
 */
export async function extractPolyphonicMelodyNotes({
  left,
  right = left,
  sampleRate,
  onProgress = null,
  signal = null,
}) {
  const totalSamples = left.length;
  const isStereo = right !== left && right.length === left.length;
  const durationSec = totalSamples / sampleRate;

  // Box-decimate toward ~16 kHz for sharper frequency resolution (7.8-10.7 Hz/bin at N=2048) & 3x speed
  const decim = Math.max(1, Math.min(4, Math.floor(sampleRate / 15000)));
  const effSr = sampleRate / decim;
  const fftSize = 2048;
  const halfBins = fftSize >> 1;
  const hopSec = 0.065;
  const hopSamples = Math.max(decim, Math.floor(sampleRate * hopSec));
  const srcWinSamples = fftSize * decim;

  if (totalSamples < srcWinSamples) {
    return { durationSec: Math.ceil(durationSec), notes: [] };
  }

  const win = getHannWindow(fftSize);
  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  const mag = new Float32Array(halfBins + 1);
  const prefixScratch = new Float32Array(halfBins + 32);
  const excessScratch = new Float32Array(halfBins + 1);

  const totalFrames = Math.floor((totalSamples - srcWinSamples) / hopSamples);
  const frameList = new Array(totalFrames);
  const invDecim = 1 / decim;
  const yieldEvery = 140;

  for (let f = 0; f < totalFrames; f++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const base = f * hopSamples;
    let energySum = 0;

    if (isStereo) {
      // Pack Mid into real part & Side into imaginary part -> 2 real FFTs in 1 pass!
      for (let i = 0; i < fftSize; i++) {
        let sumM = 0;
        let sumS = 0;
        const p = base + i * decim;
        for (let d = 0; d < decim; d++) {
          const l = left[p + d];
          const r = right[p + d];
          sumM += 0.5 * (l + r);
          sumS += 0.5 * (l - r);
        }
        const mVal = sumM * invDecim;
        const sVal = sumS * invDecim;
        energySum += mVal * mVal;
        const w = win[i];
        re[i] = mVal * w;
        im[i] = sVal * w;
      }
    } else {
      for (let i = 0; i < fftSize; i++) {
        let sumM = 0;
        const p = base + i * decim;
        for (let d = 0; d < decim; d++) {
          sumM += left[p + d];
        }
        const mVal = sumM * invDecim;
        energySum += mVal * mVal;
        re[i] = mVal * win[i];
        im[i] = 0;
      }
    }

    const rms = Math.sqrt(energySum / fftSize);
    const t = base / sampleRate;

    if (rms < 0.008) {
      frameList[f] = { t, candidates: [] };
    } else {
      fftRadix2(re, im);

      if (isStereo) {
        let midSum = 0;
        let centerSum = 0;
        mag[0] = 0;
        for (let k = 1; k < halfBins; k++) {
          const nk = fftSize - k;
          const mr = 0.5 * (re[k] + re[nk]);
          const mi = 0.5 * (im[k] - im[nk]);
          const sr = 0.5 * (im[k] + im[nk]);
          const si = 0.5 * (re[nk] - re[k]);
          const mMag = Math.hypot(mr, mi);
          const sMag = Math.hypot(sr, si);
          const cMag = Math.max(0, mMag - 0.72 * sMag);
          mag[k] = cMag;
          midSum += mMag;
          centerSum += cMag;
        }
        mag[halfBins] = 0;

        // If vocal was already phase-cancelled (side-heavy karaoke), blend Mid back in
        if (centerSum < midSum * 0.14) {
          for (let k = 1; k < halfBins; k++) {
            const nk = fftSize - k;
            const mr = 0.5 * (re[k] + re[nk]);
            const mi = 0.5 * (im[k] - im[nk]);
            mag[k] = Math.hypot(mr, mi);
          }
        }
      } else {
        mag[0] = 0;
        for (let k = 1; k < halfBins; k++) {
          mag[k] = Math.hypot(re[k], im[k]);
        }
        mag[halfBins] = 0;
      }

      const res = computeSpectralPitchCandidates(mag, effSr, fftSize, {
        minMidi: 48, // C3
        maxMidi: 86, // D6 (covers Vocaloid/soprano comfortably)
        stepMidi: 1.0,
        minPeakRatio: 2.0,
        minLocalSnr: 5.2,
        centerPriorMidi: 68,
        topK: 3,
        _prefix: prefixScratch,
        _excess: excessScratch,
      });
      frameList[f] = { t, candidates: res.candidates };
    }

    if (f % yieldEvery === 0 && onProgress) {
      onProgress(15 + Math.round((f / Math.max(1, totalFrames)) * 78));
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  // Forward-backward Viterbi continuity tracking across top-K candidates
  const chosenMidi = new Array(totalFrames).fill(null);
  let prevStates = [];
  const backPtrs = new Array(totalFrames);

  for (let f = 0; f < totalFrames; f++) {
    const cands = frameList[f].candidates;
    if (!cands || cands.length === 0) {
      prevStates = [];
      backPtrs[f] = null;
      continue;
    }

    const curStates = [];
    const ptr = new Int8Array(cands.length);
    for (let c = 0; c < cands.length; c++) {
      const midi = cands[c].midi;
      const emit = cands[c].normScore;
      if (prevStates.length === 0) {
        curStates.push({ midi, score: emit });
        ptr[c] = -1;
      } else {
        let bestPrev = 0;
        let bestVal = -Infinity;
        for (let p = 0; p < prevStates.length; p++) {
          const jump = Math.abs(midi - prevStates[p].midi);
          let penalty = jump * 0.025;
          if (jump > 7) penalty += 0.28;
          if (jump === 12) penalty += 0.22; // prevent accidental 1-frame octave jumps
          const val = prevStates[p].score + emit - penalty;
          if (val > bestVal) {
            bestVal = val;
            bestPrev = p;
          }
        }
        curStates.push({ midi, score: bestVal });
        ptr[c] = bestPrev;
      }
    }
    prevStates = curStates;
    backPtrs[f] = { ptr, states: curStates };
  }

  // Backtrack each contiguous voiced segment
  for (let f = totalFrames - 1; f >= 0; f--) {
    const bp = backPtrs[f];
    if (!bp) continue;
    let bestIdx = 0;
    for (let i = 1; i < bp.states.length; i++) {
      if (bp.states[i].score > bp.states[bestIdx].score) bestIdx = i;
    }
    let cur = f;
    let stateIdx = bestIdx;
    while (cur >= 0 && backPtrs[cur] && stateIdx >= 0) {
      chosenMidi[cur] = backPtrs[cur].states[stateIdx].midi;
      stateIdx = backPtrs[cur].ptr[stateIdx];
      cur -= 1;
    }
    f = cur + 1;
  }

  // Fill isolated 1-frame silence dropouts between identical/neighbor notes
  for (let i = 1; i < totalFrames - 1; i++) {
    if (chosenMidi[i] === null && chosenMidi[i - 1] !== null && chosenMidi[i + 1] !== null) {
      if (Math.abs(chosenMidi[i - 1] - chosenMidi[i + 1]) <= 1) {
        chosenMidi[i] = chosenMidi[i - 1];
      }
    }
  }

  // Median-of-3 smoothing to eliminate single-frame transient glitches
  const smoothed = chosenMidi.slice();
  for (let i = 1; i < totalFrames - 1; i++) {
    const a = chosenMidi[i - 1];
    const b = chosenMidi[i];
    const c = chosenMidi[i + 1];
    if (a !== null && b !== null && c !== null) {
      const arr = [a, b, c].sort((x, y) => x - y);
      smoothed[i] = arr[1];
    }
  }

  // Segment into JOYSOUND horizontal pitch bars & merge adjacent same-MIDI bars within 0.14s
  const notes = [];
  let current = null;
  const flushCurrent = () => {
    if (!current) return;
    const dur = current.end - current.start;
    if (dur >= 0.11) {
      const prev = notes[notes.length - 1];
      if (prev && prev.midi === current.midi && (current.start - prev.end) <= 0.14) {
        prev.end = Number(current.end.toFixed(3));
        prev.duration = Number((prev.end - prev.start).toFixed(3));
      } else {
        notes.push({
          start: Number(current.start.toFixed(3)),
          end: Number(current.end.toFixed(3)),
          duration: Number(dur.toFixed(3)),
          midi: current.midi,
          text: '',
        });
      }
    }
    current = null;
  };

  for (let i = 0; i < totalFrames; i++) {
    const midi = smoothed[i];
    const t = frameList[i].t;
    if (midi !== null) {
      if (current && current.midi === midi) {
        current.end = t + hopSec;
      } else {
        flushCurrent();
        current = { start: t, end: t + hopSec, midi };
      }
    } else {
      flushCurrent();
    }
  }
  flushCurrent();

  return {
    durationSec: Math.ceil(durationSec),
    notes,
  };
}
