/**
 * Microphone capture, YIN pitch polling, mobile AudioContext auto-resume,
 * software analyser preamp (high sensitivity / Bluetooth / speaker pickup),
 * optional Desktop Tab-Audio stream capture, and feedback-protected echo monitor.
 */

import { detectPitchYIN } from './pitchDetector.js';
import { detectPitchFromDbSpectrum } from './spectralPitch.js';

export class MicController {
  constructor() {
    this.audioCtx = null;
    this.stream = null;
    this.source = null;
    this.preampGain = null;
    this.analyser = null;
    this.timeBuffer = null;
    this.freqBuffer = null;
    this.magBuffer = null;
    this.prefixScratch = null;
    this.excessScratch = null;
    this.echoEnabled = false;
    // Default ON: disables Android VOICE_COMMUNICATION hardware AEC so phone speakers & quiet BT mics work immediately.
    // Safe because speaker echo monitoring defaults to OFF (zero feedback loop).
    this.highSensitivity = true;
    this.echoWetGain = null;
    this.monitorGain = null;
    this.active = false;
    this.mode = 'mic'; // 'mic' | 'tab'
    this.resumeHandler = null;
  }

  attachAutoResume() {
    this.detachAutoResume();
    this.resumeHandler = () => {
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
    };
    window.addEventListener('pointerdown', this.resumeHandler, { passive: true });
    window.addEventListener('touchstart', this.resumeHandler, { passive: true });
    window.addEventListener('keydown', this.resumeHandler, { passive: true });
  }

  detachAutoResume() {
    if (this.resumeHandler) {
      window.removeEventListener('pointerdown', this.resumeHandler);
      window.removeEventListener('touchstart', this.resumeHandler);
      window.removeEventListener('keydown', this.resumeHandler);
      this.resumeHandler = null;
    }
  }

  isSuspended() {
    return Boolean(this.audioCtx && this.audioCtx.state === 'suspended');
  }

  isTrackEnded() {
    if (!this.active || !this.stream) return false;
    const tracks = this.stream.getAudioTracks();
    return tracks.length === 0 || tracks.every((t) => t.readyState === 'ended');
  }

