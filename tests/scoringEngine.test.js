import test from 'node:test';
import assert from 'node:assert/strict';
import { detectPitchYIN, hzToMidi, midiToHz, octaveAlignedDiff } from '../src/audio/pitchDetector.js';
import { KaraokeScoringEngine } from '../src/audio/scoringEngine.js';
import { PRESET_SONGS } from '../src/data/presetSongs.js';
import { parseLrc } from '../src/audio/fileAnalyzer.js';
import { extractYouTubeId } from '../src/ui/youtubePlayer.js';

function synthesizeSine(freqHz, sampleRate, len, amp = 0.25) {
  const buf = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    buf[i] = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * amp;
  }
  return buf;
}

test('YIN detects pure 440Hz (A4) and 261.63Hz (C4) within 1.5 Hz and handles edge buffers safely', () => {
  const sr = 48000;
  const a4 = detectPitchYIN(synthesizeSine(440, sr, 4096), sr);
  assert.ok(a4.pitchHz !== null, 'A4 pitch should be detected');
  assert.ok(Math.abs(a4.pitchHz - 440) < 1.5, `Expected ~440Hz, got ${a4.pitchHz}`);
  assert.ok(a4.confidence > 0.9);

  const c4 = detectPitchYIN(synthesizeSine(261.6256, sr, 4096), sr);
  assert.ok(c4.pitchHz !== null, 'C4 pitch should be detected');
  assert.ok(Math.abs(c4.pitchHz - 261.6256) < 1.5, `Expected ~261.6Hz, got ${c4.pitchHz}`);

  // Silence, empty, and NaN buffers return null safely ([M-3])
  assert.equal(detectPitchYIN(new Float32Array(4096), sr).pitchHz, null);
  assert.equal(detectPitchYIN(new Float32Array(0), sr).pitchHz, null);
  const nanBuf = new Float32Array(2048);
  nanBuf[10] = Number.NaN;
  assert.equal(detectPitchYIN(nanBuf, sr).pitchHz, null);
});

test('Octave alignment treats +/-12 semitones as 0 error and guards Infinity/NaN ([M-3])', () => {
  assert.ok(Math.abs(octaveAlignedDiff(57, 69)) < 1e-6);
  assert.ok(Math.abs(octaveAlignedDiff(81, 69)) < 1e-6);
  assert.ok(Math.abs(octaveAlignedDiff(69.5, 69) - 0.5) < 1e-6);
  assert.ok(Math.abs(hzToMidi(440) - 69) < 1e-6);
  assert.equal(octaveAlignedDiff(Infinity, 60), 0);
  assert.equal(octaveAlignedDiff(NaN, 60), 0);
});

test('[C-3 Regression] Mathematically perfect 0-cent, 0ms singing gets 100% pitch, 0 missed notes, centered rhythm, and high score', () => {
  const song = PRESET_SONGS[0];
  const engine = new KaraokeScoringEngine(song);

  const dt = 0.016;
  for (let t = 0; t < song.durationSec; t += dt) {
    const note = song.notes.find((n) => t >= n.start && t < n.end);
    if (note) {
      const rms = 0.06 + 0.08 * Math.abs(Math.sin(t * 0.8));
      engine.ingestFrame({
        timeSec: t,
        pitchHz: midiToHz(note.midi),
        confidence: 0.98,
        rms,
        db: 20 * Math.log10(rms),
      });
    }
  }

  const res = engine.computeFinalResult();
  assert.equal(res.pitchAccuracyPct, 100, `Expected 100% pitch accuracy, got ${res.pitchAccuracyPct}%`);
  assert.equal(res.missedNoteIndices.length, 0, `Expected 0 missed notes, got ${res.missedNoteIndices}`);
  assert.equal(res.shakuriCount, 0, `Flat voice should not trigger false shakuri, got ${res.shakuriCount}`);
  assert.ok(Math.abs(res.rhythmOffset) < 0.35, `Expected centered rhythmOffset, got ${res.rhythmOffset}`);
  assert.ok(res.stabilityScore >= 29.0, `Expected high stability >=29, got ${res.stabilityScore}`);
  assert.ok(res.totalScore >= 91.0, `Expected Grade S/SS >=91 for flat accurate voice, got ${res.totalScore}`);
});

