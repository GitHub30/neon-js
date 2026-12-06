/**
 * JOYSOUND-Inspired 60fps Canvas Renderer:
 *  1. Scrolling Pitch Bar Staff:
 *     - Full upcoming/active/past JOYSOUND guide bars for presets, uploaded media, & D1 pitch maps
 *     - Live YouTube Adaptive Pitch Bars (quantized JOYSOUND horizontal bars + active target lock bar
 *       + detected-key scale lanes + pitch-name ruler) so YouTube NEVER shows a blank empty staff!
 *  2. Phrase Pitch Accuracy Sparkline (0%-100% connected graph with star markers)
 *  3. Ambient Acoustic Stage Backdrop
 */

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

function shortNoteLabel(midi) {
  const pc = ((midi % 12) + 12) % 12;
  const oct = Math.floor(midi / 12) - 1;
  return `${NOTE_NAMES[pc]}${oct}`;
}

export class PitchStageRenderer {
  constructor(staffCanvas, sparkCanvas, bgCanvas) {
    this.staffCanvas = staffCanvas;
    this.sparkCanvas = sparkCanvas;
    this.bgCanvas = bgCanvas;
    this.staffCtx = staffCanvas?.getContext('2d') || null;
    this.sparkCtx = sparkCanvas?.getContext('2d') || null;
    this.bgCtx = bgCanvas?.getContext('2d') || null;

    this.particles = [];
    this.rmsTrail = [];
    this.lastEventCount = 0;
    this.centerMidi = 65;
    this.hasLockedInitialMidi = false;
    this.windowSec = 6.2;
    this.playheadRatio = 0.30;
    this.lastRenderMs = null;
  }

  reset(song) {
    this.particles = [];
    this.rmsTrail = [];
    this.lastEventCount = 0;
    this.lastRenderMs = null;
    if (song?.notes?.length) {
      const sorted = song.notes.map((n) => n.midi).sort((a, b) => a - b);
      this.centerMidi = sorted[Math.floor(sorted.length / 2)];
      this.hasLockedInitialMidi = true;
    } else {
      this.centerMidi = 64;
      this.hasLockedInitialMidi = false;
    }
  }

