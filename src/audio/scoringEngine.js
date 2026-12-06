/**
 * JOYSOUND 分析採点AI+ Style Real-Time Vocal Scoring Engine
 *
 * Includes:
 *  - Krumhansl-Kessler 24-Key Auto Key Estimator (`auto` default for YouTube!) so songs in
 *    any key (e.g. E Major / C# Minor like "God knows...") are accurately scored in green/gold
 *  - Real-time Adaptive Pitch Bar segmentation (`adaptiveBars` + `currentAdaptiveBar`) so
 *    YouTube videos always render crisp JOYSOUND-style horizontal pitch bars
 *  - Shared D1 Pitch Map loading (`loadGuideNotes`) & export (`exportCapturedNotes`)
 *  - Framerate-independent Vibrato 3x3 Matrix, Shakuri, Kobushi, Rhythm Groove & AI Bonus
 */

import { hzToMidi, octaveAlignedDiff } from './pitchDetector.js';

export const SCALES = {
  auto: null, // Dynamic Krumhansl-Kessler 24-key detection
  c_major: [0, 2, 4, 5, 7, 9, 11],
  g_major: [0, 2, 4, 6, 7, 9, 11],
  f_major: [0, 2, 4, 5, 7, 9, 10],
  d_major: [1, 2, 4, 6, 7, 9, 11],
  pentatonic: [0, 2, 4, 7, 9],
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
};

const PC_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MAJOR_INTERVALS = [0, 2, 4, 5, 7, 9, 11];
const MINOR_INTERVALS = [0, 2, 3, 5, 7, 8, 10];
// Krumhansl-Kessler key-finding weights
const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function estimateKeyFromHistogram(hist) {
  let bestScore = -Infinity;
  let bestRoot = 0;
  let bestMode = 'major';
  for (let root = 0; root < 12; root++) {
    let majScore = 0;
    let minScore = 0;
    for (let i = 0; i < 12; i++) {
      const w = hist[(root + i) % 12];
      majScore += w * KK_MAJOR[i];
      minScore += w * KK_MINOR[i];
    }
    if (majScore > bestScore) {
      bestScore = majScore;
      bestRoot = root;
      bestMode = 'major';
    }
    if (minScore > bestScore) {
      bestScore = minScore;
      bestRoot = root;
      bestMode = 'minor';
    }
  }
  const intervals = bestMode === 'major' ? MAJOR_INTERVALS : MINOR_INTERVALS;
  const pcs = intervals.map((iv) => (bestRoot + iv) % 12);
  const label = `${PC_NAMES[bestRoot]} ${bestMode === 'major' ? 'Maj' : 'Min'}`;
  return { root: bestRoot, mode: bestMode, pcs, label };
}

function nearestPitchInSet(midi, pcs) {
  const baseOct = Math.floor(midi / 12) * 12;
  let best = Math.round(midi);
  let bestDist = Infinity;
  for (let octShift = -12; octShift <= 12; octShift += 12) {
    for (const pc of pcs) {
      const candidate = baseOct + octShift + pc;
      const d = Math.abs(midi - candidate);
      if (d < bestDist) {
        bestDist = d;
        best = candidate;
      }
    }
  }
  return best;
}

export class KaraokeScoringEngine {
  constructor(song, options = {}) {
    this.song = song;
    this.notes = Array.isArray(song?.notes) ? song.notes : [];
    this.durationSec = Math.max(10, song?.durationSec || 180);
    this.keyShift = options.keyShift || 0;
    this.adaptiveScale = options.adaptiveScale || 'auto';
    this.hasGuideNotes = this.notes.length > 0;
    this.reset();
  }

  /**
   * Attach external/shared pitch map notes (e.g. from Cloudflare D1 pitch_maps) dynamically.
   */
  loadGuideNotes(notes) {
    if (!Array.isArray(notes) || notes.length === 0) return;
    this.notes = notes;
    this.hasGuideNotes = true;
    this.noteStats = this.notes.map((n, idx) => {
      const prevEnd = idx > 0 ? this.notes[idx - 1].end : -10;
      return {
        idx,
        note: n,
        isPhraseStart: idx === 0 || (n.start - prevEnd) >= 0.12,
        hitScoreSum: 0,
        sampleCount: 0,
        firstVoiceTime: null,
      };
    });
  }

