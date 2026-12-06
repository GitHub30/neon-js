/**
 * Local Audio / Video File Analyzer & Karaoke Vocal-Cut Playback Controller.
 * Fixes from Adversarial Review:
 *  - [H-8] Removes .slice(0) memory doubling, enforces safe file size cap for PCM decode,
 *          supports AbortSignal cancellation, and suspends/resumes MediaVocalCutGraph cleanly
 *  - [M-3] Applies vocal-band pre-filter (~110-1100Hz) before YIN extraction
 *  - [M-4] Removes unescaped rubyHtml property from parseLrc()
 */

import { detectPitchYIN, hzToMidi } from './pitchDetector.js';

const MAX_PCM_DECODE_BYTES = 120 * 1024 * 1024; // 120 MB safety guard for mobile RAM

export function parseLrc(text) {
  const lines = [];
  const rawLines = String(text || '').split(/\r?\n/);
  const tagRe = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;

  for (const raw of rawLines) {
    const matches = [...raw.matchAll(tagRe)];
    if (matches.length === 0) continue;
    const lyricText = raw.replace(tagRe, '').trim();
    if (!lyricText) continue;

    for (const m of matches) {
      const min = parseInt(m[1], 10);
      const sec = parseInt(m[2], 10);
      const fracStr = m[3] || '0';
      const frac = parseInt(fracStr.padEnd(3, '0').slice(0, 3), 10) / 1000;
      lines.push({ start: Number((min * 60 + sec + frac).toFixed(3)), text: lyricText });
    }
  }

  lines.sort((a, b) => a.start - b.start);
  return lines.map((line, i) => ({
    start: line.start,
    end: lines[i + 1] ? Math.max(line.start + 0.8, lines[i + 1].start - 0.05) : line.start + 4.5,
    text: line.text,
  }));
}

/**
 * Decode uploaded audio/video file and extract quantized MIDI melody pitch bars.
 */