test('[C-4 Regression] Aimless sinusoidal wandering in YouTube adaptive mode does NOT inflate to Grade S', () => {
  const ytSong = { songId: 'yt:dQw4w9WgXcQ', source: 'youtube', title: 'Test', durationSec: 30, notes: [] };
  const driftEngine = new KaraokeScoringEngine(ytSong, { adaptiveScale: 'chromatic' });
  const steadyEngine = new KaraokeScoringEngine(ytSong, { adaptiveScale: 'c_major' });

  for (let t = 0; t < 20; t += 0.02) {
    // Random/continuous sinusoidal drift across 7 semitones
    const driftMidi = 64 + Math.sin(t * 2.1) * 3.5 + Math.cos(t * 3.7) * 1.2;
    driftEngine.ingestFrame({
      timeSec: t,
      pitchHz: midiToHz(driftMidi),
      confidence: 0.9,
      rms: 0.06,
      db: -24,
    });

    // Clean discrete C-major melody with expressive dynamics
    const scale = [60, 62, 64, 67, 69, 67, 64, 60];
    const steadyMidi = scale[Math.floor(t / 1.0) % scale.length];
    const rms = 0.05 + 0.09 * Math.abs(Math.sin(t * 0.7));
    steadyEngine.ingestFrame({
      timeSec: t,
      pitchHz: midiToHz(steadyMidi),
      confidence: 0.95,
      rms,
      db: 20 * Math.log10(rms),
    });
  }

  const driftRes = driftEngine.computeFinalResult();
  const steadyRes = steadyEngine.computeFinalResult();
  assert.ok(driftRes.totalScore < 72, `Drifting aimless humming should score <72, got ${driftRes.totalScore}`);
  assert.ok(steadyRes.totalScore > driftRes.totalScore + 20, `Clean singing (${steadyRes.totalScore}) should beat drift (${driftRes.totalScore}) by >20`);
});

test('[H-4 Regression] Vibrato duration is framerate-independent across 30fps, 60fps, and 120fps', () => {
  const song = { songId: 'test:vib', source: 'preset', title: 'Vib', durationSec: 12, notes: [{ start: 0, end: 8, duration: 8, midi: 64 }] };
  const durations = [];
  for (const fps of [30, 60, 120]) {
    const eng = new KaraokeScoringEngine(song);
    const dt = 1 / fps;
    for (let t = 0; t <= 6.0; t += dt) {
      const vibOffset = Math.sin(t * Math.PI * 2 * 5.6) * 0.42;
      eng.ingestFrame({ timeSec: t, pitchHz: midiToHz(64 + vibOffset), confidence: 0.96, rms: 0.08, db: -22 });
    }
    durations.push(eng.computeFinalResult().vibratoTotalSec);
  }
  const spread = Math.max(...durations) - Math.min(...durations);
  assert.ok(spread < 0.7, `Expected framerate-independent vibrato durations, got ${durations.join(', ')}`);
});