  setKeyShift(shift) {
    this.keyShift = Math.max(-6, Math.min(6, Math.round(shift)));
  }

  setAdaptiveScale(scaleKey) {
    if (scaleKey in SCALES) this.adaptiveScale = scaleKey;
  }

  getActiveScalePitchClasses() {
    if (this.adaptiveScale === 'auto') {
      return this.detectedKeyPcs || SCALES.chromatic;
    }
    return SCALES[this.adaptiveScale] || SCALES.chromatic;
  }

  notifyPause() {
    this.recentWindow = [];
    this.prevVoiced = false;
    this.inVibrato = false;
    this.lastFrameTime = null;
    this.finalizeCurrentAdaptiveBar();
  }

  reset() {
    this.frames = [];
    this.trail = [];
    this.events = [];

    // Real-time YouTube adaptive pitch bars & automatic 24-key detection
    this.adaptiveBars = [];
    this.currentAdaptiveBar = null;
    this.pendingBarMidi = null;
    this.pendingBarFrames = 0;
    this.pcHistogram = new Float32Array(12);
    this.pcTotalWeight = 0;
    this.detectedKeyPcs = null;
    this.detectedKeyName = '';
    this.lastKeyEstimateTime = -10;

    this.kobushiCount = 0;
    this.shakuriCount = 0;
    this.vibratoCount = 0;
    this.vibratoTotalSec = 0;
    this.vibratoSamples = [];

    this.lastKobushiTime = -10;
    this.lastShakuriTime = -10;
    this.lastVibratoTime = -10;
    this.inVibrato = false;

    this.segmentCount = 16;
    this.segmentStats = Array.from({ length: this.segmentCount }, () => ({ sum: 0, count: 0 }));

    this.noteStats = this.notes.map((n, idx) => {
      const prevEnd = idx > 0 ? this.notes[idx - 1].end : -10;
      return {
        idx,
        note: n,
        isPhraseStart: idx === 0 || (n.start - prevEnd) >= 0.12,
        hitScoreSum: 0,
        sampleCount: 0,
        firstVoiceTime: null,
      };
    });

    this.rhythmDeltas = [];
    this.voicedDurationSec = 0;
    this.lastFrameTime = null;
    this.recentWindow = [];
    this.activeNoteIdx = -1;
    this.noteEntryTime = -10;
    this.rmsHistory = [];
    this.prevVoiced = false;
    this.voiceOnsetTime = -10;
  }

  finalizeCurrentAdaptiveBar() {
    if (!this.currentAdaptiveBar) return;
    const bar = this.currentAdaptiveBar;
    const dur = bar.end - bar.start;
    if (dur >= 0.045) {
      const prev = this.adaptiveBars[this.adaptiveBars.length - 1];
      // Seamlessly merge adjacent bars of the same MIDI separated by a brief breath/flicker (<= 0.22s)
      if (prev && prev.midi === bar.midi && (bar.start - prev.end) <= 0.22) {
        prev.end = Math.max(prev.end, bar.end);
        prev.duration = Number((prev.end - prev.start).toFixed(3));
        prev.accSum += bar.accSum;
        prev.count += bar.count;
      } else {
        bar.duration = Number(dur.toFixed(3));
        this.adaptiveBars.push(bar);
        if (this.adaptiveBars.length > 1600) {
          this.adaptiveBars.splice(0, this.adaptiveBars.length - 1600);
        }
      }
    }
    this.currentAdaptiveBar = null;
    this.pendingBarMidi = null;
    this.pendingBarFrames = 0;
  }