export async function analyzeUploadedMedia(file, onProgress, signal) {
  if (file.size > MAX_PCM_DECODE_BYTES) {
    throw new Error('FILE_TOO_LARGE_FOR_PCM');
  }

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    const arrayBuffer = await file.arrayBuffer();
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (onProgress) onProgress(15);

    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    const sampleRate = audioBuffer.sampleRate;
    const durationSec = audioBuffer.duration;
    const channels = audioBuffer.numberOfChannels;

    const left = audioBuffer.getChannelData(0);
    const right = channels > 1 ? audioBuffer.getChannelData(1) : left;
    const totalSamples = audioBuffer.length;

    const hopSec = 0.06;
    const hopSamples = Math.floor(sampleRate * hopSec);
    const winSize = 2048;
    const monoFrame = new Float32Array(winSize);
    const rawPitches = [];

    // Lightweight 1-pole vocal bandpass coefficients (~115 Hz HPF, ~1100 Hz LPF)
    const hpAlpha = Math.exp((-2 * Math.PI * 115) / sampleRate);
    const lpAlpha = 1 - Math.exp((-2 * Math.PI * 1100) / sampleRate);

    const totalFrames = Math.floor((totalSamples - winSize) / hopSamples);
    const chunkFrames = 80;

    for (let f = 0; f < totalFrames; f++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const offset = f * hopSamples;
      let hpPrevIn = 0;
      let hpPrevOut = 0;
      let lpPrevOut = 0;

      for (let i = 0; i < winSize; i++) {
        const x = 0.5 * (left[offset + i] + right[offset + i]);
        const hp = hpAlpha * (hpPrevOut + x - hpPrevIn);
        hpPrevIn = x;
        hpPrevOut = hp;
        lpPrevOut += lpAlpha * (hp - lpPrevOut);
        monoFrame[i] = lpPrevOut;
      }

      const res = detectPitchYIN(monoFrame, sampleRate, {
        rmsThreshold: 0.015,
        yinThreshold: 0.16,
        minHz: 110,
        maxHz: 950,
      });

      const t = offset / sampleRate;
      const midi = res.pitchHz && res.confidence >= 0.52 ? Math.round(hzToMidi(res.pitchHz)) : null;
      rawPitches.push({ t, midi });

      if (f % chunkFrames === 0) {
        if (onProgress) onProgress(15 + Math.round((f / Math.max(1, totalFrames)) * 78));
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    // Median smoothing (window=3)
    const smoothed = rawPitches.map((p, idx) => {
      if (p.midi === null) return p;
      const prev = rawPitches[idx - 1]?.midi;
      const next = rawPitches[idx + 1]?.midi;
      if (prev != null && next != null) {
        const arr = [prev, p.midi, next].sort((a, b) => a - b);
        return { t: p.t, midi: arr[1] };
      }
      return p;
    });

    const notes = [];
    let current = null;
    for (const frame of smoothed) {
      if (frame.midi !== null) {
        if (current && frame.midi === current.midi) {
          current.end = frame.t + hopSec;
        } else {
          if (current && current.end - current.start >= 0.14) {
            current.duration = Number((current.end - current.start).toFixed(3));
            notes.push(current);
          }
          current = {
            start: Number(frame.t.toFixed(3)),
            end: Number((frame.t + hopSec).toFixed(3)),
            midi: frame.midi,
            text: '',
          };
        }
      } else if (current) {
        if (current.end - current.start >= 0.14) {
          current.duration = Number((current.end - current.start).toFixed(3));
          notes.push(current);
        }
        current = null;
      }
    }
    if (current && current.end - current.start >= 0.14) {
      current.duration = Number((current.end - current.start).toFixed(3));
      notes.push(current);
    }

    if (onProgress) onProgress(100);
    return {
      durationSec: Math.ceil(durationSec),
      notes,
    };
  } finally {
    await ctx.close().catch(() => {});
  }
}

/**
 * Persistent Web Audio stereo vocal-cut graph attached once per <video> element lifetime.
 */
export class MediaVocalCutGraph {
  constructor(mediaEl) {
    this.mediaEl = mediaEl;
    this.audioCtx = null;
    this.dryGain = null;
    this.wetGain = null;
    this.vocalCutEnabled = false;
  }

  ensureConnected() {
    if (this.audioCtx || !this.mediaEl) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    const src = ctx.createMediaElementSource(this.mediaEl);

    const dryGain = ctx.createGain();
    dryGain.gain.value = 1;
    src.connect(dryGain);
    dryGain.connect(ctx.destination);

    const splitter = ctx.createChannelSplitter(2);
    const invertR = ctx.createGain();
    invertR.gain.value = -1;
    const diffBus = ctx.createGain();
    diffBus.gain.value = 0.85;
    const bassFilter = ctx.createBiquadFilter();
    bassFilter.type = 'lowpass';
    bassFilter.frequency.value = 170;
    const bassGain = ctx.createGain();
    bassGain.gain.value = 0.7;
    const wetGain = ctx.createGain();
    wetGain.gain.value = 0;

    src.connect(splitter);
    splitter.connect(diffBus, 0);
    splitter.connect(invertR, 1);
    invertR.connect(diffBus);
    diffBus.connect(wetGain);

    src.connect(bassFilter);
    bassFilter.connect(bassGain);
    bassGain.connect(wetGain);
    wetGain.connect(ctx.destination);

    this.audioCtx = ctx;
    this.dryGain = dryGain;
    this.wetGain = wetGain;
  }

  setVocalCut(enabled) {
    this.vocalCutEnabled = Boolean(enabled);
    if (!this.audioCtx && !enabled) return;
    this.ensureConnected();
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    const now = this.audioCtx.currentTime;
    this.dryGain.gain.setTargetAtTime(enabled ? 0 : 1, now, 0.04);
    this.wetGain.gain.setTargetAtTime(enabled ? 1 : 0, now, 0.04);
  }

  resume() {
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
  }

  suspend() {
    if (this.audioCtx && this.audioCtx.state === 'running') {
      this.audioCtx.suspend().catch(() => {});
    }
  }
}
