/**
 * JOYSOUND-Inspired 60fps Canvas Renderer:
 *  1. Scrolling Pitch Bar Staff (guide bars, scan beam, live sung ribbon, sparkles, technique popups)
 *  2. Phrase Pitch Accuracy Sparkline (0%-100% connected graph with star markers)
 *  3. Ambient Acoustic Stage Backdrop (for built-in synth songs & audio-only uploads)
 */

export class PitchStageRenderer {
  constructor(staffCanvas, sparkCanvas, bgCanvas) {
    this.staffCanvas = staffCanvas;
    this.sparkCanvas = sparkCanvas;
    this.bgCanvas = bgCanvas;
    this.staffCtx = staffCanvas?.getContext('2d') || null;
    this.sparkCtx = sparkCanvas?.getContext('2d') || null;
    this.bgCtx = bgCanvas?.getContext('2d') || null;

    this.particles = [];
    this.lastEventCount = 0;
    this.centerMidi = 65; // Smoothly tracks song register
    this.windowSec = 6.2; // Total visible time window on pitch bar
    this.playheadRatio = 0.28; // Playhead position (left-of-center so singer sees upcoming bars)
    this.lastRenderMs = null;
  }

  reset(song) {
    this.particles = [];
    this.lastEventCount = 0;
    this.lastRenderMs = null;
    if (song?.notes?.length) {
      const sum = song.notes.reduce((a, n) => a + n.midi, 0);
      this.centerMidi = sum / song.notes.length;
    } else {
      this.centerMidi = 64;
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
  }) {
    const nowMs = performance.now();
    const dt = this.lastRenderMs === null ? 0.016 : Math.max(0.004, Math.min(0.05, (nowMs - this.lastRenderMs) / 1000));
    this.lastRenderMs = nowMs;

    if (showAmbientBg && this.bgCanvas && this.bgCtx) {
      this.renderAmbientBg(timeSec, micRms, frameResult);
    }
    if (this.staffCanvas && this.staffCtx) {
      this.renderPitchStaff(timeSec, dt, song, engine, frameResult, keyShift, trainingMissedSet);
    }
    if (this.sparkCanvas && this.sparkCtx) {
      this.renderSparkline(engine);
    }
  }