  updateAdaptiveBar(timeSec, dt, targetMidi, frameAcc) {
    if (this.hasGuideNotes) return;
    const bar = this.currentAdaptiveBar;
    const endAt = Math.max(timeSec + dt, bar ? bar.end + dt * 0.5 : timeSec + 0.04);

    if (!bar) {
      this.currentAdaptiveBar = {
        start: timeSec,
        end: timeSec + Math.max(dt, 0.03),
        duration: Math.max(dt, 0.03),
        midi: targetMidi,
        accSum: frameAcc,
        count: 1,
      };
      this.pendingBarMidi = null;
      this.pendingBarFrames = 0;
      return;
    }

    // Large gap (> 0.35s) -> start fresh bar
    if ((timeSec - bar.end) > 0.35) {
      this.finalizeCurrentAdaptiveBar();
      this.currentAdaptiveBar = {
        start: timeSec,
        end: timeSec + Math.max(dt, 0.03),
        duration: Math.max(dt, 0.03),
        midi: targetMidi,
        accSum: frameAcc,
        count: 1,
      };
      return;
    }

    if (bar.midi === targetMidi) {
      bar.end = Math.max(bar.end, timeSec + dt);
      bar.duration = bar.end - bar.start;
      bar.accSum += frameAcc;
      bar.count += 1;
      this.pendingBarMidi = null;
      this.pendingBarFrames = 0;
      return;
    }

    // 2-frame hysteresis so single-frame vibrato/AEC flickers never shatter a held JOYSOUND pitch bar
    if (this.pendingBarMidi === targetMidi) {
      this.pendingBarFrames += 1;
    } else {
      this.pendingBarMidi = targetMidi;
      this.pendingBarFrames = 1;
    }

    if (this.pendingBarFrames >= 2) {
      this.finalizeCurrentAdaptiveBar();
      this.currentAdaptiveBar = {
        start: Math.max(0, timeSec - dt),
        end: endAt,
        duration: Math.max(dt, endAt - Math.max(0, timeSec - dt)),
        midi: targetMidi,
        accSum: frameAcc,
        count: 1,
      };
    } else {
      // Absorb single-frame glitch into current bar
      bar.end = Math.max(bar.end, timeSec + dt);
      bar.duration = bar.end - bar.start;
      bar.accSum += frameAcc;
      bar.count += 1;
    }
  }

  /**
   * Export captured real-time pitch bars (e.g. for sharing a YouTube pitch map to Cloudflare D1).
   */
  exportCapturedNotes() {
    const all = [...this.adaptiveBars];
    if (this.currentAdaptiveBar && (this.currentAdaptiveBar.end - this.currentAdaptiveBar.start) >= 0.14) {
      all.push({
        ...this.currentAdaptiveBar,
        duration: Number((this.currentAdaptiveBar.end - this.currentAdaptiveBar.start).toFixed(3)),
      });
    }
    return all
      .filter((b) => (b.end - b.start) >= 0.14 && b.midi >= 36 && b.midi <= 96)
      .map((b) => ({
        start: Number(b.start.toFixed(3)),
        end: Number(b.end.toFixed(3)),
        duration: Number((b.end - b.start).toFixed(3)),
        midi: Math.round(b.midi),
      }));
  }