test('JOYSOUND scoring engine rewards expressive vibrato/shakuri singing over off-key singing', () => {
  const song = PRESET_SONGS[0];
  const goodEngine = new KaraokeScoringEngine(song);
  const badEngine = new KaraokeScoringEngine(song);

  for (let t = 0; t < song.durationSec; t += 0.02) {
    const note = song.notes.find((n) => t >= n.start && t < n.end);
    if (note) {
      const rel = t - note.start;
      let offset = 0;
      // Musical shakuri on longer notes & vibrato on sustained notes
      if (note.duration >= 0.5 && rel < 0.16) offset = -1.25 * (1 - rel / 0.16);
      if (note.duration >= 0.75 && rel > 0.25) offset += Math.sin(t * Math.PI * 2 * 5.6) * 0.36;
      const rms = 0.04 + 0.14 * Math.abs(Math.sin(t * 0.8));
      const db = 20 * Math.log10(rms);

      goodEngine.ingestFrame({ timeSec: t, pitchHz: midiToHz(note.midi + offset), confidence: 0.95, rms, db });
      badEngine.ingestFrame({ timeSec: t, pitchHz: midiToHz(note.midi + 2.8), confidence: 0.9, rms: 0.04, db: -28 });
    }
  }

  const goodRes = goodEngine.computeFinalResult();
  const badRes = badEngine.computeFinalResult();

  assert.ok(goodRes.totalScore >= 92 && goodRes.totalScore <= 100, `Good expressive total should be 92..100, got ${goodRes.totalScore}`);
  assert.ok(goodRes.totalScore > badRes.totalScore + 25, `Good (${goodRes.totalScore}) should beat bad (${badRes.totalScore})`);
  assert.ok(goodRes.vibratoCount >= 1);
  assert.ok(goodRes.shakuriCount >= 1);
});