  syncCanvasSize(canvas) {
    if (!canvas) return { w: 0, h: 0 };
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.max(1, Math.round(rect.width * dpr));
    const targetH = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w: rect.width, h: rect.height };
  }

  spawnSparkles(x, y, color, count = 3) {
    for (let i = 0; i < count; i++) {
      this.particles.push({
        x: x + (Math.random() - 0.5) * 10,
        y: y + (Math.random() - 0.5) * 8,
        vx: -24 - Math.random() * 48,
        vy: (Math.random() - 0.5) * 44,
        size: 3 + Math.random() * 4.5,
        life: 1.0,
        color,
      });
    }
    if (this.particles.length > 90) {
      this.particles.splice(0, this.particles.length - 90);
    }
  }

  renderFrame({
    timeSec,
    song,
    engine,
    frameResult,
    keyShift = 0,
    trainingMissedSet = null,
    micRms = 0,
    showAmbientBg = true,
    emptyHint = '',
    statusOverlay = '',
    boostHint = '',
  }) {
    const nowMs = performance.now();
    const dt = this.lastRenderMs === null ? 0.016 : Math.max(0.004, Math.min(0.05, (nowMs - this.lastRenderMs) / 1000));
    this.lastRenderMs = nowMs;

    if (showAmbientBg && this.bgCanvas && this.bgCtx) {
      this.renderAmbientBg(timeSec, micRms, frameResult);
    }
    if (this.staffCanvas && this.staffCtx) {
      this.renderPitchStaff(timeSec, dt, song, engine, frameResult, keyShift, trainingMissedSet, micRms, emptyHint, statusOverlay, boostHint);
    }
    if (this.sparkCanvas && this.sparkCtx) {
      this.renderSparkline(engine);
    }
  }

  renderAmbientBg(timeSec, micRms, frameResult) {
    const { w, h } = this.syncCanvasSize(this.bgCanvas);
    if (!w || !h) return;
    const ctx = this.bgCtx;

    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#070B12');
    grad.addColorStop(0.55, '#0F1A2B');
    grad.addColorStop(1, '#09101C');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    const energy = Math.min(1, micRms * 12);
    const glowColor = frameResult?.quality === 'perfect'
      ? `rgba(245, 183, 0, ${0.08 + energy * 0.14})`
      : `rgba(0, 212, 255, ${0.06 + energy * 0.12})`;

    const radial = ctx.createRadialGradient(w * 0.5, h * 0.52, 20, w * 0.5, h * 0.52, w * 0.45);
    radial.addColorStop(0, glowColor);
    radial.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = radial;
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.beginPath();
    const baseY = h * 0.72;
    const amp = 10 + energy * 34;
    for (let x = 0; x <= w; x += 12) {
      const phase = (x / w) * Math.PI * 4 + timeSec * 2.2;
      const y = baseY + Math.sin(phase) * amp * Math.sin((x / w) * Math.PI);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = 'rgba(0, 212, 255, 0.18)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }

  renderPitchStaff(timeSec, dt, song, engine, frameResult, keyShift, trainingMissedSet, micRms = 0, emptyHint = '', statusOverlay = '', boostHint = '') {
    const { w, h } = this.syncCanvasSize(this.staffCanvas);
    if (!w || !h) return;
    const ctx = this.staffCtx;

    ctx.clearRect(0, 0, w, h);
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, 'rgba(8, 13, 22, 0.90)');
    bg.addColorStop(1, 'rgba(13, 22, 36, 0.92)');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Record live RMS envelope history for the scrolling bottom activity ribbon
    const lastRms = this.rmsTrail[this.rmsTrail.length - 1];
    if (lastRms && timeSec < lastRms.t - 0.35) {
      this.rmsTrail = [];
    }
    const notes = engine?.notes?.length ? engine.notes : (song?.notes || []);
    const isAdaptiveMode = notes.length === 0;
    const windowSec = isAdaptiveMode ? 7.6 : this.windowSec;
    const lyrics = isAdaptiveMode ? (song?.lyrics || []) : [];
    const hasLyricTicker = lyrics.length > 0;
    const footerH = hasLyricTicker ? 16 : 0;
    const staffBottom = h - footerH;

    if (!lastRms || timeSec - lastRms.t >= 0.022) {
      this.rmsTrail.push({ t: timeSec, rms: Number.isFinite(micRms) ? micRms : 0 });
      const cutoff = timeSec - windowSec - 0.6;
      while (this.rmsTrail.length > 0 && this.rmsTrail[0].t < cutoff) {
        this.rmsTrail.shift();
      }
      if (this.rmsTrail.length > 480) {
        this.rmsTrail.splice(0, this.rmsTrail.length - 480);
      }
    }

    const smoothFactor = 1 - Math.exp(-2.0 * dt);
    const deadZoneSemi = 4.5;

    if (!isAdaptiveMode) {
      const visible = notes.filter((n) => n.end >= timeSec - 1 && n.start <= timeSec + 4.5);
      if (visible.length > 0) {
        const sorted = visible.map((n) => n.midi + keyShift).sort((a, b) => a - b);
        const targetCenter = sorted[Math.floor(sorted.length / 2)];
        const diff = targetCenter - this.centerMidi;
        if (Math.abs(diff) > 3.0) {
          this.centerMidi += (targetCenter - Math.sign(diff) * 3.0 - this.centerMidi) * smoothFactor;
        }
      } else if (frameResult?.isVoiced && frameResult.sungMidi != null) {
        const diff = frameResult.sungMidi - this.centerMidi;
        if (Math.abs(diff) > deadZoneSemi) {
          this.centerMidi += (frameResult.sungMidi - Math.sign(diff) * deadZoneSemi - this.centerMidi) * smoothFactor;
        }
      }
    } else if (frameResult?.isVoiced && frameResult.sungMidi != null) {
      // Lock initial anchor on the singer's first note, then hold the grid steady inside ±4.5 semitones
      // so singing higher/lower visibly jumps the pitch bars UP and DOWN across the staff!
      if (!this.hasLockedInitialMidi) {
        this.centerMidi = Math.round(frameResult.sungMidi);
        this.hasLockedInitialMidi = true;
      } else {
        const diff = frameResult.sungMidi - this.centerMidi;
        if (Math.abs(diff) > deadZoneSemi) {
          const target = frameResult.sungMidi - Math.sign(diff) * deadZoneSemi;
          this.centerMidi += (target - this.centerMidi) * smoothFactor;
        }
      }
    }

    const semitoneSpan = 16;
    const minMidi = this.centerMidi - semitoneSpan / 2;
    const padTop = 10;
    const padBottom = 8;
    const usableH = Math.max(40, staffBottom - padTop - padBottom);
    const midiToY = (m) => padTop + usableH * (1 - (m - minMidi) / semitoneSpan);

    const rulerW = 30;
    const staffW = Math.max(80, w - rulerW);
    // In live YouTube mode (no pre-mapped future bars), place playhead at 72% so ~5.5s of wide glowing JOYSOUND bars fill the screen!
    const playheadRatio = isAdaptiveMode ? 0.72 : 0.28;
    const playheadX = rulerW + staffW * playheadRatio;
    const pxPerSec = staffW / windowSec;
    const timeToX = (t) => playheadX + (t - timeSec) * pxPerSec;

    const activePcs = new Set(engine?.getActiveScalePitchClasses?.() || [0, 2, 4, 5, 7, 9, 11]);
    const barH = Math.max(8.5, Math.min(13, (usableH / semitoneSpan) * 0.9));

    // 1. Horizontal semitone grid lines + Adaptive Scale Lanes + Left Pitch Ruler
    const firstSemi = Math.floor(minMidi);
    const lastSemi = Math.ceil(minMidi + semitoneSpan);
    ctx.font = '700 9px ui-monospace, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (let m = firstSemi; m <= lastSemi; m++) {
      const y = midiToY(m);
      if (y < 4 || y > staffBottom - 3) continue;
      const pc = ((m % 12) + 12) % 12;
      const isOctaveC = pc === 0;
      const inScale = activePcs.has(pc);

      if (isAdaptiveMode && inScale) {
        ctx.fillStyle = isOctaveC ? 'rgba(0, 212, 255, 0.09)' : 'rgba(245, 183, 0, 0.04)';
        ctx.fillRect(rulerW, y - barH / 2, w - rulerW, barH);
      }

      ctx.beginPath();
      ctx.moveTo(rulerW, y);
      ctx.lineTo(w, y);
      ctx.strokeStyle = isOctaveC ? 'rgba(0, 212, 255, 0.28)' : 'rgba(255, 255, 255, 0.09)';
      ctx.lineWidth = isOctaveC ? 1.2 : 1;
      ctx.stroke();
    }

    // Left ruler divider
    ctx.fillStyle = 'rgba(7, 11, 18, 0.78)';
    ctx.fillRect(0, 0, rulerW - 1, h);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.beginPath();
    ctx.moveTo(rulerW, 0);
    ctx.lineTo(rulerW, h);
    ctx.stroke();
    for (let m = firstSemi; m <= lastSemi; m++) {
      const y = midiToY(m);
      if (y < 7 || y > staffBottom - 6) continue;
      const pc = ((m % 12) + 12) % 12;
      if (pc === 0 || pc === 4 || pc === 7 || pc === 9) {
        ctx.fillStyle = pc === 0 ? '#00D4FF' : 'rgba(203, 213, 225, 0.78)';
        ctx.fillText(shortNoteLabel(m), rulerW - 4, y);
      }
    }

    // 2. Vertical scrolling measure lines, 4-beat sub-grid ticks & measure numbers
    const measureSec = song?.measureSec || 2.0;
    const beatSec = measureSec / 4;
    const countIn = song?.countInSec || 0;
    const startT = timeSec - windowSec * playheadRatio;
    const endT = timeSec + windowSec * (1 - playheadRatio);
    const firstBeat = Math.floor(Math.max(0, startT - countIn) / beatSec);
    const lastBeat = Math.ceil((endT - countIn) / beatSec);
    ctx.save();
    ctx.font = '600 8px ui-monospace, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    for (let b = firstBeat; b <= lastBeat; b++) {
      if (b < 0) continue;
      const x = timeToX(b * beatSec + countIn);
      if (x <= rulerW + 1 || x > w) continue;
      const isMeasure = b % 4 === 0;
      ctx.beginPath();
      ctx.moveTo(x, isMeasure ? 2 : staffBottom - 8);
      ctx.lineTo(x, staffBottom - 1);
      ctx.strokeStyle = isMeasure ? 'rgba(148, 163, 184, 0.28)' : 'rgba(148, 163, 184, 0.13)';
      ctx.lineWidth = isMeasure ? 1.1 : 1;
      ctx.stroke();
      if (isMeasure && b > 0 && x < w - 64) {
        ctx.fillStyle = 'rgba(148, 163, 184, 0.45)';
        ctx.fillText(String(Math.floor(b / 4) + 1), x + 3, 3);
      }
    }
    ctx.restore();

    // 2B. Live scrolling bottom RMS audio-activity ribbon (visual feedback of mic pickup & 60fps scroll)
    if (this.rmsTrail.length > 1) {
      ctx.save();
      ctx.beginPath();
      let started = false;
      const baseY = staffBottom - 1;
      for (let i = 0; i < this.rmsTrail.length; i++) {
        const pt = this.rmsTrail[i];
        const x = timeToX(pt.t);
        if (x < rulerW || x > playheadX) continue;
        const amp = Math.min(14, Math.sqrt(Math.max(0, pt.rms)) * 52);
        if (!started) {
          ctx.moveTo(x, baseY);
          started = true;
        }
        ctx.lineTo(x, baseY - amp);
      }
      if (started) {
        ctx.lineTo(playheadX, baseY);
        ctx.closePath();
        ctx.fillStyle = 'rgba(0, 212, 255, 0.22)';
        ctx.fill();
      }
      ctx.restore();
    }

    // 3A. Preset / Uploaded / Shared Pitch-Map Guide Bars
    if (!isAdaptiveMode) {
      for (let i = 0; i < notes.length; i++) {
        const n = notes[i];
        if (n.end < startT - 0.5 || n.start > endT + 0.5) continue;
        const x1 = Math.max(rulerW, timeToX(n.start));
        const x2 = timeToX(n.end);
        if (x2 <= rulerW) continue;
        const bw = Math.max(4, x2 - x1);
        const y = midiToY(n.midi + keyShift) - barH / 2;
        const isTrainingTarget = trainingMissedSet && trainingMissedSet.has(i);

        ctx.save();
        ctx.beginPath();
        ctx.roundRect(x1, y, bw, barH, 3);
        if (x2 < playheadX) {
          const ns = engine?.noteStats?.[i];
          const avgAcc = ns && ns.sampleCount > 0 ? ns.hitScoreSum / ns.sampleCount : 0;
          if (avgAcc >= 0.82) ctx.fillStyle = 'rgba(245, 183, 0, 0.88)';
          else if (avgAcc >= 0.55) ctx.fillStyle = 'rgba(0, 212, 255, 0.76)';
          else ctx.fillStyle = 'rgba(255, 59, 92, 0.68)';
          ctx.fill();
        } else if (x1 <= playheadX && x2 >= playheadX) {
          ctx.fillStyle = isTrainingTarget ? 'rgba(255, 59, 92, 0.28)' : 'rgba(255, 255, 255, 0.15)';
          ctx.fill();
          ctx.strokeStyle = isTrainingTarget ? '#FF3B5C' : '#F5B700';
          ctx.lineWidth = 1.6;
          ctx.stroke();

          const filledW = Math.max(0, playheadX - x1);
          ctx.beginPath();
          ctx.roundRect(x1, y, filledW, barH, 3);
          ctx.fillStyle = frameResult?.quality === 'off' ? 'rgba(255, 59, 92, 0.85)' : 'rgba(245, 183, 0, 0.94)';
          ctx.fill();
        } else {
          ctx.fillStyle = isTrainingTarget ? 'rgba(255, 59, 92, 0.22)' : 'rgba(255, 255, 255, 0.14)';
          ctx.fill();
          ctx.strokeStyle = isTrainingTarget ? 'rgba(255, 59, 92, 0.95)' : 'rgba(245, 183, 0, 0.7)';
          ctx.lineWidth = isTrainingTarget ? 1.8 : 1.15;
          ctx.stroke();
        }
        ctx.restore();
      }
    } else {
      // 3B. Vivid real-time JOYSOUND horizontal pitch bars filling the left 72% of the staff!
      const adaptiveBars = engine?.adaptiveBars || [];
      let visibleBarCount = 0;
      let prevBarEndX = null;
      let prevBarCenterY = null;
      for (const bar of adaptiveBars) {
        if (bar.end < startT - 0.3 || bar.start > endT + 0.3) continue;
        const rawX1 = timeToX(bar.start);
        const rawX2 = Math.min(playheadX, timeToX(bar.end));
        if (rawX2 <= rulerW) continue;
        visibleBarCount += 1;
        const visX1 = Math.max(rulerW, rawX1);
        const bw = rawX1 < rulerW ? Math.max(1, rawX2 - rulerW) : Math.max(7, rawX2 - visX1);
        const x1 = rawX1 < rulerW ? rulerW : Math.max(rulerW, rawX2 - bw);
        const cyBar = Math.max(padTop + barH / 2, Math.min(staffBottom - barH / 2, midiToY(bar.midi)));
        const y = cyBar - barH / 2;
        const avgAcc = bar.count > 0 ? bar.accSum / bar.count : 0.75;

        // Subtle vertical step connector between adjacent notes to emphasize up/down melody contour
        if (prevBarEndX !== null && (x1 - prevBarEndX) <= 14 && Math.abs(cyBar - prevBarCenterY) >= 3) {
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(prevBarEndX, prevBarCenterY);
          ctx.lineTo(x1, cyBar);
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
          ctx.lineWidth = 1.2;
          ctx.stroke();
          ctx.restore();
        }
        prevBarEndX = x1 + bw;
        prevBarCenterY = cyBar;

        ctx.save();
        ctx.beginPath();
        ctx.roundRect(x1, y, bw, barH, 3.5);
        if (avgAcc >= 0.78) {
          ctx.fillStyle = 'rgba(245, 183, 0, 0.94)';
          ctx.strokeStyle = '#FFF7C2';
        } else if (avgAcc >= 0.48) {
          ctx.fillStyle = 'rgba(0, 212, 255, 0.88)';
          ctx.strokeStyle = '#CFFAFE';
        } else {
          ctx.fillStyle = 'rgba(255, 71, 105, 0.85)';
          ctx.strokeStyle = '#FFE4E6';
        }
        ctx.fill();
        ctx.lineWidth = 1.1;
        ctx.stroke();

        // Crisp note label inside wide sustained bars
        if (bw >= 28) {
          ctx.fillStyle = '#070B12';
          ctx.font = '800 8px ui-monospace, monospace';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(shortNoteLabel(bar.midi), x1 + 4, cyBar + 0.3);
        }
        ctx.restore();
      }

      // Active live pitch bar extending across & slightly ahead of playhead
      const curBar = engine?.currentAdaptiveBar;
      if (curBar && (timeSec - curBar.end) <= 0.38) {
        const x1 = Math.max(rulerW, timeToX(curBar.start));
        const x2 = Math.min(w - 8, playheadX + pxPerSec * 0.9);
        const cyCur = Math.max(padTop + barH / 2, Math.min(staffBottom - barH / 2, midiToY(curBar.midi)));
        const y = cyCur - barH / 2;

        ctx.save();
        ctx.beginPath();
        ctx.roundRect(playheadX, y, Math.max(14, x2 - playheadX), barH, 3.5);
        ctx.fillStyle = 'rgba(245, 183, 0, 0.22)';
        ctx.fill();
        ctx.strokeStyle = '#F5B700';
        ctx.lineWidth = 1.4;
        ctx.stroke();

        const filledW = Math.max(8, playheadX - x1);
        ctx.beginPath();
        ctx.roundRect(x1, y, filledW, barH, 3.5);
        ctx.fillStyle = frameResult?.quality === 'perfect'
          ? 'rgba(0, 229, 153, 0.96)'
          : frameResult?.quality === 'good'
            ? 'rgba(245, 183, 0, 0.96)'
            : 'rgba(255, 71, 105, 0.90)';
        ctx.fill();
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 1.1;
        ctx.stroke();
        ctx.restore();
      } else if (visibleBarCount === 0 && !statusOverlay) {
        ctx.save();
        if (boostHint) {
          // One-tap cyan pill when High Sensitivity was turned OFF and mic is hearing silence (e.g. Android AEC)
          const label = `🎤 ${boostHint}`;
          ctx.font = '700 10.5px system-ui, sans-serif';
          const maxPillW = Math.max(110, playheadX - rulerW - 14);
          const pillW = Math.min(maxPillW, ctx.measureText(label).width + 20);
          const pillH = 26;
          const px = rulerW + (playheadX - rulerW - pillW) * 0.5;
          const py = (staffBottom - pillH) * 0.5;
          ctx.fillStyle = 'rgba(8, 25, 42, 0.92)';
          ctx.beginPath();
          ctx.roundRect(px, py, pillW, pillH, 999);
          ctx.fill();
          ctx.strokeStyle = '#00D4FF';
          ctx.lineWidth = 1.3;
          ctx.stroke();
          ctx.fillStyle = '#67E8F9';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, px + pillW * 0.5, py + pillH * 0.5 + 0.5, pillW - 14);
        } else {
          const hintText = emptyHint || '♪ 歌うとあなたの声に合わせて音程バーが上下に動きます';
          ctx.fillStyle = adaptiveBars.length === 0 ? 'rgba(203, 213, 225, 0.78)' : 'rgba(148, 163, 184, 0.55)';
          ctx.font = '600 10.5px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(
            hintText,
            rulerW + (playheadX - rulerW) * 0.5,
            staffBottom * 0.5,
            Math.max(80, playheadX - rulerW - 14),
          );
        }
        ctx.restore();
      }

      // 3C. Dedicated slim bottom lyric-timing ticker (kept OUTSIDE MIDI pitch lanes so it never mimics a flat pitch bar!)
      if (hasLyricTicker) {
        ctx.save();
        ctx.fillStyle = 'rgba(7, 11, 18, 0.84)';
        ctx.fillRect(rulerW, staffBottom, w - rulerW, footerH);
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(rulerW, staffBottom + 0.5);
        ctx.lineTo(w, staffBottom + 0.5);
        ctx.stroke();

        ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
        ctx.font = '700 8px system-ui, sans-serif';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText('LRC', rulerW - 4, staffBottom + footerH * 0.5 + 0.5);

        ctx.beginPath();
        ctx.rect(rulerW + 1, staffBottom + 1, w - rulerW - 2, footerH - 2);
        ctx.clip();
        for (const line of lyrics) {
          if (line.end < startT || line.start > endT + 0.2) continue;
          const lx1 = timeToX(line.start);
          const lx2 = timeToX(line.end);
          if (lx2 <= rulerW || lx1 >= w) continue;
          const isActive = timeSec >= line.start && timeSec <= line.end;
          ctx.fillStyle = isActive ? 'rgba(0, 212, 255, 0.24)' : 'rgba(148, 163, 184, 0.14)';
          ctx.fillRect(Math.max(rulerW + 1, lx1), staffBottom + 2, Math.max(2, lx2 - Math.max(rulerW + 1, lx1) - 2), footerH - 4);
          if (line.text && lx2 - lx1 >= 22) {
            ctx.fillStyle = isActive ? '#67E8F9' : 'rgba(203, 213, 225, 0.72)';
            ctx.font = '600 8.5px system-ui, sans-serif';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(line.text, Math.max(rulerW + 4, lx1 + 3), staffBottom + footerH * 0.5 + 0.5, Math.max(12, lx2 - Math.max(rulerW + 4, lx1 + 3) - 4));
          }
        }
        ctx.restore();
      }
    }

    // 4. Glowing JOYSOUND Vertical Scan Playhead Beam
    const beamGrad = ctx.createLinearGradient(playheadX - 38, 0, playheadX + 6, 0);
    beamGrad.addColorStop(0, 'rgba(0, 212, 255, 0)');
    beamGrad.addColorStop(0.75, 'rgba(0, 212, 255, 0.24)');
    beamGrad.addColorStop(1, 'rgba(255, 255, 255, 0.46)');
    ctx.fillStyle = beamGrad;
    ctx.fillRect(Math.max(rulerW, playheadX - 38), 0, Math.min(44, playheadX - rulerW + 6), staffBottom);

    ctx.beginPath();
    ctx.moveTo(playheadX, 0);
    ctx.lineTo(playheadX, h);
    ctx.strokeStyle = '#E6FAFF';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 5. Real-time Sung Vocal Pitch Ribbon (0.28s continuity survives minor frame/breath dips)
    const trail = engine?.trail || [];
    if (trail.length > 1) {
      for (let i = 1; i < trail.length; i++) {
        const p0 = trail[i - 1];
        const p1 = trail[i];
        if (p1.t < startT - 0.1 || p0.t > timeSec + 0.05) continue;
        if (p1.t - p0.t > 0.28) continue;

        const x0 = timeToX(p0.t);
        const y0 = Math.max(padTop, Math.min(staffBottom - 2, midiToY(p0.midi)));
        const x1 = timeToX(p1.t);
        const y1 = Math.max(padTop, Math.min(staffBottom - 2, midiToY(p1.midi)));
        if (x1 < rulerW) continue;

        ctx.beginPath();
        ctx.moveTo(Math.max(rulerW, x0), y0);
        ctx.lineTo(x1, y1);
        ctx.lineWidth = 4.2;
        ctx.lineCap = 'round';
        if (p1.quality === 'perfect') ctx.strokeStyle = '#00E599';
        else if (p1.quality === 'good') ctx.strokeStyle = '#F5B700';
        else if (p1.quality === 'close') ctx.strokeStyle = '#FF9F1C';
        else ctx.strokeStyle = '#FF3B5C';
        ctx.stroke();
      }
    }

    // 6. Live Singing Cursor Orb + Floating Pitch Label + Sparkle Emission
    if (frameResult?.isVoiced && frameResult.sungMidi != null) {
      const cy = Math.max(padTop + 4, Math.min(staffBottom - 4, midiToY(frameResult.sungMidi)));
      const isHit = frameResult.quality === 'perfect' || frameResult.quality === 'good';
      const orbColor = frameResult.quality === 'perfect'
        ? '#00E599'
        : frameResult.quality === 'good'
          ? '#F5B700'
          : '#FF3B5C';

      if (isHit && Math.random() < 0.55) {
        this.spawnSparkles(playheadX, cy, frameResult.quality === 'perfect' ? '#FFE46B' : '#63F2FF', 2);
      }

      const glow = ctx.createRadialGradient(playheadX, cy, 1, playheadX, cy, 16);
      glow.addColorStop(0, '#FFFFFF');
      glow.addColorStop(0.35, orbColor);
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(playheadX, cy, 16, 0, Math.PI * 2);
      ctx.fill();

      // Live floating pitch note label right beside the cursor so vertical movement is unmistakable
      const noteTxt = shortNoteLabel(Math.round(frameResult.sungMidi));
      ctx.save();
      ctx.font = '800 9px ui-monospace, monospace';
      const lx = Math.min(w - 28, playheadX + 10);
      const ly = Math.max(12, Math.min(staffBottom - 10, cy));
      ctx.fillStyle = 'rgba(7, 11, 18, 0.85)';
      ctx.beginPath();
      ctx.roundRect(lx - 2, ly - 7, 25, 14, 4);
      ctx.fill();
      ctx.fillStyle = orbColor;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(noteTxt, lx + 1, ly + 0.5);
      ctx.restore();
    }

    // 7. Sparkle Particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.life -= dt * 2.0;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      ctx.save();
      ctx.globalAlpha = p.life;
      ctx.fillStyle = p.color;
      this.drawFourPointStar(ctx, p.x, p.y, p.size * p.life);
      ctx.restore();
    }

    // 8. Technique Popups
    const events = engine?.events || [];
    if (events.length > this.lastEventCount) {
      const latest = events[events.length - 1];
      this.spawnSparkles(playheadX, midiToY(latest.midi), '#00D4FF', 6);
      this.lastEventCount = events.length;
    }

    for (const ev of events) {
      if (ev.t < startT - 0.3 || ev.t > endT + 0.3) continue;
      const ex = timeToX(ev.t);
      if (ex < rulerW + 10) continue;
      const ey = Math.max(15, midiToY(ev.midi) - 16);
      ctx.save();
      ctx.beginPath();
      ctx.arc(ex, ey, 9, 0, Math.PI * 2);
      if (ev.type === 'kobushi') ctx.fillStyle = '#0369A1';
      else if (ev.type === 'shakuri') ctx.fillStyle = '#A21CAF';
      else ctx.fillStyle = '#C2410C';
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.3;
      ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(ev.type === 'kobushi' ? '⚡' : ev.type === 'shakuri' ? '↗' : '≈', ex, ey + 0.5);
      ctx.restore();
    }

    // 9. Top-Right Staff Mode Badge (AI Key Detection / Shared Pitch Map status + live mic signal dot)
    if (song?.source === 'youtube' || (song?.source === 'upload' && isAdaptiveMode)) {
      const badgeText = !isAdaptiveMode
        ? `MAP · ${notes.length}`
        : (engine?.detectedKeyName ? `AI KEY · ${engine.detectedKeyName}` : 'AI LIVE BAR');
      ctx.save();
      ctx.font = '700 10px ui-monospace, monospace';
      const tw = ctx.measureText(badgeText).width;
      const dotSpace = isAdaptiveMode ? 10 : 0;
      const bx = w - tw - dotSpace - 18;
      const by = 6;
      ctx.fillStyle = 'rgba(7, 11, 18, 0.78)';
      ctx.beginPath();
      ctx.roundRect(bx, by, tw + dotSpace + 12, 18, 5);
      ctx.fill();
      ctx.strokeStyle = !isAdaptiveMode ? 'rgba(0, 229, 153, 0.65)' : 'rgba(0, 212, 255, 0.55)';
      ctx.lineWidth = 1;
      ctx.stroke();
      if (isAdaptiveMode) {
        ctx.beginPath();
        ctx.arc(bx + 8, by + 9, 3, 0, Math.PI * 2);
        ctx.fillStyle = frameResult?.isVoiced
          ? '#00E599'
          : micRms >= 0.0012
            ? '#F5B700'
            : 'rgba(148, 163, 184, 0.45)';
        ctx.fill();
      }
      ctx.fillStyle = !isAdaptiveMode ? '#00E599' : '#00D4FF';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeText, bx + dotSpace + 6, by + 9.5);
      ctx.restore();
    }

    // 10. Prominent interactive canvas status pill when mic is suspended / disconnected
    if (statusOverlay) {
      ctx.save();
      ctx.font = '700 11px system-ui, sans-serif';
      const label = `🔇 ${statusOverlay}`;
      const maxPillW = Math.max(120, w - rulerW - 20);
      const pillW = Math.min(maxPillW, ctx.measureText(label).width + 22);
      const pillH = 28;
      const px = rulerW + (w - rulerW - pillW) * 0.5;
      const py = (h - pillH) * 0.5;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
      ctx.beginPath();
      ctx.roundRect(px, py, pillW, pillH, 999);
      ctx.fill();
      ctx.strokeStyle = '#F5B700';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = '#FFE46B';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, px + pillW * 0.5, py + pillH * 0.5 + 0.5, pillW - 16);
      ctx.restore();
    }
  }

  drawFourPointStar(ctx, x, y, r) {
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.quadraticCurveTo(x, y, x, y + r);
    ctx.quadraticCurveTo(x, y, x - r, y);
    ctx.quadraticCurveTo(x, y, x, y - r);
    ctx.closePath();
    ctx.fill();
  }

  renderSparkline(engine) {
    const { w, h } = this.syncCanvasSize(this.sparkCanvas);
    if (!w || !h) return;
    const ctx = this.sparkCtx;
    ctx.clearRect(0, 0, w, h);

    ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
    ctx.fillRect(0, 0, w, h);

    const padX = 10;
    const padY = 6;
    const usableW = w - padX * 2;
    const usableH = h - padY * 2;

    const y85 = padY + usableH * (1 - 0.85);
    ctx.beginPath();
    ctx.moveTo(padX, y85);
    ctx.lineTo(w - padX, y85);
    ctx.strokeStyle = 'rgba(245, 183, 0, 0.32)';
    ctx.setLineDash([3, 3]);
    ctx.stroke();
    ctx.setLineDash([]);

    const graph = engine?.getLivePhraseGraph() || [];
    const pts = [];
    for (let i = 0; i < graph.length; i++) {
      if (graph[i] === null) continue;
      const x = padX + (i / Math.max(1, graph.length - 1)) * usableW;
      const y = padY + usableH * (1 - graph[i] / 100);
      pts.push({ x, y, val: graph[i] });
    }

    if (pts.length > 1) {
      ctx.beginPath();
      pts.forEach((p, idx) => {
        if (idx === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    for (const p of pts) {
      if (p.val >= 85) {
        ctx.fillStyle = '#F5B700';
        this.drawFourPointStar(ctx, p.x, p.y, 4.8);
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
        ctx.fillStyle = p.val >= 65 ? '#00D4FF' : '#FF3B5C';
        ctx.fill();
      }
    }
  }
}