  /**
   * Strict containment first; symmetric rest-gap grace only when between notes.
   */
  findActiveNoteIndex(timeSec) {
    if (!this.hasGuideNotes) return -1;
    for (let i = 0; i < this.notes.length; i++) {
      const n = this.notes[i];
      if (timeSec >= n.start && timeSec < n.end) {
        return i;
      }
      if (n.start > timeSec) break;
    }

    let bestIdx = -1;
    let bestDist = 0.07;
    for (let i = 0; i < this.notes.length; i++) {
      const n = this.notes[i];
      const dist = timeSec < n.start ? (n.start - timeSec) : (timeSec - n.end);
      if (dist >= 0 && dist <= bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
      if (n.start > timeSec + 0.1) break;
    }
    return bestIdx;
  }

  ingestFrame({ timeSec, pitchHz, confidence = 0, rms = 0, db = -100 }) {
    let dt = 0.016;
    if (this.lastFrameTime !== null) {
      const rawDt = timeSec - this.lastFrameTime;
      if (rawDt < -0.15) {
        this.recentWindow = [];
        this.prevVoiced = false;
        this.inVibrato = false;
        this.finalizeCurrentAdaptiveBar();
        this.lastKobushiTime = timeSec - 10;
        this.lastShakuriTime = timeSec - 10;
        this.lastVibratoTime = timeSec - 10;
        this.lastFrameTime = timeSec;
        return { isVoiced: false, sungMidi: null, targetMidi: null, quality: 'silent', techniqueEvent: null };
      }
      dt = Math.max(0.004, Math.min(0.1, rawDt));
    }
    this.lastFrameTime = timeSec;

    const rawMidi = pitchHz && confidence >= 0.36 ? hzToMidi(pitchHz) : null;
    const isVoiced = rawMidi !== null && rms >= 0.0028;

    const noteIdx = this.findActiveNoteIndex(timeSec);
    const activeNote = noteIdx >= 0 ? this.notes[noteIdx] : null;

    if (!isVoiced) {
      this.prevVoiced = false;
      this.inVibrato = false;
      this.activeNoteIdx = noteIdx;
      if (this.currentAdaptiveBar && (timeSec - this.currentAdaptiveBar.end) > 0.32) {
        this.finalizeCurrentAdaptiveBar();
      }
      return {
        isVoiced: false,
        sungMidi: null,
        targetMidi: activeNote ? activeNote.midi + this.keyShift : null,
        quality: 'silent',
        techniqueEvent: null,
      };
    }

    const freshVoiceOnset = !this.prevVoiced;
    if (freshVoiceOnset) {
      this.voiceOnsetTime = timeSec;
    }
    this.prevVoiced = true;
    this.voicedDurationSec += dt;
    if (this.rmsHistory.length < 30000) this.rmsHistory.push(db);

    // Update 12-pitch-class histogram for automatic 24-key detection in YouTube adaptive mode
    if (!this.hasGuideNotes && this.adaptiveScale === 'auto') {
      const roundedPc = ((Math.round(rawMidi) % 12) + 12) % 12;
      const w = dt * Math.min(1, confidence);
      this.pcHistogram[roundedPc] += w;
      this.pcTotalWeight += w;
      if (this.pcTotalWeight >= 1.2 && (timeSec - this.lastKeyEstimateTime) >= 0.8) {
        const est = estimateKeyFromHistogram(this.pcHistogram);
        this.detectedKeyPcs = est.pcs;
        this.detectedKeyName = est.label;
        this.lastKeyEstimateTime = timeSec;
      }
    }

    let targetMidi;
    if (activeNote) {
      targetMidi = activeNote.midi + this.keyShift;
    } else if (!this.hasGuideNotes) {
      targetMidi = nearestPitchInSet(rawMidi, this.getActiveScalePitchClasses());
    } else {
      targetMidi = Math.round(rawMidi);
    }

    const diffSemitones = octaveAlignedDiff(rawMidi, targetMidi);
    const alignedMidi = targetMidi + diffSemitones;
    const absCents = Math.abs(diffSemitones) * 100;

    let frameAcc;
    let quality;
    if (!this.hasGuideNotes) {
      if (absCents <= 18) {
        frameAcc = 1.0;
        quality = 'perfect';
      } else if (absCents <= 36) {
        frameAcc = 0.84 - ((absCents - 18) / 18) * 0.44;
        quality = 'good';
      } else if (absCents <= 52) {
        frameAcc = 0.4 - ((absCents - 36) / 16) * 0.34;
        quality = 'close';
      } else {
        frameAcc = 0.05;
        quality = 'off';
      }
      this.updateAdaptiveBar(timeSec, dt, targetMidi, frameAcc);
    } else if (absCents <= 35) {
      frameAcc = 1.0;
      quality = 'perfect';
    } else if (absCents <= 70) {
      frameAcc = 0.88 - ((absCents - 35) / 35) * 0.18;
      quality = 'good';
    } else if (absCents <= 125) {
      frameAcc = 0.7 - ((absCents - 70) / 55) * 0.36;
      quality = 'close';
    } else {
      frameAcc = Math.max(0.05, 0.34 - ((absCents - 125) / 250) * 0.29);
      quality = 'off';
    }

    const segIdx = Math.min(
      this.segmentCount - 1,
      Math.max(0, Math.floor((timeSec / this.durationSec) * this.segmentCount)),
    );
    this.segmentStats[segIdx].sum += frameAcc;
    this.segmentStats[segIdx].count += 1;

    if (noteIdx >= 0) {
      const ns = this.noteStats[noteIdx];
      ns.hitScoreSum += frameAcc;
      ns.sampleCount += 1;
      if (ns.firstVoiceTime === null && (ns.isPhraseStart || freshVoiceOnset)) {
        ns.firstVoiceTime = timeSec;
        const deltaSec = timeSec - activeNote.start;
        if (Math.abs(deltaSec) <= 0.25) {
          this.rhythmDeltas.push(-deltaSec);
        }
      }
    }

    if (this.frames.length < 30000) {
      this.frames.push({
        t: timeSec,
        midi: alignedMidi,
        rawMidi,
        targetMidi,
        noteIdx,
        diffCents: diffSemitones * 100,
        acc: frameAcc,
        rms,
        db,
        hasTarget: Boolean(activeNote) || !this.hasGuideNotes,
        isLongNote: activeNote
          ? activeNote.duration >= 0.75
          : Boolean(this.currentAdaptiveBar && this.currentAdaptiveBar.duration >= 0.75),
        isOnsetTransition: activeNote ? (timeSec - activeNote.start) < 0.18 : false,
        inVibrato: this.inVibrato,
      });
    }

    this.trail.push({ t: timeSec, midi: alignedMidi, targetMidi, quality, rms });
    if (this.trail.length > 900) {
      this.trail.splice(0, this.trail.length - 900);
    }

    this.recentWindow.push({ t: timeSec, midi: alignedMidi, rawMidi, targetMidi, noteIdx, diffSemitones });
    while (this.recentWindow.length > 0 && timeSec - this.recentWindow[0].t > 0.85) {
      this.recentWindow.shift();
    }

    const isNewNote = noteIdx !== this.activeNoteIdx;
    if (isNewNote) {
      this.noteEntryTime = timeSec;
    }
    const techniqueEvent = this.detectTechniques(timeSec, dt, alignedMidi, targetMidi, noteIdx, isNewNote);
    this.activeNoteIdx = noteIdx;

    return {
      isVoiced: true,
      sungMidi: alignedMidi,
      targetMidi,
      diffCents: diffSemitones * 100,
      quality,
      techniqueEvent,
    };
  }

  detectTechniques(timeSec, dt, alignedMidi, targetMidi, noteIdx, isNewNote) {
    const win = this.recentWindow;
    if (win.length < 6) return null;

    let detectedEvent = null;

    const sameNoteSlice = (maxAgeSec) => win.filter(
      (p) => (timeSec - p.t) <= maxAgeSec && (this.hasGuideNotes ? p.noteIdx === noteIdx : Math.abs(p.targetMidi - targetMidi) <= 1),
    );

    const sinceOnset = timeSec - this.voiceOnsetTime;
    const sinceNoteEntry = timeSec - this.noteEntryTime;
    if ((isNewNote || sinceOnset <= 0.42 || sinceNoteEntry <= 0.42) && timeSec - this.lastShakuriTime > 0.65) {
      const scoopSlice = sameNoteSlice(0.36);
      if (scoopSlice.length >= 5) {
        const first = scoopSlice[0];
        const last = scoopSlice[scoopSlice.length - 1];
        const rise = last.diffSemitones - first.diffSemitones;
        const startedBelow = first.diffSemitones <= -0.8;
        const nearTarget = Math.abs(last.diffSemitones) <= 0.45;
        let risingSteps = 0;
        for (let i = 1; i < scoopSlice.length; i++) {
          if (scoopSlice[i].diffSemitones >= scoopSlice[i - 1].diffSemitones - 0.08) risingSteps++;
        }
        const monotonicRatio = risingSteps / (scoopSlice.length - 1);
        if (startedBelow && rise >= 0.95 && rise <= 4.5 && nearTarget && monotonicRatio >= 0.72) {
          this.shakuriCount += 1;
          this.lastShakuriTime = timeSec;
          detectedEvent = { t: timeSec, midi: alignedMidi, type: 'shakuri' };
          this.events.push(detectedEvent);
        }
      }
    }

    if (!detectedEvent && timeSec - this.lastKobushiTime > 0.75) {
      const kSlice = sameNoteSlice(0.38);
      if (kSlice.length >= 6) {
        const startD = kSlice[0].diffSemitones;
        const endD = kSlice[kSlice.length - 1].diffSemitones;
        let maxDev = 0;
        let peakIdx = 0;
        for (let i = 1; i < kSlice.length - 1; i++) {
          const dev = Math.abs(kSlice[i].diffSemitones - startD);
          if (dev > maxDev) {
            maxDev = dev;
            peakIdx = i;
          }
        }
        const returned = Math.abs(endD - startD) <= 0.5;
        const peakDur = kSlice[kSlice.length - 1].t - kSlice[0].t;
        if (maxDev >= 1.15 && maxDev <= 4.5 && returned && peakIdx > 0 && peakIdx < kSlice.length - 1 && peakDur >= 0.12) {
          this.kobushiCount += 1;
          this.lastKobushiTime = timeSec;
          detectedEvent = { t: timeSec, midi: alignedMidi, type: 'kobushi' };
          this.events.push(detectedEvent);
        }
      }
    }

    const vSlice = win.filter((p) => (timeSec - p.t) <= 0.58);
    if (vSlice.length >= 8) {
      const spanSec = vSlice[vSlice.length - 1].t - vSlice[0].t;
      if (spanSec >= 0.38) {
        let mean = 0;
        for (const p of vSlice) mean += p.rawMidi;
        mean /= vSlice.length;

        const centered = vSlice.map((p) => (p.rawMidi - mean) * 100);
        let minC = Infinity;
        let maxC = -Infinity;
        let zeroCrossings = 0;
        for (let i = 0; i < centered.length; i++) {
          if (centered[i] < minC) minC = centered[i];
          if (centered[i] > maxC) maxC = centered[i];
          if (i > 0 && ((centered[i - 1] < 0 && centered[i] >= 0) || (centered[i - 1] > 0 && centered[i] <= 0))) {
            zeroCrossings++;
          }
        }

        const p2pCents = maxC - minC;
        const estRateHz = zeroCrossings / (2 * spanSec);
        const isVibNow = estRateHz >= 4.2 && estRateHz <= 8.2 && p2pCents >= 28 && p2pCents <= 180;

        if (isVibNow) {
          if (!this.inVibrato && timeSec - this.lastVibratoTime > 0.65) {
            this.inVibrato = true;
            this.vibratoCount += 1;
            this.lastVibratoTime = timeSec;
            this.vibratoSamples.push({ rateHz: estRateHz, depthCents: p2pCents });
            const vibEv = { t: timeSec, midi: alignedMidi, type: 'vibrato' };
            this.events.push(vibEv);
            if (!detectedEvent) detectedEvent = vibEv;
          } else if (this.inVibrato) {
            this.vibratoTotalSec += dt;
            this.vibratoSamples.push({ rateHz: estRateHz, depthCents: p2pCents });
          }
        } else {
          this.inVibrato = false;
        }
      }
    }

    return detectedEvent;
  }

  getLivePhraseGraph() {
    return this.segmentStats.map((seg) => (seg.count > 0 ? Math.round((seg.sum / seg.count) * 100) : null));
  }

  getLivePitchAccuracyPct() {
    if (this.frames.length === 0) return 0;
    let sum = 0;
    for (const f of this.frames) sum += f.acc;
    return Math.round((sum / this.frames.length) * 100);
  }

  classifyVibratoMatrix() {
    if (this.vibratoSamples.length === 0) {
      return { type: 'none', speed: 'standard', depth: 'standard', avgRateHz: 0, avgDepthCents: 0 };
    }
    let rateSum = 0;
    let depthSum = 0;
    for (const s of this.vibratoSamples) {
      rateSum += s.rateHz;
      depthSum += s.depthCents;
    }
    const avgRateHz = rateSum / this.vibratoSamples.length;
    const avgDepthCents = depthSum / this.vibratoSamples.length;

    const speed = avgRateHz >= 6.4 ? 'fast' : avgRateHz <= 5.0 ? 'slow' : 'standard';
    const depth = avgDepthCents >= 95 ? 'deep' : avgDepthCents <= 52 ? 'shallow' : 'standard';
    return {
      type: `${speed}_${depth}`,
      speed,
      depth,
      avgRateHz: Number(avgRateHz.toFixed(1)),
      avgDepthCents: Math.round(avgDepthCents),
    };
  }

  computeFinalResult() {
    this.finalizeCurrentAdaptiveBar();
    const totalFrames = this.frames.length;
    const singingDurationSec = Number(this.voicedDurationSec.toFixed(1));

    if (totalFrames < 10) {
      return {
        totalScore: 0,
        baseScore: 0,
        pitchScore: 0,
        stabilityScore: 0,
        expressionScore: 0,
        longtoneScore: 0,
        techniqueScore: 0,
        aiBonus: 0,
        pitchAccuracyPct: 0,
        kobushiCount: 0,
        shakuriCount: 0,
        vibratoCount: 0,
        vibratoTotalSec: 0,
        vibratoMatrix: { type: 'none', speed: 'standard', depth: 'standard', avgRateHz: 0, avgDepthCents: 0 },
        rhythmOffset: 0,
        phraseGraph: this.getLivePhraseGraph(),
        missedNoteIndices: [],
        capturedNotes: [],
        detectedKeyName: this.detectedKeyName || '',
        singingDurationSec,
        grade: 'C',
      };
    }

    // 1. PITCH ACCURACY (40.000 pts)
    const targetFrames = this.frames.filter((f) => f.hasTarget);
    const pitchPool = targetFrames.length > 5 ? targetFrames : this.frames;
    let accSum = 0;
    for (const f of pitchPool) accSum += f.acc;
    const meanAcc = accSum / pitchPool.length;

    let completionFactor = 1.0;
    if (this.hasGuideNotes) {
      const sungNotes = this.noteStats.filter((n) => n.sampleCount >= 2).length;
      const ratio = sungNotes / Math.max(1, this.noteStats.length);
      completionFactor = 0.55 + 0.45 * Math.min(1, ratio / 0.72);
    }
    const pitchScore = Number(Math.min(40, Math.max(0, meanAcc * 40 * completionFactor)).toFixed(3));

    // 2. STABILITY (30.000 pts)
    let diffSqSum = 0;
    let diffCount = 0;
    for (let i = 1; i < this.frames.length; i++) {
      const prev = this.frames[i - 1];
      const cur = this.frames[i];
      const stepDt = cur.t - prev.t;
      if (stepDt > 0.002 && stepDt < 0.08) {
        const sameSpan = this.hasGuideNotes ? (cur.noteIdx === prev.noteIdx && cur.noteIdx >= 0) : true;
        if (sameSpan) {
          if (this.hasGuideNotes && (cur.inVibrato || cur.isOnsetTransition)) continue;
          const deltaCents = (cur.rawMidi - prev.rawMidi) * 100;
          if (!this.hasGuideNotes && Math.abs(deltaCents) > 160) continue;
          const normDelta = deltaCents * (0.02 / stepDt);
          diffSqSum += normDelta * normDelta;
          diffCount++;
        }
      }
    }
    const jitterRms = diffCount > 5 ? Math.sqrt(diffSqSum / diffCount) : 14;
    const stabilityNorm = Math.max(0.15, Math.min(1, 1 - (Math.max(0, jitterRms - 10) / 55)));
    const stabilityScore = Number(Math.min(30, (stabilityNorm * 0.7 + meanAcc * 0.3) * 30 * completionFactor).toFixed(3));

    // 3. EXPRESSION / DYNAMICS (15.000 pts)
    const sortedDb = [...this.rmsHistory].sort((a, b) => a - b);
    const p15 = sortedDb[Math.floor(sortedDb.length * 0.15)] ?? -40;
    const p90 = sortedDb[Math.floor(sortedDb.length * 0.9)] ?? -20;
    const dynamicRangeDb = Math.max(0, p90 - p15);
    const exprNorm = Math.min(1, Math.max(0.2, dynamicRangeDb / 13));
    const expressionScore = Number(Math.min(15, exprNorm * 15 * (0.7 + 0.3 * completionFactor)).toFixed(3));

    // 4. LONG TONE (10.000 pts)
    const longFrames = this.frames.filter((f) => f.isLongNote);
    let longtoneNorm;
    if (longFrames.length >= 6) {
      let ltSum = 0;
      for (const f of longFrames) ltSum += f.acc;
      longtoneNorm = ltSum / longFrames.length;
    } else {
      longtoneNorm = stabilityNorm * 0.6 + meanAcc * 0.4;
    }
    const longtoneScore = Number(Math.min(10, Math.max(1.0, longtoneNorm * 10 * completionFactor)).toFixed(3));

    // 5. TECHNIQUE (5.000 pts)
    const techPoints = Math.min(2.2, this.vibratoCount * 0.28)
      + Math.min(1.6, this.shakuriCount * 0.22)
      + Math.min(1.2, this.kobushiCount * 0.32);
    const baseTechFloor = Math.min(1.4, meanAcc * 1.4);
    const techniqueScore = Number(Math.min(5, Math.max(baseTechFloor, techPoints + baseTechFloor * 0.45)).toFixed(3));

    const baseScore = Number((pitchScore + stabilityScore + expressionScore + longtoneScore + techniqueScore).toFixed(3));

    // 6. AI SENSITIVITY BONUS (matches Worker deterministic formula)
    const aiSynergy = (expressionScore / 15) * 4.2
      + (techniqueScore / 5) * 3.4
      + (stabilityScore / 30) * 2.4;
    const aiBonus = Number(Math.min(10, Math.max(0, aiSynergy * completionFactor)).toFixed(3));

    const totalScore = Number(Math.min(100, baseScore + aiBonus).toFixed(3));

    let rhythmOffset = 0;
    if (this.rhythmDeltas.length >= 2) {
      const avgDeltaSec = this.rhythmDeltas.reduce((a, b) => a + b, 0) / this.rhythmDeltas.length;
      rhythmOffset = Number(Math.max(-3, Math.min(3, avgDeltaSec * 16)).toFixed(2));
    }

    const missedNoteIndices = this.noteStats
      .filter((ns) => ns.sampleCount === 0 || (ns.hitScoreSum / ns.sampleCount) < 0.72)
      .map((ns) => ns.idx);

    const vibratoMatrix = this.classifyVibratoMatrix();
    const grade = totalScore >= 96 ? 'SSS'
      : totalScore >= 92 ? 'SS'
        : totalScore >= 86 ? 'S'
          : totalScore >= 78 ? 'A'
            : totalScore >= 68 ? 'B' : 'C';

    return {
      totalScore,
      baseScore,
      pitchScore,
      stabilityScore,
      expressionScore,
      longtoneScore,
      techniqueScore,
      aiBonus,
      pitchAccuracyPct: Math.round(meanAcc * 100),
      kobushiCount: this.kobushiCount,
      shakuriCount: this.shakuriCount,
      vibratoCount: this.vibratoCount,
      vibratoTotalSec: Number(this.vibratoTotalSec.toFixed(1)),
      vibratoMatrix,
      rhythmOffset,
      phraseGraph: this.getLivePhraseGraph(),
      missedNoteIndices,
      capturedNotes: !this.hasGuideNotes ? this.exportCapturedNotes() : [],
      detectedKeyName: this.detectedKeyName || '',
      singingDurationSec,
      grade,
    };
  }
}
