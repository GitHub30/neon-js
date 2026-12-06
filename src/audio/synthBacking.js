/**
 * Web Audio API Backing Track & Guide Melody Synthesizer for built-in songs.
 * [M-2] Live oscillator retuning on key shift, dedicated guideGain bus for instant mute,
 * past-event skipping after tab backgrounding, awaited resume(), and leak-free click cleanup.
 */

import { midiToHz } from './pitchDetector.js';

export class SynthBackingPlayer {
  constructor(song) {
    this.song = song;
    this.audioCtx = null;
    this.masterGain = null;
    this.guideGain = null;
    this.isPlaying = false;
    this.keyShift = 0;
    this.guideEnabled = true;
    this.startAudioTime = 0;
    this.pausedOffset = 0;
    this.scheduledEntries = []; // { osc, baseMidi }
    this.lookaheadTimer = null;
    this.lastScheduledSec = -1;
  }

  setKeyShift(shift) {
    this.keyShift = Math.max(-6, Math.min(6, Math.round(shift)));
    if (this.audioCtx) {
      const now = this.audioCtx.currentTime;
      for (const entry of this.scheduledEntries) {
        if (entry.baseMidi != null) {
          try {
            entry.osc.frequency.setTargetAtTime(midiToHz(entry.baseMidi + this.keyShift), now, 0.025);
          } catch {
            // ignore stopped osc
          }
        }
      }
    }
  }

  setGuideEnabled(enabled) {
    this.guideEnabled = Boolean(enabled);
    if (this.guideGain && this.audioCtx) {
      this.guideGain.gain.setTargetAtTime(this.guideEnabled ? 1 : 0, this.audioCtx.currentTime, 0.03);
    }
  }

  async ensureContext() {
    if (!this.audioCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.audioCtx = new AudioCtx();
      this.masterGain = this.audioCtx.createGain();
      this.masterGain.gain.value = 0.55;
      this.masterGain.connect(this.audioCtx.destination);

      this.guideGain = this.audioCtx.createGain();
      this.guideGain.gain.value = this.guideEnabled ? 1 : 0;
      this.guideGain.connect(this.masterGain);
    }
    if (this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume();
    }
  }

  async play() {
    await this.ensureContext();
    if (this.isPlaying) return;
    this.isPlaying = true;
    this.startAudioTime = this.audioCtx.currentTime - this.pausedOffset;
    this.lastScheduledSec = this.pausedOffset - 0.05;
    this.scheduleAhead();
    this.lookaheadTimer = setInterval(() => this.scheduleAhead(), 120);
  }

  pause() {
    if (!this.isPlaying) return;
    this.pausedOffset = this.getCurrentTime();
    this.isPlaying = false;
    this.clearScheduled();
  }

  stop() {
    this.isPlaying = false;
    this.pausedOffset = 0;
    this.clearScheduled();
  }

  destroy() {
    this.stop();
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
  }

  getCurrentTime() {
    if (!this.isPlaying || !this.audioCtx) return this.pausedOffset;
    return Math.max(0, this.audioCtx.currentTime - this.startAudioTime);
  }

  clearScheduled() {
    if (this.lookaheadTimer) {
      clearInterval(this.lookaheadTimer);
      this.lookaheadTimer = null;
    }
    for (const entry of this.scheduledEntries) {
      try {
        entry.osc.stop();
      } catch {
        // already stopped
      }
    }
    this.scheduledEntries = [];
  }

  scheduleAhead() {
    if (!this.isPlaying || !this.audioCtx) return;
    const nowCtx = this.audioCtx.currentTime;
    const nowSong = this.getCurrentTime();
    const horizon = nowSong + 0.45;
    // Skip missed notes if tab was backgrounded > 0.5s
    const from = Math.max(this.lastScheduledSec, nowSong - 0.08);

    const beatSec = 60 / (this.song.bpm || 96);
    const countIn = this.song.countInSec || 2.0;
    for (let t = 0; t < countIn - 0.05; t += beatSec) {
      if (t > from && t <= horizon) {
        const at = this.startAudioTime + t;
        if (at >= nowCtx - 0.04) {
          this.playClick(Math.max(nowCtx, at), t < 0.05 ? 1100 : 820);
        }
      }
    }

    for (const chord of this.song.chords || []) {
      if (chord.start > from && chord.start <= horizon) {
        const at = this.startAudioTime + chord.start;
        if (at < nowCtx - 0.05) continue;
        const safeAt = Math.max(nowCtx, at);
        for (const midi of chord.notes) {
          this.playTone(safeAt, midi, chord.duration, 'triangle', 0.11, this.masterGain);
        }
        if (chord.notes.length > 0) {
          this.playTone(safeAt, chord.notes[0] - 12, chord.duration, 'sine', 0.14, this.masterGain);
        }
      }
    }

    for (const note of this.song.notes || []) {
      if (note.start > from && note.start <= horizon) {
        const at = this.startAudioTime + note.start;
        if (at < nowCtx - 0.05) continue;
        this.playTone(Math.max(nowCtx, at), note.midi, Math.max(0.12, note.duration * 0.92), 'sine', 0.16, this.guideGain);
      }
    }

    this.lastScheduledSec = horizon;
  }

  playTone(startTime, baseMidi, duration, type, peakGain, destination) {
    if (!this.audioCtx || !destination) return;
    const osc = this.audioCtx.createOscillator();
    const gain = this.audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(midiToHz(baseMidi + this.keyShift), startTime);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(peakGain, startTime + 0.025);
    gain.gain.exponentialRampToValueAtTime(peakGain * 0.65, startTime + Math.max(0.06, duration * 0.6));
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration + 0.04);

    osc.connect(gain);
    gain.connect(destination);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.06);

    const entry = { osc, baseMidi };
    this.scheduledEntries.push(entry);
    osc.onended = () => {
      const idx = this.scheduledEntries.indexOf(entry);
      if (idx >= 0) this.scheduledEntries.splice(idx, 1);
    };
  }

  playClick(startTime, freq) {
    if (!this.audioCtx || !this.masterGain) return;
    const osc = this.audioCtx.createOscillator();
    const gain = this.audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, startTime);
    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.exponentialRampToValueAtTime(0.15, startTime + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.055);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(startTime);
    osc.stop(startTime + 0.06);

    const entry = { osc, baseMidi: null };
    this.scheduledEntries.push(entry);
    osc.onended = () => {
      const idx = this.scheduledEntries.indexOf(entry);
      if (idx >= 0) this.scheduledEntries.splice(idx, 1);
    };
  }
}
