/**
 * Local Audio / Video File Analyzer & Karaoke Vocal-Cut Playback Controller.
 * Fixes from Adversarial Review:
 *  - [H-8] Removes .slice(0) memory doubling, enforces safe file size cap for PCM decode,
 *          supports AbortSignal cancellation, and suspends/resumes MediaVocalCutGraph cleanly
 *  - [M-3] Applies vocal-band pre-filter (~110-1100Hz) before YIN extraction
 *  - [M-4] Removes unescaped rubyHtml property from parseLrc()
 */

import { extractPolyphonicMelodyNotes } from './spectralPitch.js';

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
 * Decode uploaded audio/video file and extract dense polyphonic vocal melody pitch bars
 * (stereo center-channel isolation + spectral whitening + harmonic salience + Viterbi tracking).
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
    const channels = audioBuffer.numberOfChannels;
    const left = audioBuffer.getChannelData(0);
    const right = channels > 1 ? audioBuffer.getChannelData(1) : left;

    const result = await extractPolyphonicMelodyNotes({
      left,
      right,
      sampleRate,
      onProgress,
      signal,
    });

    if (onProgress) onProgress(100);
    return result;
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