test('LRC lyric parser (no raw rubyHtml) and YouTube URL extractor handle standard formats', () => {
  const lrc = parseLrc('[00:01.50] <b>Line one</b>\n[00:05.250] Line two\nInvalid line');
  assert.equal(lrc.length, 2);
  assert.equal(lrc[0].start, 1.5);
  assert.equal(lrc[0].rubyHtml, undefined);

  assert.equal(extractYouTubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeId('https://youtu.be/dQw4w9WgXcQ?t=10'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeId('https://youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeId('dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeId('https://example.com/bad'), null);
});

test('YouTube auto key detection scores non-C-major songs (E Major / C# Minor) accurately and generates pitch bars', () => {
  const ytSong = { songId: 'yt:godknows001', source: 'youtube', title: 'God knows...', durationSec: 40, notes: [] };
  const engine = new KaraokeScoringEngine(ytSong, { adaptiveScale: 'auto' });

  // E Major / C# Minor phrase containing C#, D#, F#, G# (all penalized by hardcoded C major!)
  const phrase = [61, 63, 64, 66, 68, 66, 64, 61, 68, 71, 68, 66, 64, 63, 61];
  for (let t = 0; t < 15; t += 0.02) {
    const midi = phrase[Math.floor(t) % phrase.length];
    const rms = 0.04 + 0.12 * Math.abs(Math.sin(t * 0.7));
    engine.ingestFrame({
      timeSec: t,
      pitchHz: midiToHz(midi),
      confidence: 0.96,
      rms,
      db: 20 * Math.log10(rms),
    });
  }

  const res = engine.computeFinalResult();
  assert.ok(res.detectedKeyName.length > 0, 'Should detect musical key automatically');
  assert.ok(res.pitchAccuracyPct >= 92, `Expected >=92% pitch accuracy in E Maj/C# Min, got ${res.pitchAccuracyPct}% (key=${res.detectedKeyName})`);
  assert.ok(res.capturedNotes.length >= 10, `Expected >=10 captured YouTube pitch bars, got ${res.capturedNotes.length}`);
  assert.ok(res.totalScore >= 88, `Expected high score for accurate E Maj/C#m singing, got ${res.totalScore}`);
});

test('YouTube adaptive bars survive single-frame pitch flickers and coarse 250ms ticks without discarding history', () => {
  const ytSong = { songId: 'yt:flicker001', source: 'youtube', title: 'Flicker Test', durationSec: 30, notes: [] };

  // 1) Smooth 60fps with rapid single-frame pitch glitches (vibrato/AEC spikes)
  const smoothEngine = new KaraokeScoringEngine(ytSong, { adaptiveScale: 'auto' });
  const melody = [62, 65, 69, 67, 65, 62];
  let frameIdx = 0;
  for (let t = 0; t < 6.0; t += 0.016) {
    const baseMidi = melody[Math.floor(t) % melody.length];
    // Inject a 1-frame spike every 10 frames — 2-frame hysteresis must absorb it
    const midi = (frameIdx % 10 === 5) ? baseMidi + 3 : baseMidi;
    smoothEngine.ingestFrame({
      timeSec: t,
      pitchHz: midiToHz(midi),
      confidence: 0.72,
      rms: 0.008, // Quiet Bluetooth mic level
      db: -42,
    });
    frameIdx += 1;
  }
  assert.ok(
    smoothEngine.adaptiveBars.length >= 5,
    `Expected >=5 preserved historical adaptive bars with flicker absorption, got ${smoothEngine.adaptiveBars.length}`,
  );
  assert.ok(
    smoothEngine.adaptiveBars.length <= 12,
    `Single-frame flickers should not shatter bars into fragments (got ${smoothEngine.adaptiveBars.length})`,
  );

  // 2) Worst-case coarse ~250ms stepped clock ticks (old code dropped 100% of bars!)
  const coarseEngine = new KaraokeScoringEngine(ytSong, { adaptiveScale: 'c_major' });
  const coarseNotes = [60, 64, 67, 72];
  for (let step = 0; step < 16; step += 1) {
    const t = step * 0.25;
    const midi = coarseNotes[Math.floor(step / 4) % coarseNotes.length];
    // Simulate two frames per coarse step
    coarseEngine.ingestFrame({ timeSec: t, pitchHz: midiToHz(midi), confidence: 0.85, rms: 0.01, db: -40 });
    coarseEngine.ingestFrame({ timeSec: t, pitchHz: midiToHz(midi), confidence: 0.85, rms: 0.01, db: -40 });
  }
  assert.ok(
    coarseEngine.adaptiveBars.length >= 3,
    `Coarse 250ms stepped YouTube clock must still retain historical pitch bars, got ${coarseEngine.adaptiveBars.length}`,
  );
});

test('YouTubeStagePlayer interpolates smoothly between coarse 250ms ticks and honors seeks', async () => {
  const { YouTubeStagePlayer } = await import('../src/ui/youtubePlayer.js');
  const yt = new YouTubeStagePlayer('dummy');
  let rawTime = 10.0;
  yt.ready = true;
  yt.isPlaying = true;
  yt.player = { getCurrentTime: () => rawTime };
  yt.resetClock(rawTime);

  const origNow = performance.now;
  let fakeNow = 1000;
  performance.now = () => fakeNow;
  try {
    yt.resetClock(10.0);
    const t0 = yt.getCurrentTime();
    fakeNow = 1080; // 80ms later, raw YouTube time STILL stuck at 10.0
    const t1 = yt.getCurrentTime();
    fakeNow = 1160; // 160ms later, raw STILL 10.0
    const t2 = yt.getCurrentTime();
    assert.ok(t1 > t0 + 0.07 && t1 < t0 + 0.09, `Expected smooth +80ms interpolation, got ${t1 - t0}`);
    assert.ok(t2 > t1 + 0.07 && t2 < t1 + 0.09, `Expected smooth +160ms interpolation, got ${t2 - t1}`);

    // Coarse tick arrives at 250ms slightly lagging (10.24 vs interpolated 10.25) -> monotonic, no backward jump
    fakeNow = 1250;
    rawTime = 10.24;
    const t3 = yt.getCurrentTime();
    assert.ok(t3 >= t2, `Clock must stay monotonic across minor tick jitter (${t3} < ${t2})`);

    // Explicit backward seek by user (-5s) snaps immediately
    fakeNow = 1300;
    rawTime = 5.0;
    const tSeekBack = yt.getCurrentTime();
    assert.equal(tSeekBack, 5.0, `Expected backward seek snap to 5.0, got ${tSeekBack}`);
  } finally {
    performance.now = origNow;
  }
});

test('Polyphonic FFT melody extractor tracks center-panned vocal over bass/wide chords/drums and rejects pure noise', async () => {
  const { extractPolyphonicMelodyNotes, fftRadix2, getHannWindow, detectPitchFromDbSpectrum } = await import('../src/audio/spectralPitch.js');
  const sr = 48000;
  const durSec = 4.0;
  const total = sr * durSec;
  const left = new Float32Array(total);
  const right = new Float32Array(total);

  // Deterministic PRNG for snare/hi-hat broadband noise
  let seed = 1234567;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  // Hatsune Miku-style dense mix: bass C2/G2 + wide stereo synth chord + noise percussion + center vocal C5-E5-G5-A5
  const vocalSeq = [72, 76, 79, 81]; // C5, E5, G5, A5 (1s each)
  for (let i = 0; i < total; i++) {
    const t = i / sr;
    const step = Math.min(3, Math.floor(t));
    const vFreq = midiToHz(vocalSeq[step]);
    // Rich center-panned vocal (fundamental + harmonics)
    const vocal = 0.24 * Math.sin(2 * Math.PI * vFreq * t)
      + 0.14 * Math.sin(2 * Math.PI * vFreq * 2 * t)
      + 0.08 * Math.sin(2 * Math.PI * vFreq * 3 * t);
    // Low bass accompaniment (MIDI 36/43 = C2/G2)
    const bFreq = midiToHz(step % 2 === 0 ? 36 : 43);
    const bass = 0.28 * Math.sin(2 * Math.PI * bFreq * t) + 0.12 * Math.sin(2 * Math.PI * bFreq * 2 * t);
    // Wide stereo detuned synth chords (hard-panned L vs R)
    const chordL = 0.20 * Math.sin(2 * Math.PI * midiToHz(55) * t) + 0.15 * Math.sin(2 * Math.PI * midiToHz(60) * t);
    const chordR = 0.20 * Math.sin(2 * Math.PI * midiToHz(59) * t) + 0.15 * Math.sin(2 * Math.PI * midiToHz(64) * t);
    // Broadband percussion noise
    const noise = 0.09 * rand();

    left[i] = vocal + bass + chordL + noise;
    right[i] = vocal + bass + chordR - noise;
  }

  const extracted = await extractPolyphonicMelodyNotes({ left, right, sampleRate: sr });
  assert.ok(extracted.notes.length >= 4, `Expected >=4 extracted vocal bars across dense mix, got ${extracted.notes.length}`);

  // Confirm detected bars match the vocal octave (C5-A5: 72-81), NOT low bass (C3: 48)
  const midis = extracted.notes.map((n) => n.midi);
  const matchedTargets = vocalSeq.filter((target) => midis.some((m) => Math.abs(m - target) <= 1));
  assert.ok(
    matchedTargets.length >= 3,
    `Expected >=3/4 vocal notes (72,76,79,81) accurately extracted, got midis=[${midis.join(',')}]`,
  );

  // Pure white noise must NOT generate hallucinated pitch bars
  const noiseL = new Float32Array(sr * 2);
  for (let i = 0; i < noiseL.length; i++) noiseL[i] = 0.15 * rand();
  const noiseRes = await extractPolyphonicMelodyNotes({ left: noiseL, right: noiseL, sampleRate: sr });
  assert.equal(noiseRes.notes.length, 0, `Pure white noise should yield 0 fake bars, got ${noiseRes.notes.length}`);

  // Live AnalyserNode dB spectrum fallback accurately detects E5 (MIDI 76) embedded in chords + noise
  const n = 4096;
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  const win = getHannWindow(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const sig = 0.25 * Math.sin(2 * Math.PI * midiToHz(76) * t)
      + 0.15 * Math.sin(2 * Math.PI * midiToHz(76) * 2 * t)
      + 0.12 * Math.sin(2 * Math.PI * midiToHz(48) * t)
      + 0.08 * rand();
    re[i] = sig * win[i];
  }
  fftRadix2(re, im);
  const dbBins = new Float32Array(n / 2);
  for (let k = 0; k < dbBins.length; k++) {
    const mag = Math.hypot(re[k], im[k]) / (n * 0.5);
    dbBins[k] = mag > 1e-8 ? 20 * Math.log10(mag) : -120;
  }
  const specHit = detectPitchFromDbSpectrum(dbBins, new Float32Array(dbBins.length), sr, n);
  assert.ok(specHit !== null, 'Live dB spectrum fallback should detect melody pitch in polyphonic frame');
  assert.ok(Math.abs(specHit.midi - 76) <= 0.6, `Expected ~MIDI 76 (E5), got ${specHit.midi}`);

  // Quiet sub-threshold audio still preserves real non-zero rms for live mic meter visibility
  const quiet = synthesizeSine(440, sr, 4096, 0.005);
  const qRes = detectPitchYIN(quiet, sr, { rmsThreshold: 0.012 });
  assert.equal(qRes.pitchHz, null);
  assert.ok(qRes.rms > 0.002, `Expected preserved non-zero rms for mic meter, got ${qRes.rms}`);
});

test('YouTube adaptive pitch bars move vertically on glissandos & alternating semitones while ignoring 1-frame spikes', () => {
  const ytSong = { songId: 'yt:gliss001', source: 'youtube', title: 'Gliss Test', durationSec: 20, notes: [] };
  const eng = new KaraokeScoringEngine(ytSong, { adaptiveScale: 'chromatic' });

  // Hold MIDI 52 (E3) for 0.4s with a single 1-frame spike to 60 (must be absorbed -> stay on 52)
  let t = 0;
  for (let i = 0; i < 25; i++) {
    const m = i === 12 ? 60 : 52;
    eng.ingestFrame({ timeSec: t, pitchHz: midiToHz(m), confidence: 0.9, rms: 0.05, db: -26 });
    t += 0.016;
  }
  assert.equal(eng.currentAdaptiveBar?.midi, 52, 'Isolated 1-frame spike must stay on MIDI 52');

  // Now climb smoothly through alternating boundary notes 56, 57, 56, 57... (old pendingBarMidi stayed stuck on 52!)
  for (let i = 0; i < 30; i++) {
    const m = i % 2 === 0 ? 56 : 57;
    eng.ingestFrame({ timeSec: t, pitchHz: midiToHz(m), confidence: 0.9, rms: 0.05, db: -26 });
    t += 0.016;
  }
  assert.ok(
    eng.currentAdaptiveBar && eng.currentAdaptiveBar.midi >= 56,
    `Expected bar to move up to 56/57 on alternating boundary notes, got ${eng.currentAdaptiveBar?.midi}`,
  );
  assert.ok(
    eng.adaptiveBars.some((b) => b.midi === 52),
    'Original MIDI 52 bar should remain finalized in history',
  );
});

test('Live Blackman-window FFT fallback detects dense 7-chord speaker mix >=90% while rejecting pink/room noise', async () => {
  const { fftRadix2, detectPitchFromDbSpectrum } = await import('../src/audio/spectralPitch.js');
  const sr = 48000;
  const n = 4096;
  const blackman = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (2 * Math.PI * i) / (n - 1);
    blackman[i] = 0.42 - 0.5 * Math.cos(x) + 0.08 * Math.cos(2 * x);
  }
  const saw = (f, t) => 0.4 * Math.sin(2 * Math.PI * f * t)
    + 0.25 * Math.sin(4 * Math.PI * f * t)
    + 0.15 * Math.sin(6 * Math.PI * f * t);
  let seed = 1337;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  const dbBins = new Float32Array(n / 2);
  const magScratch = new Float32Array(n / 2);
  const evalFrames = (fn, count = 20) => {
    let hits = 0;
    for (let f = 0; f < count; f++) {
      const re = new Float32Array(n);
      const im = new Float32Array(n);
      for (let i = 0; i < n; i++) re[i] = fn((f * 2048 + i) / sr) * blackman[i];
      fftRadix2(re, im);
      for (let k = 0; k < n / 2; k++) {
        const m = Math.hypot(re[k], im[k]) / (n * 0.42);
        dbBins[k] = m > 1e-8 ? 20 * Math.log10(m) : -120;
      }
      if (detectPitchFromDbSpectrum(dbBins, magScratch, sr, n)) hits += 1;
    }
    return hits;
  };

  // Dense 7-note chorus + loud noise should pass almost every frame (old mean floor dropped ~47%!)
  const chordHits = evalFrames((t) => {
    let s = 0.08 * saw(midiToHz(74), t) + 0.14 * rand();
    for (const m of [46, 53, 58, 61, 65, 68, 70]) s += 0.06 * saw(midiToHz(m), t);
    return s;
  });
  assert.ok(chordHits >= 18, `Expected >=18/20 detections on dense 7-chord speaker mix, got ${chordHits}/20`);

  // Broadband ambient noise must stay almost completely silent
  const noiseHits = evalFrames((t) => 0.12 * rand() + 0.03 * rand() * Math.sin(t * 200));
  assert.ok(noiseHits <= 1, `Ambient broadband noise should yield <=1/20 spurious frames, got ${noiseHits}/20`);
});

test('PitchStageRenderer actually paints visible adaptive bars across distinct vertical y positions', async () => {
  const { PitchStageRenderer } = await import('../src/ui/pitchCanvas.js');
  const drawnBars = [];
  const makeCtx = () => ({
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: '',
    textBaseline: '',
    globalAlpha: 1,
    setTransform() {},
    clearRect() {},
    createLinearGradient() { return { addColorStop() {} }; },
    createRadialGradient() { return { addColorStop() {} }; },
    fillRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    rect() {},
    clip() {},
    arc() {},
    quadraticCurveTo() {},
    roundRect(x, y, w, h) { this._last = { x, y, w, h }; },
    fill() {
      if (this._last && this._last.h >= 8 && this._last.h <= 14 && this._last.x >= 30) {
        drawnBars.push({ ...this._last, color: this.fillStyle });
      }
      this._last = null;
    },
    stroke() {},
    fillText() {},
    measureText(s) { return { width: s.length * 6 }; },
    setLineDash() {},
    save() {},
    restore() {},
  });
  const staffCtx = makeCtx();
  const fakeCanvas = {
    width: 0,
    height: 0,
    getBoundingClientRect: () => ({ width: 353, height: 112 }),
    getContext: () => staffCtx,
  };
  const origWin = globalThis.window;
  globalThis.window = { devicePixelRatio: 1 };
  try {
    const song = { songId: 'yt:drawtest', source: 'youtube', title: 'Test', durationSec: 30, notes: [], lyrics: [] };
    const eng = new KaraokeScoringEngine(song, { adaptiveScale: 'c_major' });
    const seq = [60, 64, 67, 72]; // C4, E4, G4, C5 (+12 semitones climb!)
    let lastFrame = null;
    for (let t = 0; t < 2.4; t += 0.02) {
      const m = seq[Math.min(3, Math.floor(t / 0.6))];
      lastFrame = eng.ingestFrame({ timeSec: t, pitchHz: midiToHz(m), confidence: 0.92, rms: 0.06, db: -24 });
    }
    const renderer = new PitchStageRenderer(fakeCanvas, null, null);
    renderer.reset(song);
    renderer.renderPitchStaff(2.4, 0.016, song, eng, lastFrame, 0, null, 0.06, '', '', '');
    assert.ok(drawnBars.length >= 4, `Expected >=4 drawn adaptive pitch bars, got ${drawnBars.length}`);
    const ys = drawnBars.map((b) => b.y);
    const spreadY = Math.max(...ys) - Math.min(...ys);
    assert.ok(spreadY >= 35, `Expected dramatic vertical bar spread >=35px across C4-C5, got ${spreadY.toFixed(1)}px`);
  } finally {
    globalThis.window = origWin;
  }
});

test('PwaManager enters fullscreen + locks landscape, unlocks on exit, and respects manual exit', async () => {
  const { PwaManager } = await import('../src/ui/pwaManager.js');
  const origWin = globalThis.window;
  const origDoc = globalThis.document;
  const calls = [];
  const docListeners = {};
  let fsEl = null;

  globalThis.window = {
    location: { protocol: 'http:', hostname: 'example.com' },
    addEventListener() {},
    matchMedia: () => ({ matches: false }),
    screen: {
      orientation: {
        lock: async (mode) => { calls.push(`lock:${mode}`); },
        unlock: () => { calls.push('unlock'); },
      },
    },
  };
  globalThis.document = {
    readyState: 'complete',
    body: { classList: { toggle() {} } },
    get fullscreenElement() { return fsEl; },
    documentElement: {
      requestFullscreen: async (opts) => {
        calls.push(`reqFs:${opts?.navigationUI}`);
        fsEl = globalThis.document.documentElement;
        docListeners.fullscreenchange?.();
      },
    },
    exitFullscreen: async () => {
      calls.push('exitFs');
      fsEl = null;
      docListeners.fullscreenchange?.();
    },
    addEventListener(type, fn) { docListeners[type] = fn; },
  };

  try {
    const mgr = new PwaManager({});
    mgr.enterFullscreenLandscape({ force: true });
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(calls.slice(0, 2), ['reqFs:hide', 'lock:landscape']);

    // Simulate user pressing ESC -> exits fullscreen, unlocks orientation, suppresses auto-reenter
    fsEl = null;
    docListeners.fullscreenchange();
    assert.equal(mgr.userExitedFullscreen, true);
    assert.ok(calls.includes('unlock'));

    const beforeLen = calls.length;
    mgr.enterFullscreenLandscape(); // non-forced must respect user exit
    assert.equal(calls.length, beforeLen);

    // Programmatic reset + exit should NOT mark userExitedFullscreen
    mgr.resetUserExitFlag();
    mgr.enterFullscreenLandscape({ force: true });
    await new Promise((r) => setTimeout(r, 0));
    await mgr.exitFullscreenAndUnlock();
    assert.equal(mgr.userExitedFullscreen, false);

    // Nested iframe fullscreen must NOT corrupt app fullscreen state or userExitedFullscreen
    fsEl = { tagName: 'IFRAME' };
    docListeners.fullscreenchange();
    assert.equal(mgr.isFullscreen(), false);
    fsEl = null;
    docListeners.fullscreenchange();
    assert.equal(mgr.userExitedFullscreen, false);

    // Dual fullscreenchange + webkitfullscreenchange fires callback only once
    let cbCount = 0;
    mgr.onFullscreenChange = () => { cbCount += 1; };
    fsEl = globalThis.document.documentElement;
    docListeners.fullscreenchange();
    docListeners.webkitfullscreenchange();
    assert.equal(cbCount, 1);
    await mgr.exitFullscreenAndUnlock();

    // Pending requestFullscreen cancelled before resolving -> must self-exit and NOT lock landscape
    let resolvePendingFs;
    globalThis.document.documentElement.requestFullscreen = () => new Promise((res) => { resolvePendingFs = res; });
    const callsBeforeRace = calls.length;
    mgr.enterFullscreenLandscape({ force: true });
    await mgr.exitFullscreenAndUnlock(); // user backed out while requestFullscreen was still in flight
    fsEl = globalThis.document.documentElement;
    resolvePendingFs();
    await new Promise((r) => setTimeout(r, 0));
    const raceCalls = calls.slice(callsBeforeRace);
    assert.ok(!raceCalls.includes('lock:landscape'), `Cancelled requestFullscreen must not lock landscape: ${raceCalls}`);
    assert.ok(raceCalls.includes('exitFs'), `Cancelled requestFullscreen must self-exit: ${raceCalls}`);

    // Pending orientation.lock cancelled mid-flight -> must immediately unlock upon resolve
    let resolvePendingLock;
    globalThis.document.documentElement.requestFullscreen = async () => {
      fsEl = globalThis.document.documentElement;
      docListeners.fullscreenchange();
    };
    globalThis.window.screen.orientation.lock = () => new Promise((res) => { resolvePendingLock = res; });
    const callsBeforeLockRace = calls.length;
    mgr.enterFullscreenLandscape({ force: true });
    await new Promise((r) => setTimeout(r, 0));
    await mgr.exitFullscreenAndUnlock();
    resolvePendingLock();
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(calls.slice(callsBeforeLockRace).includes('unlock'), 'Stale orientation.lock must unlock on resolve');
  } finally {
    globalThis.window = origWin;
    globalThis.document = origDoc;
  }
});