  renderAmbientBg(timeSec, micRms, frameResult) {
    const { w, h } = this.syncCanvasSize(this.bgCanvas);
    if (!w || !h) return;
    const ctx = this.bgCtx;

    // Deep broadcast obsidian gradient
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#070B12');
    grad.addColorStop(0.55, '#0F1A2B');
    grad.addColorStop(1, '#09101C');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Subtle vocal energy glow behind stage
    const energy = Math.min(1, micRms * 12);
    const glowColor = frameResult?.quality === 'perfect'
      ? `rgba(245, 183, 0, ${0.08 + energy * 0.14})`
      : `rgba(0, 212, 255, ${0.06 + energy * 0.12})`;

    const radial = ctx.createRadialGradient(w * 0.5, h * 0.52, 20, w * 0.5, h * 0.52, w * 0.45);
    radial.addColorStop(0, glowColor);
    radial.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = radial;
    ctx.fillRect(0, 0, w, h);

    // Subtle smooth audio horizon wave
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

  renderPitchStaff(timeSec, dt, song, engine, frameResult, keyShift, trainingMissedSet) {
    const { w, h } = this.syncCanvasSize(this.staffCanvas);
    if (!w || !h) return;
    const ctx = this.staffCtx;

    // Translucent dark JOYSOUND staff backdrop
    ctx.clearRect(0, 0, w, h);
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, 'rgba(8, 13, 22, 0.86)');
    bg.addColorStop(1, 'rgba(13, 22, 36, 0.88)');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Smoothly track local melody register (framerate-independent)
    const smoothFactor = 1 - Math.exp(-3.8 * dt);
    const notes = song?.notes || [];
    if (notes.length > 0) {
      const visible = notes.filter((n) => n.end >= timeSec - 1 && n.start <= timeSec + 4);
      if (visible.length > 0) {
        const avg = visible.reduce((a, n) => a + n.midi + keyShift, 0) / visible.length;
        this.centerMidi += (avg - this.centerMidi) * smoothFactor;
      }
    } else if (frameResult?.isVoiced && frameResult.sungMidi != null) {
      this.centerMidi += (frameResult.sungMidi - this.centerMidi) * smoothFactor;
    }

    const semitoneSpan = 16; // Visible vertical pitch range (16 semitones)
    const minMidi = this.centerMidi - semitoneSpan / 2;
    const padY = 14;
    const usableH = h - padY * 2;
    const midiToY = (m) => padY + usableH * (1 - (m - minMidi) / semitoneSpan);

    const playheadX = w * this.playheadRatio;
    const pxPerSec = w / this.windowSec;
    const timeToX = (t) => playheadX + (t - timeSec) * pxPerSec;

    // 1. Horizontal semitone grid lines
    const firstSemi = Math.floor(minMidi);
    const lastSemi = Math.ceil(minMidi + semitoneSpan);
    for (let m = firstSemi; m <= lastSemi; m++) {
      const y = midiToY(m);
      if (y < 4 || y > h - 4) continue;
      const isOctaveC = ((m % 12) + 12) % 12 === 0;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.strokeStyle = isOctaveC ? 'rgba(0, 212, 255, 0.24)' : 'rgba(255, 255, 255, 0.09)';
      ctx.lineWidth = isOctaveC ? 1.2 : 1;
      ctx.stroke();
    }

    // 2. Vertical measure lines
    const measureSec = song?.measureSec || 2.5;
    const startT = timeSec - this.windowSec * this.playheadRatio;
    const endT = timeSec + this.windowSec * (1 - this.playheadRatio);
    const firstMeasure = Math.floor(Math.max(0, startT) / measureSec);
    const lastMeasure = Math.ceil(endT / measureSec);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1;
    for (let m = firstMeasure; m <= lastMeasure; m++) {
      const x = timeToX(m * measureSec + (song?.countInSec || 0));
      if (x < 0 || x > w) continue;
      ctx.beginPath();
      ctx.moveTo(x, 6);
      ctx.lineTo(x, h - 6);
      ctx.stroke();
    }

    // 3. Target Pitch Guide Bars (or Adaptive Scale Lane indicator for YouTube)
    const barH = Math.max(8, Math.min(13, usableH / semitoneSpan * 0.78));
    if (notes.length > 0) {
      for (let i = 0; i < notes.length; i++) {
        const n = notes[i];
        if (n.end < startT - 0.5 || n.start > endT + 0.5) continue;
        const x1 = timeToX(n.start);
        const x2 = timeToX(n.end);
        const bw = Math.max(4, x2 - x1);
        const y = midiToY(n.midi + keyShift) - barH / 2;
        const isTrainingTarget = trainingMissedSet && trainingMissedSet.has(i);

        // Upcoming bar frame
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(x1, y, bw, barH, 3);
        if (x2 < playheadX) {
          // Past bar: colored by achieved note accuracy
          const ns = engine?.noteStats?.[i];
          const avgAcc = ns && ns.sampleCount > 0 ? ns.hitScoreSum / ns.sampleCount : 0;
          if (avgAcc >= 0.82) {
            ctx.fillStyle = 'rgba(245, 183, 0, 0.85)';
          } else if (avgAcc >= 0.55) {
            ctx.fillStyle = 'rgba(0, 212, 255, 0.72)';
          } else {
            ctx.fillStyle = 'rgba(255, 59, 92, 0.65)';
          }
          ctx.fill();
        } else if (x1 <= playheadX && x2 >= playheadX) {
          // Active bar split at playhead
          ctx.fillStyle = isTrainingTarget ? 'rgba(255, 59, 92, 0.28)' : 'rgba(255, 255, 255, 0.14)';
          ctx.fill();
          ctx.strokeStyle = isTrainingTarget ? '#FF3B5C' : '#F5B700';
          ctx.lineWidth = 1.6;
          ctx.stroke();

          // Filled portion up to playhead
          const filledW = Math.max(0, playheadX - x1);
          ctx.beginPath();
          ctx.roundRect(x1, y, filledW, barH, 3);
          ctx.fillStyle = frameResult?.quality === 'off' ? 'rgba(255, 59, 92, 0.85)' : 'rgba(245, 183, 0, 0.92)';
          ctx.fill();
        } else {
          // Future upcoming guide bar
          ctx.fillStyle = isTrainingTarget ? 'rgba(255, 59, 92, 0.22)' : 'rgba(255, 255, 255, 0.13)';
          ctx.fill();
          ctx.strokeStyle = isTrainingTarget ? 'rgba(255, 59, 92, 0.95)' : 'rgba(245, 183, 0, 0.65)';
          ctx.lineWidth = isTrainingTarget ? 1.8 : 1.1;
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 4. Glowing JOYSOUND Vertical Scan Playhead Beam (Reference Images 2 & 5)
    const beamGrad = ctx.createLinearGradient(playheadX - 42, 0, playheadX + 6, 0);
    beamGrad.addColorStop(0, 'rgba(0, 212, 255, 0)');
    beamGrad.addColorStop(0.75, 'rgba(0, 212, 255, 0.24)');
    beamGrad.addColorStop(1, 'rgba(255, 255, 255, 0.42)');
    ctx.fillStyle = beamGrad;
    ctx.fillRect(playheadX - 42, 0, 48, h);

    ctx.beginPath();
    ctx.moveTo(playheadX, 0);
    ctx.lineTo(playheadX, h);
    ctx.strokeStyle = '#E6FAFF';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 5. Real-time Sung Vocal Pitch Ribbon
    const trail = engine?.trail || [];
    if (trail.length > 1) {
      for (let i = 1; i < trail.length; i++) {
        const p0 = trail[i - 1];
        const p1 = trail[i];
        if (p1.t < startT - 0.1 || p0.t > timeSec + 0.05) continue;
        if (p1.t - p0.t > 0.12) continue; // Gap between phrases

        const x0 = timeToX(p0.t);
        const y0 = midiToY(p0.midi);
        const x1 = timeToX(p1.t);
        const y1 = midiToY(p1.midi);

        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.lineWidth = 5.5;
        ctx.lineCap = 'round';
        if (p1.quality === 'perfect') {
          ctx.strokeStyle = '#00E599';
        } else if (p1.quality === 'good') {
          ctx.strokeStyle = '#F5B700';
        } else if (p1.quality === 'close') {
          ctx.strokeStyle = '#FF9F1C';
        } else {
          ctx.strokeStyle = '#FF3B5C';
        }
        ctx.stroke();
      }
    }

    // 6. Live Singing Cursor Orb + Sparkle Emission
    if (frameResult?.isVoiced && frameResult.sungMidi != null) {
      const cy = midiToY(frameResult.sungMidi);
      const isHit = frameResult.quality === 'perfect' || frameResult.quality === 'good';
      const orbColor = frameResult.quality === 'perfect'
        ? '#00E599'
        : frameResult.quality === 'good'
          ? '#F5B700'
          : '#FF3B5C';

      if (isHit && Math.random() < 0.55) {
        this.spawnSparkles(playheadX, cy, frameResult.quality === 'perfect' ? '#FFE46B' : '#63F2FF', 2);
      }

      const glow = ctx.createRadialGradient(playheadX, cy, 1, playheadX, cy, 18);
      glow.addColorStop(0, '#FFFFFF');
      glow.addColorStop(0.35, orbColor);
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(playheadX, cy, 18, 0, Math.PI * 2);
      ctx.fill();
    }

    // 7. Sparkle Particles (4-point stars just like JOYSOUND!)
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

    // 8. Technique Icons popped right on the pitch bar (こぶし / しゃくり / ビブラート)
    const events = engine?.events || [];
    if (events.length > this.lastEventCount) {
      const latest = events[events.length - 1];
      this.spawnSparkles(playheadX, midiToY(latest.midi), '#00D4FF', 6);
      this.lastEventCount = events.length;
    }

    for (const ev of events) {
      if (ev.t < startT - 0.3 || ev.t > endT + 0.3) continue;
      const ex = timeToX(ev.t);
      const ey = Math.max(16, midiToY(ev.midi) - 18);
      ctx.save();
      ctx.beginPath();
      ctx.arc(ex, ey, 9.5, 0, Math.PI * 2);
      if (ev.type === 'kobushi') {
        ctx.fillStyle = '#0EA5E9';
      } else if (ev.type === 'shakuri') {
        ctx.fillStyle = '#D946EF';
      } else {
        ctx.fillStyle = '#EA580C';
      }
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.4;
      ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const symbol = ev.type === 'kobushi' ? '⚡' : ev.type === 'shakuri' ? '↗' : '≈';
      ctx.fillText(symbol, ex, ey + 0.5);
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

    // Subtle grid bands (100%, 85%, 50%)
    ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
    ctx.fillRect(0, 0, w, h);

    const padX = 10;
    const padY = 6;
    const usableW = w - padX * 2;
    const usableH = h - padY * 2;

    // 85% golden threshold line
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
