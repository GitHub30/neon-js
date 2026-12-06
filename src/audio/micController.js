/**
 * Microphone capture, YIN pitch polling, and feedback-protected karaoke echo monitor.
 * [M-10] Uses noiseSuppression: false so sustained singing & vibrato are preserved,
 * cleans up MediaStream tracks if AudioContext creation fails, and limits echo return.
 */

import { detectPitchYIN } from './pitchDetector.js';

export class MicController {
  constructor() {
    this.audioCtx = null;
    this.stream = null;
    this.source = null;
    this.analyser = null;
    this.timeBuffer = null;
    this.echoEnabled = false;
    this.echoWetGain = null;
    this.monitorGain = null;
    this.active = false;
  }

  async start() {
    if (this.active) return true;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Microphone API unavailable in this browser');
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });

    let ctx = null;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 4096;
      analyser.smoothingTimeConstant = 0;

      // Optional karaoke echo chain with DynamicsCompressor limiter for speaker safety
      const delay = ctx.createDelay(0.5);
      delay.delayTime.value = 0.21;
      const feedback = ctx.createGain();
      feedback.gain.value = 0.26;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 2400;
      const echoWetGain = ctx.createGain();
      echoWetGain.gain.value = 0;
      const monitorGain = ctx.createGain();
      monitorGain.gain.value = 0;

      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -10;
      limiter.knee.value = 6;
      limiter.ratio.value = 12;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.15;

      source.connect(analyser);
      source.connect(delay);
      delay.connect(filter);
      filter.connect(feedback);
      feedback.connect(delay);
      filter.connect(echoWetGain);
      echoWetGain.connect(limiter);
      source.connect(monitorGain);
      monitorGain.connect(limiter);
      limiter.connect(ctx.destination);

      this.audioCtx = ctx;
      this.stream = stream;
      this.source = source;
      this.analyser = analyser;
      this.timeBuffer = new Float32Array(analyser.fftSize);
      this.echoWetGain = echoWetGain;
      this.monitorGain = monitorGain;
      this.active = true;
      this.setEcho(this.echoEnabled);
      return true;
    } catch (err) {
      for (const track of stream.getTracks()) track.stop();
      if (ctx) ctx.close().catch(() => {});
      throw err;
    }
  }

  setEcho(enabled) {
    this.echoEnabled = Boolean(enabled);
    if (this.echoWetGain && this.audioCtx) {
      const now = this.audioCtx.currentTime;
      this.echoWetGain.gain.setTargetAtTime(this.echoEnabled ? 0.3 : 0, now, 0.04);
      this.monitorGain.gain.setTargetAtTime(this.echoEnabled ? 0.12 : 0, now, 0.04);
    }
  }

  samplePitch() {
    if (!this.active || !this.analyser || !this.timeBuffer || !this.audioCtx) {
      return { pitchHz: null, confidence: 0, rms: 0, db: -100 };
    }
    this.analyser.getFloatTimeDomainData(this.timeBuffer);
    return detectPitchYIN(this.timeBuffer, this.audioCtx.sampleRate);
  }

  stop() {
    this.active = false;
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.source = null;
    this.analyser = null;
    this.echoWetGain = null;
    this.monitorGain = null;
  }
}