  async start({ highSensitivity = this.highSensitivity } = {}) {
    if (this.active && !this.isTrackEnded() && this.mode === 'mic' && this.highSensitivity === Boolean(highSensitivity)) {
      if (this.audioCtx?.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
      return true;
    }
    if (this.active) this.stop();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Microphone API unavailable in this browser');
    }

    this.highSensitivity = Boolean(highSensitivity);

    // echoCancellation:false avoids Android VOICE_COMMUNICATION call-mode AEC that mutes speakers & clips BT at 8kHz
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: !this.highSensitivity,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });

    await this.setupGraphFromStream(stream, 'mic');
    return true;
  }

  /**
   * Optional Desktop Tab-Audio capture (getDisplayMedia) for direct YouTube melody pitch extraction.
   */
  async startTabAudio({ onEnded } = {}) {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      throw new Error('Tab audio capture unsupported on this device');
    }
    if (this.active) this.stop();

    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });

    // Drop video tracks immediately — only audio analysis is needed
    for (const vt of stream.getVideoTracks()) {
      vt.stop();
      stream.removeTrack(vt);
    }
    if (stream.getAudioTracks().length === 0) {
      for (const t of stream.getTracks()) t.stop();
      throw new Error('No audio track shared');
    }

    stream.getAudioTracks()[0].addEventListener('ended', () => {
      if (this.mode === 'tab') {
        this.stop();
        if (typeof onEnded === 'function') onEnded();
      }
    });

    await this.setupGraphFromStream(stream, 'tab');
    return true;
  }

  async setupGraphFromStream(stream, mode) {
    let ctx = null;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      ctx = new AudioCtx();
      // Do not hang forever if called from cross-origin iframe callback without parent gesture
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const source = ctx.createMediaStreamSource(stream);

      // 95Hz highpass filter removes 50/60Hz charger/AC hum & handling thumps before pitch analysis
      const hpFilter = ctx.createBiquadFilter();
      hpFilter.type = 'highpass';
      hpFilter.frequency.value = 95;
      hpFilter.Q.value = 0.7;

      // Software analyser preamp (feeds ONLY the pitch detector, NEVER speakers -> zero feedback risk).
      // 8.0x (+18 dB) compensates for Android UNPROCESSED mic headroom so quiet singing & speaker audio register continuously.
      const preampGain = ctx.createGain();
      preampGain.gain.value = mode === 'tab' ? 2.0 : (this.highSensitivity ? 8.0 : 2.8);

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 4096;
      analyser.smoothingTimeConstant = 0;

      source.connect(hpFilter);
      hpFilter.connect(preampGain);
      preampGain.connect(analyser);

      let echoWetGain = null;
      let monitorGain = null;

      if (mode === 'mic') {
        const delay = ctx.createDelay(0.5);
        delay.delayTime.value = 0.21;
        const feedback = ctx.createGain();
        feedback.gain.value = 0.26;
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 2400;
        echoWetGain = ctx.createGain();
        echoWetGain.gain.value = 0;
        monitorGain = ctx.createGain();
        monitorGain.gain.value = 0;

        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -10;
        limiter.knee.value = 6;
        limiter.ratio.value = 12;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.15;

        source.connect(delay);
        delay.connect(filter);
        filter.connect(feedback);
        feedback.connect(delay);
        filter.connect(echoWetGain);
        echoWetGain.connect(limiter);
        source.connect(monitorGain);
        monitorGain.connect(limiter);
        limiter.connect(ctx.destination);
      }

      const binCount = analyser.frequencyBinCount;
      this.audioCtx = ctx;
      this.stream = stream;
      this.source = source;
      this.preampGain = preampGain;
      this.analyser = analyser;
      this.timeBuffer = new Float32Array(analyser.fftSize);
      this.freqBuffer = new Float32Array(binCount);
      this.magBuffer = new Float32Array(binCount);
      this.prefixScratch = new Float32Array(binCount + 32);
      this.excessScratch = new Float32Array(binCount + 1);
      this.snrScratch = new Float32Array(binCount + 1);
      this.medBufScratch = new Float32Array(16);
      this.echoWetGain = echoWetGain;
      this.monitorGain = monitorGain;
      this.mode = mode;
      this.active = true;
      this.attachAutoResume();
      this.setEcho(this.echoEnabled);
    } catch (err) {
      for (const track of stream.getTracks()) track.stop();
      if (ctx) ctx.close().catch(() => {});
      throw err;
    }
  }

  async setHighSensitivity(enabled) {
    const next = Boolean(enabled);
    if (this.highSensitivity === next) return;
    const prev = this.highSensitivity;
    if (this.active && this.mode === 'mic') {
      try {
        await this.start({ highSensitivity: next });
      } catch (err) {
        this.highSensitivity = prev;
        throw err;
      }
    } else {
      this.highSensitivity = next;
    }
  }

  setEcho(enabled) {
    this.echoEnabled = Boolean(enabled);
    if (this.echoWetGain && this.audioCtx && this.mode === 'mic') {
      const now = this.audioCtx.currentTime;
      // Avoid feedback when high-sensitivity speaker-pickup mode is active
      const active = this.echoEnabled && !this.highSensitivity;
      this.echoWetGain.gain.setTargetAtTime(active ? 0.3 : 0, now, 0.04);
      this.monitorGain.gain.setTargetAtTime(active ? 0.12 : 0, now, 0.04);
    }
  }

  samplePitch() {
    if (!this.active || !this.analyser || !this.timeBuffer || !this.audioCtx) {
      return { pitchHz: null, confidence: 0, rms: 0, db: -100 };
    }
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
      return { pitchHz: null, confidence: 0, rms: 0, db: -100 };
    }
    if (this.isTrackEnded()) {
      return { pitchHz: null, confidence: 0, rms: 0, db: -100 };
    }

    this.analyser.getFloatTimeDomainData(this.timeBuffer);
    const yin = detectPitchYIN(this.timeBuffer, this.audioCtx.sampleRate, {
      rmsThreshold: this.highSensitivity ? 0.0018 : 0.0030,
      yinThreshold: this.highSensitivity ? 0.20 : 0.17,
      maxCmndf: this.mode === 'tab' ? 0.45 : (this.highSensitivity ? 0.42 : 0.34),
    });

    if (yin.pitchHz !== null) {
      return yin;
    }

    // Native-FFT multi-harmonic median-floor fallback for polyphonic speaker/tab/breathy audio.
    // Works in both normal & high-sensitivity modes; broadband room noise fails minHarmonicSnr.
    if (yin.rms >= 0.0024 && this.freqBuffer) {
      this.analyser.getFloatFrequencyData(this.freqBuffer);
      const spec = detectPitchFromDbSpectrum(
        this.freqBuffer,
        this.magBuffer,
        this.audioCtx.sampleRate,
        this.analyser.fftSize,
        {
          minMidi: 48,
          maxMidi: 86,
          stepMidi: 0.5,
          minPeakRatio: 1.85,
          minHarmonicSnr: this.mode === 'tab' ? 5.0 : (this.highSensitivity ? 5.4 : 6.0),
          _prefix: this.prefixScratch,
          _excess: this.excessScratch,
          _snr: this.snrScratch,
          _medBuf: this.medBufScratch,
        },
      );
      if (spec) {
        return {
          pitchHz: spec.pitchHz,
          confidence: spec.confidence,
          rms: yin.rms,
          db: yin.db,
        };
      }
    }

    return yin;
  }

  stop() {
    this.active = false;
    this.detachAutoResume();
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
    this.preampGain = null;
    this.analyser = null;
    this.freqBuffer = null;
    this.magBuffer = null;
    this.prefixScratch = null;
    this.excessScratch = null;
    this.snrScratch = null;
    this.medBufScratch = null;
    this.echoWetGain = null;
    this.monitorGain = null;
    this.mode = 'mic';
  }
}
