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

