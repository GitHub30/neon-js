/**
 * Microphone capture, YIN pitch polling, mobile AudioContext auto-resume,
 * software analyser preamp (high sensitivity / Bluetooth / speaker pickup),
 * optional Desktop Tab-Audio stream capture, and feedback-protected echo monitor.
 */

import { detectPitchYIN } from './pitchDetector.js';

export class MicController {
  constructor() {
    this.audioCtx = null;
    this.stream = null;
    this.source = null;
    this.preampGain = null;
    this.analyser = null;
    this.timeBuffer = null;
    this.echoEnabled = false;
    this.highSensitivity = false;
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

  async start({ highSensitivity = this.highSensitivity } = {}) {
    if (this.active && this.mode === 'mic' && this.highSensitivity === Boolean(highSensitivity)) {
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

    // High sensitivity disables hardware AEC so phone speaker backing / quiet Bluetooth mics come through clearly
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

      // Software analyser preamp (feeds ONLY the pitch detector, never speakers -> zero feedback risk)
      const preampGain = ctx.createGain();
      preampGain.gain.value = mode === 'tab' ? 1.5 : (this.highSensitivity ? 3.2 : 1.8);

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 4096;
      analyser.smoothingTimeConstant = 0;

      source.connect(preampGain);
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

      this.audioCtx = ctx;
      this.stream = stream;
      this.source = source;
      this.preampGain = preampGain;
      this.analyser = analyser;
      this.timeBuffer = new Float32Array(analyser.fftSize);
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
    this.analyser.getFloatTimeDomainData(this.timeBuffer);
    return detectPitchYIN(this.timeBuffer, this.audioCtx.sampleRate, {
      rmsThreshold: this.highSensitivity ? 0.0028 : 0.0045,
      yinThreshold: this.highSensitivity ? 0.18 : 0.16,
    });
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
    this.echoWetGain = null;
    this.monitorGain = null;
    this.mode = 'mic';
  }
}
