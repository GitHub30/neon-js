/**
 * NEON SCORE — Main Application Controller (Hardened + Code-Split for Lighthouse 100/100)
 *
 * Performance & Adversarial Hardening:
 *  - Dynamic import() code splitting for Stage/Audio DSP, Result, Ranking, and File Analyzer
 *  - Zero-CLS static shell hydration (default lang matches <html lang="ja"> unless saved/?lang=)
 *  - [C-2] Sticky state.usedDemoMode blocks Demo Bot submissions to National Ranking
 *  - [H-5] YouTube mic auto-start on iframe play, getDuration() sync, embed error notice, no restart race
 *  - [H-6] Monotonic resultToken + surgical patchNationalStatsDom() (no null crash or double wipe)
 *  - [H-7] Clears lyric dataset.lineIdx on song switch & scopes LRC explicitly
 *  - [H-8] AbortController cancels superseded media analyses; suspends/resumes MediaVocalCutGraph
 *  - [H-10] Explicit Login opens official Google renderButton dialog
 *  - [H-11] Handles #stage PWA shortcut
 *  - [M-5] rankingFetchSeq race guard + fresh popularSongs + validated songId
 *  - [M-7] ArrowLeft/ArrowRight tablist keyboard navigation
 *  - [L-6] Double-click guard on YouTube song cards
 */

import { APP_CONFIG } from './config.js';
import { LANGUAGES, FLAG_SVGS } from './i18n/flags.js';
import { TRANSLATIONS } from './i18n/translations.js';
import { PRESET_SONGS } from './data/presetSongs.js';
import { GoogleOneTapManager } from './ui/authGoogle.js';
import { PwaManager } from './ui/pwaManager.js';
import {
  fetchRankings,
  fetchPopularSongs,
  fetchSongStats,
  submitScore,
  searchYouTube,
  fetchYouTubeVideo,
  fetchPitchMap,
  savePitchMap,
  fetchSyncedLyrics,
} from './api/client.js';

const HISTORY_STORAGE_KEY = 'neon_score_local_history';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeGetItem(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function safeSetItem(key, value) {
  try { localStorage.setItem(key, value); } catch { /* ignore */ }
}

function safeRemoveItem(key) {
  try { localStorage.removeItem(key); } catch { /* ignore */ }
}

function resolveInitialLang() {
  const params = new URLSearchParams(window.location.search);
  const urlLang = params.get('lang');
  if (urlLang && APP_CONFIG.SUPPORTED_LANGS.includes(urlLang)) return urlLang;
  const saved = safeGetItem('neon_lang');
  if (saved && APP_CONFIG.SUPPORTED_LANGS.includes(saved)) return saved;
  return APP_CONFIG.DEFAULT_LANG;
}

// Lazy-loaded module handles
let stageDepsPromise = null;
let resultModPromise = null;
let rankingModPromise = null;
let uploadModPromise = null;

function loadStageDeps() {
  if (!stageDepsPromise) {
    stageDepsPromise = Promise.all([
      import('./audio/pitchDetector.js'),
      import('./audio/scoringEngine.js'),
      import('./audio/micController.js'),
      import('./audio/synthBacking.js'),
      import('./ui/pitchCanvas.js'),
      import('./ui/youtubePlayer.js'),
    ]).then(([pitchMod, scoreMod, micMod, synthMod, canvasMod, ytMod]) => ({
      midiToHz: pitchMod.midiToHz,
      midiToNoteName: pitchMod.midiToNoteName,
      KaraokeScoringEngine: scoreMod.KaraokeScoringEngine,
      MicController: micMod.MicController,
      SynthBackingPlayer: synthMod.SynthBackingPlayer,
      PitchStageRenderer: canvasMod.PitchStageRenderer,
      YouTubeStagePlayer: ytMod.YouTubeStagePlayer,
      extractYouTubeId: ytMod.extractYouTubeId,
    }));
  }
  return stageDepsPromise;
}

function loadResultMod() {
  if (!resultModPromise) resultModPromise = import('./ui/resultView.js');
  return resultModPromise;
}

function loadRankingMod() {
  if (!rankingModPromise) rankingModPromise = import('./ui/rankingView.js');
  return rankingModPromise;
}

function loadUploadMod() {
  if (!uploadModPromise) uploadModPromise = import('./audio/fileAnalyzer.js');
  return uploadModPromise;
}

const state = {
  lang: resolveInitialLang(),
  theme: document.documentElement.getAttribute('data-theme') || 'dark',
  view: 'sing',
  user: null,

  // Song & stage
  activeSong: null,
  keyShift: 0,
  echoEnabled: false,
  highSensitivity: true,
  suspendedNoticeActive: false,
  micEndedNoticeActive: false,
  guideMelodyEnabled: true,
  demoSingerMode: false,
  usedDemoMode: false,
  trainingMissedSet: null,
  stagePlaying: false,
  rafId: null,
  stageOpenSeq: 0,

  // Lazily instantiated audio/media objects
  stageDeps: null,
  mic: null,
  engine: null,
  renderer: null,
  synthPlayer: null,
  ytPlayer: null,
  localObjectUrl: null,
  vocalCutGraph: null,

  // Upload staging
  pendingUpload: null,
  pendingUploadLrc: [],
  pendingUploadLrcName: '',
  uploadAbortCtrl: null,

  // Result & National Ranking
  resultToken: 0,
  lastResult: null,
  lastNationalStats: null,
  submissionState: { submitting: false, submitted: false, error: null },
  pitchMapState: { saving: false, saved: false, error: null },
  rankingTab: 'overall',
  rankingSongId: PRESET_SONGS[0].songId,
  rankingData: null,
  popularSongs: [],
  rankingLoading: false,
  rankingError: null,
  rankingFetchSeq: 0,
};

let authManager = null;
let pwaManager = null;

function getT() {
  return TRANSLATIONS[state.lang] || TRANSLATIONS.ja;
}

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el && value != null) el.textContent = value;
}

/* ============================================================================
   LANGUAGE DROPDOWN (Inline SVG Flags) & I18N SYNC
   ============================================================================ */
function setupLangDropdown() {
  const trigger = document.getElementById('lang-trigger');
  const listbox = document.getElementById('lang-listbox');

  function renderOptions() {
    listbox.innerHTML = LANGUAGES.map((l) => `
      <li role="option" class="lang-option" tabindex="-1" data-lang="${l.code}" aria-selected="${l.code === state.lang}">
        ${FLAG_SVGS[l.code]}
        <span>${escapeHtml(l.nativeName)}</span>
      </li>
    `).join('');

    listbox.querySelectorAll('.lang-option').forEach((opt) => {
      opt.addEventListener('click', () => {
        selectLanguage(opt.dataset.lang);
        closeMenu();
        trigger.focus();
      });
    });
  }

  function openMenu() {
    renderOptions();
    // Prevent off-screen clipping on mobile when trigger sits near left edge
    const rect = trigger.getBoundingClientRect();
    const menuWidth = 180;
    if (rect.right < menuWidth + 12) {
      listbox.style.left = '0';
      listbox.style.right = 'auto';
    } else {
      listbox.style.left = 'auto';
      listbox.style.right = '0';
    }
    listbox.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    const selected = listbox.querySelector('[aria-selected="true"]') || listbox.firstElementChild;
    selected?.focus();
  }

  function closeMenu() {
    listbox.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
  }

  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    if (listbox.hidden) openMenu();
    else closeMenu();
  });

  listbox.addEventListener('keydown', (e) => {
    const items = [...listbox.querySelectorAll('.lang-option')];
    const idx = items.indexOf(document.activeElement);
    if (e.key === 'Escape') {
      closeMenu();
      trigger.focus();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(idx + 1) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(idx - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const lang = document.activeElement?.dataset?.lang;
      if (lang) {
        selectLanguage(lang);
        closeMenu();
        trigger.focus();
      }
    }
  });

  document.addEventListener('click', (e) => {
    if (!listbox.hidden && !e.target.closest('#lang-dropdown')) {
      closeMenu();
    }
  });
}

function selectLanguage(langCode) {
  if (!APP_CONFIG.SUPPORTED_LANGS.includes(langCode)) return;
  state.lang = langCode;
  safeSetItem('neon_lang', langCode);
  const url = new URL(window.location.href);
  if (langCode === APP_CONFIG.DEFAULT_LANG) url.searchParams.delete('lang');
  else url.searchParams.set('lang', langCode);
  window.history.replaceState({}, '', url.toString());
  applyTranslations(true);
}

function applyTranslations(forceDomRefresh = false) {
  const t = getT();
  const langMeta = LANGUAGES.find((l) => l.code === state.lang) || LANGUAGES[0];

  document.documentElement.lang = state.lang;
  document.title = t.metaTitle;
  document.querySelector('meta[name="description"]')?.setAttribute('content', t.metaDesc);
  document.querySelector('meta[property="og:locale"]')?.setAttribute('content', langMeta.locale);

  // Skip redundant initial DOM writes when static JA shell already matches -> 0ms blocking & 0.000 CLS
  if (!forceDomRefresh && state.lang === 'ja') {
    updateThemeButtonLabel();
    updateFullscreenButtonLabel(pwaManager?.isFullscreen() || false);
    renderAuthSlot();
    renderYtQuickChips(t);
    renderFaqList(t);
    bindPresetButtons();
    return;
  }

  document.getElementById('lang-current-flag').innerHTML = FLAG_SVGS[state.lang];
  document.getElementById('lang-current-label').textContent = langMeta.label;
  document.getElementById('lang-trigger').setAttribute('aria-label', t.langMenuLabel);

  setText('nav-btn-sing', t.navSing);
  setText('nav-btn-ranking', t.navRanking);
  setText('nav-btn-history', t.navHistory);
  setText('nav-btn-guide', t.navGuide);
  setText('btn-install-pwa', t.installPwa);
  setText('modal-google-title', t.modalGoogleTitle);
  updateThemeButtonLabel();
  updateFullscreenButtonLabel(pwaManager?.isFullscreen() || false);
  renderAuthSlot();

  setText('hero-heading', t.heroTitle);
  setText('hero-subtitle', t.heroSubtitle);
  setText('fact-privacy', t.heroStatPrivacy);
  setText('fact-fps', t.heroStatFps);
  setText('fact-ranking', t.heroStatRanking);
  setText('source-section-heading', t.songSectionTitle);
  setText('tab-preset', t.tabPreset);
  setText('tab-youtube', t.tabYoutube);
  setText('tab-upload', t.tabUpload);
  setText('preset-hint', t.presetHint);
  setText('yt-mode-info', t.ytModeInfo);
  setText('btn-yt-search', t.ytSearchBtn);
  document.getElementById('yt-query-input')?.setAttribute('placeholder', t.ytSearchPlaceholder);
  setText('yt-scale-label', t.ytScaleLabel);
  renderScaleOptions(t);
  renderYtQuickChips(t);

  setText('upload-drop-title', t.uploadDropTitle);
  setText('upload-drop-sub', t.uploadDropSub);
  setText('btn-upload-choose', t.uploadChooseBtn);
  setText(
    'btn-upload-lrc',
    state.pendingUploadLrcName
      ? `✓ ${state.pendingUploadLrcName} (${state.pendingUploadLrc.length})`
      : t.uploadLrcBtn,
  );
  setText('label-vocal-cut', t.uploadVocalCut);
  setText('btn-upload-start', t.uploadStartBtn);

  // Rubric Table full 5-language translation ([M-1])
  setText('th-axis', t.rubricColAxis);
  setText('th-weight', t.rubricColWeight);
  setText('th-basis', t.rubricColBasis);
  const tbody = document.getElementById('rubric-tbody');
  if (tbody && t.rubricRows) {
    tbody.innerHTML = t.rubricRows.map(([axis, weight, basis]) => `
      <tr><td>${escapeHtml(axis)}</td><td>${escapeHtml(weight)}</td><td>${escapeHtml(basis)}</td></tr>
    `).join('');
  }

  // Stage labels
  setText('btn-stage-back', `← ${t.stageBackSelect}`);
  setText('btn-stop-score', t.stageStopAndScore);
  setText('btn-stage-restart', t.stageRestart);
  setText('btn-mic-toggle', state.mic?.active && state.mic?.mode === 'mic' ? t.stageMicActive : t.stageMicEnable);
  setText('btn-tab-audio', state.mic?.active && state.mic?.mode === 'tab' ? t.stageTabAudioActive : t.stageTabAudio);
  setText('label-demo-singer', t.stageMicDemo);
  setText('label-mic-level', t.stageMicLevel);
  setText('label-key', t.stageKeyLabel);
  setText('label-echo', t.stageEchoLabel);
  setText('label-mic-boost', t.stageMicBoost);
  setText('label-guide-melody', t.stageGuideLabel);
  setText('label-stage-vocal-cut', t.uploadVocalCut);
  setText('btn-toggle-bar-pos', t.stageBarPos);
  setText('label-pitch-graph', t.stagePitchGraph);
  setText('lbl-live-kobushi', t.techKobushi);
  setText('lbl-live-shakuri', t.techShakuri);
  setText('lbl-live-vibrato', t.techVibrato);
  setText('training-banner', t.trainingActiveBanner);
  updateStagePlayStatus();

  setText('guide-inline-heading', t.guideTitle);
  setText('guide-inline-intro', t.guideIntro);
  setText('guide-page-heading', t.guideTitle);
  setText('guide-page-intro', t.guideIntro);
  setText('faq-heading', t.faqTitle);
  setText('history-heading', t.historyTitle);
  setText('btn-clear-history', t.historyClear);
  setText('footer-copy', t.footerCopy);

  renderPresetSongs();
  renderFaqList(t);
  if (state.view === 'history') renderHistoryView();
  if (state.view === 'ranking') renderCurrentRanking();
  if (state.view === 'result' && state.lastResult && state.activeSong) {
    renderCurrentResult();
  }
}

function renderScaleOptions(t) {
  document.querySelector('.primary-nav')?.setAttribute('aria-label', t.navAriaLabel || 'Navigation');
  document.querySelector('.source-tabs')?.setAttribute('aria-label', t.sourceTabsAriaLabel || 'Song source');
  const sel = document.getElementById('yt-scale-select');
  if (!sel) return;
  const val = sel.value || 'auto';
  const labels = {
    auto: t.scaleAuto,
    c_major: t.scaleCMajor,
    g_major: t.scaleGMajor,
    f_major: t.scaleFMajor,
    d_major: t.scaleDMajor,
    pentatonic: t.scalePentatonic,
    chromatic: t.scaleChromatic,
  };
  for (const opt of sel.options) {
    if (labels[opt.value]) opt.textContent = labels[opt.value];
  }
  sel.value = val;
}

function renderYtQuickChips(t) {
  const wrap = document.getElementById('yt-quick-chips');
  if (!wrap) return;
  wrap.innerHTML = (t.ytQuickChips || []).map((q) => `
    <button type="button" class="chip-btn" data-yt-chip="${escapeHtml(q)}">${escapeHtml(q)}</button>
  `).join('');
  wrap.querySelectorAll('[data-yt-chip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = document.getElementById('yt-query-input');
      input.value = btn.dataset.ytChip;
      runYouTubeSearch(btn.dataset.ytChip);
    });
  });
}

function renderFaqList(t) {
  const list = document.getElementById('faq-list');
  if (!list) return;
  list.innerHTML = (t.faq || []).map((item, i) => `
    <details class="faq-item"${i === 0 ? ' open' : ''}>
      <summary>${escapeHtml(item.q)}</summary>
      <p>${escapeHtml(item.a)}</p>
    </details>
  `).join('');
}

/* ============================================================================
   THEME, FULLSCREEN & AUTH UI
   ============================================================================ */
function toggleTheme() {
  state.theme = state.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', state.theme);
  document.getElementById('meta-theme-color')?.setAttribute(
    'content',
    state.theme === 'light' ? '#F5F7FA' : '#0B0E14',
  );
  safeSetItem('neon_theme', state.theme);
  updateThemeButtonLabel();
}

function updateThemeButtonLabel() {
  const t = getT();
  const btn = document.getElementById('btn-theme-toggle');
  const sun = document.getElementById('theme-icon-sun');
  const moon = document.getElementById('theme-icon-moon');
  const isDark = state.theme === 'dark';
  if (sun) sun.hidden = !isDark;
  if (moon) moon.hidden = isDark;
  const label = isDark ? t.themeLight : t.themeDark;
  btn?.setAttribute('aria-label', label);
  btn?.setAttribute('title', label);
}

const FS_ENTER_PATH = 'M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3';
const FS_EXIT_PATH = 'M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3';

function updateFullscreenButtonLabel(isFs) {
  const t = getT();
  const label = isFs ? t.fullscreenExit : t.fullscreenEnter;
  const pathD = isFs ? FS_EXIT_PATH : FS_ENTER_PATH;
  for (const id of ['btn-fullscreen', 'btn-stage-fullscreen']) {
    const btn = document.getElementById(id);
    if (!btn) continue;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
    btn.setAttribute('aria-pressed', String(Boolean(isFs)));
    btn.querySelector('svg path')?.setAttribute('d', pathD);
  }
}

function triggerStageFullscreenLandscape() {
  state.pendingStageFs = true;
  pwaManager?.resetUserExitFlag();
  pwaManager?.enterFullscreenLandscape({ force: true });
}

function renderAuthSlot() {
  const slot = document.getElementById('auth-slot');
  const t = getT();
  if (!slot) return;

  if (state.user) {
    const initial = (state.user.name || 'U').slice(0, 1).toUpperCase();
    slot.innerHTML = `
      <div class="user-chip">
        ${state.user.picture
          ? `<img class="user-avatar" src="${escapeHtml(state.user.picture)}" alt="" width="28" height="28" referrerpolicy="no-referrer">`
          : `<span class="user-avatar" aria-hidden="true">${escapeHtml(initial)}</span>`
        }
        <span class="user-chip-name">${escapeHtml(state.user.name)}</span>
        <button type="button" class="btn btn-sm btn-ghost" id="btn-google-logout">${escapeHtml(t.logout)}</button>
      </div>
    `;
    slot.querySelector('#btn-google-logout')?.addEventListener('click', () => authManager?.signOut());
  } else {
    slot.innerHTML = `<button type="button" class="btn btn-sm btn-primary" id="btn-google-login">${escapeHtml(t.loginGoogle)}</button>`;
    slot.querySelector('#btn-google-login')?.addEventListener('click', () => {
      authManager?.openSignInDialog();
    });
  }
}

/* ============================================================================
   VIEW ROUTING
   ============================================================================ */
function switchView(viewName) {
  if (viewName !== 'stage' && (state.view === 'stage' || state.pendingStageFs)) {
    if (state.view === 'stage') stopStagePlayback();
    state.stageOpenSeq += 1;
    state.pendingStageFs = false;
    pwaManager?.exitFullscreenAndUnlock();
  } else if (viewName === 'stage') {
    state.pendingStageFs = false;
  }
  state.view = viewName;
  document.body.classList.toggle('in-stage-view', viewName === 'stage');

  document.querySelectorAll('.view-section').forEach((sec) => {
    const match = sec.id === `view-${viewName}`;
    sec.hidden = !match;
    sec.classList.toggle('active', match);
  });

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });

  if (viewName === 'ranking') {
    loadRankingData();
  } else if (viewName === 'history') {
    renderHistoryView();
  }
  window.scrollTo({ top: 0, behavior: 'instant' });
}

/* ============================================================================
   SONG SOURCES: PRESETS, YOUTUBE, LOCAL UPLOAD
   ============================================================================ */
function bindPresetButtons() {
  document.querySelectorAll('#preset-grid [data-preset-id]').forEach((btn) => {
    btn.onclick = () => {
      const song = PRESET_SONGS.find((s) => s.songId === btn.dataset.presetId);
      if (song) {
        triggerStageFullscreenLandscape();
        openSongOnStage(song);
      }
    };
  });
}

function renderPresetSongs() {
  const grid = document.getElementById('preset-grid');
  const t = getT();
  if (!grid) return;

  grid.innerHTML = PRESET_SONGS.map((s) => {
    const cleanJaTitle = s.title.replace(/\s*\([A-Za-z\s]+\)\s*$/, '').trim();
    const displayTitle = state.lang === 'ja' ? s.title : `${cleanJaTitle} / ${s.titleEn}`;
    return `
      <article class="song-card">
        <div>
          <h3 class="song-card-title">${escapeHtml(displayTitle)}</h3>
          <div class="song-card-meta">
            <span>${escapeHtml(s.artist)}</span>
            <span>BPM ${s.bpm} · ${formatTime(s.durationSec)}</span>
          </div>
        </div>
        <button type="button" class="btn btn-primary btn-sm" data-preset-id="${escapeHtml(s.songId)}">${escapeHtml(t.singNow)}</button>
      </article>
    `;
  }).join('');

  bindPresetButtons();
}

function sanitizeImageSrc(url) {
  if (typeof url !== 'string' || !url) return '';
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? u.toString() : '';
  } catch {
    return '';
  }
}

async function runYouTubeSearch(rawInput) {
  const t = getT();
  const statusEl = document.getElementById('yt-status');
  const grid = document.getElementById('yt-results-grid');
  const q = (rawInput || '').trim();
  if (!q) return;

  // Synchronously request fullscreen landscape ONLY for direct YouTube video URLs / 11-char IDs (preserves user activation before await)
  const looksLikeDirectYtVideo = /^(?:[a-zA-Z0-9_-]{11}|https?:\/\/(?:www\.|m\.|music\.)?(?:youtu\.be\/[a-zA-Z0-9_-]{11}(?:[?&#/][^\s]*)?|youtube\.com\/(?:watch\?(?:[^#\s]*&)?v=[a-zA-Z0-9_-]{11}(?:[&#][^\s]*)?|(?:embed|shorts|live)\/[a-zA-Z0-9_-]{11}(?:[?&#/][^\s]*)?)))$/i.test(q);
  if (looksLikeDirectYtVideo) {
    triggerStageFullscreenLandscape();
  }
  const directSeq = looksLikeDirectYtVideo ? ++state.stageOpenSeq : state.stageOpenSeq;
  const { extractYouTubeId } = await loadStageDeps();
  const directId = extractYouTubeId(q);
  if (!directId && looksLikeDirectYtVideo) {
    state.pendingStageFs = false;
    pwaManager?.exitFullscreenAndUnlock();
  }
  if (directId) {
    if (looksLikeDirectYtVideo && directSeq !== state.stageOpenSeq) return;
    statusEl.textContent = t.ytSearching;
    try {
      const meta = await fetchYouTubeVideo(directId);
      if (looksLikeDirectYtVideo && directSeq !== state.stageOpenSeq) return;
      statusEl.textContent = '';
      openSongOnStage({
        songId: `yt:${meta.videoId}`,
        source: 'youtube',
        youtubeId: meta.videoId,
        title: meta.title || `YouTube (${meta.videoId})`,
        artist: meta.channelTitle || 'YouTube',
        thumbnailUrl: sanitizeImageSrc(meta.thumbnail) || null,
        durationSec: meta.durationSec || 210,
        notes: [],
        lyrics: [],
      });
    } catch {
      if (looksLikeDirectYtVideo && directSeq !== state.stageOpenSeq) return;
      statusEl.textContent = '';
      openSongOnStage({
        songId: `yt:${directId}`,
        source: 'youtube',
        youtubeId: directId,
        title: `YouTube Video (${directId})`,
        artist: 'YouTube',
        durationSec: 210,
        notes: [],
        lyrics: [],
      });
    }
    return;
  }

  statusEl.textContent = t.ytSearching;
  grid.innerHTML = '';
  try {
    const res = await searchYouTube(q, state.lang, 8);
    const items = res.items || [];
    if (items.length === 0) {
      statusEl.textContent = t.ytNoResults;
      return;
    }
    statusEl.textContent = '';
    grid.innerHTML = items.map((item) => {
      const thumb = sanitizeImageSrc(item.thumbnail);
      const safeTitle = decodeHtmlEntities(item.title);
      const safeChannel = decodeHtmlEntities(item.channelTitle);
      return `
        <article class="yt-card">
          ${thumb ? `<img class="yt-thumb" src="${escapeHtml(thumb)}" alt="" width="320" height="180" loading="lazy">` : '<div class="yt-thumb"></div>'}
          <div class="yt-card-body">
            <div>
              <h3 class="yt-card-title">${escapeHtml(safeTitle)}</h3>
              <div class="yt-card-channel">${escapeHtml(safeChannel)}</div>
            </div>
            <button type="button" class="btn btn-primary btn-sm yt-pick-btn"
              data-vid="${escapeHtml(item.videoId)}"
              data-title="${escapeHtml(safeTitle)}"
              data-channel="${escapeHtml(safeChannel)}"
              data-thumb="${escapeHtml(thumb)}">
              ${escapeHtml(t.singNow)}
            </button>
          </div>
        </article>
      `;
    }).join('');

    // [L-6] Double-click guard while loading YouTube metadata
    grid.querySelectorAll('.yt-pick-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (btn.disabled) return;
        btn.disabled = true;
        // Must run synchronously inside click gesture before awaiting metadata
        triggerStageFullscreenLandscape();
        const seq = ++state.stageOpenSeq;
        const videoId = btn.dataset.vid;
        let durationSec = 210;
        try {
          const info = await fetchYouTubeVideo(videoId);
          if (info.durationSec > 10) durationSec = info.durationSec;
        } catch {
          // fallback to YT player getDuration() on ready
        }
        btn.disabled = false;
        if (seq !== state.stageOpenSeq) return;
        openSongOnStage({
          songId: `yt:${videoId}`,
          source: 'youtube',
          youtubeId: videoId,
          title: btn.dataset.title,
          artist: btn.dataset.channel,
          thumbnailUrl: sanitizeImageSrc(btn.dataset.thumb) || null,
          durationSec,
          notes: [],
          lyrics: [],
        });
      });
    });
  } catch (err) {
    statusEl.textContent = `${t.ytNoResults} (${err.message})`;
  }
}

function decodeHtmlEntities(str) {
  const txt = document.createElement('textarea');
  txt.innerHTML = str || '';
  return txt.value;
}

function setupUploadControls() {
  const dropzone = document.getElementById('upload-dropzone');
  const mediaInput = document.getElementById('media-file-input');
  const lrcInput = document.getElementById('lrc-file-input');
  const chooseBtn = document.getElementById('btn-upload-choose');
  const lrcBtn = document.getElementById('btn-upload-lrc');
  const startBtn = document.getElementById('btn-upload-start');

  chooseBtn.addEventListener('click', () => mediaInput.click());
  lrcBtn.addEventListener('click', () => lrcInput.click());

  // [C-5] Non-nested dropzone click guard (only open file picker when clicking background, not buttons)
  dropzone.addEventListener('click', (e) => {
    if (e.target.closest('button, input, label')) return;
    mediaInput.click();
  });

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('drag-over');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag-over'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('drag-over');
    const file = e.dataTransfer?.files?.[0];
    if (file) handleMediaFileSelected(file);
  });

  mediaInput.addEventListener('change', () => {
    const file = mediaInput.files?.[0];
    if (file) handleMediaFileSelected(file);
  });

  lrcInput.addEventListener('change', async () => {
    const file = lrcInput.files?.[0];
    if (!file) return;
    const { parseLrc } = await loadUploadMod();
    const text = await file.text();
    state.pendingUploadLrc = parseLrc(text);
    state.pendingUploadLrcName = file.name;
    if (state.pendingUpload) {
      state.pendingUpload.lyrics = state.pendingUploadLrc;
    }
    lrcBtn.textContent = `✓ ${file.name} (${state.pendingUploadLrc.length})`;
  });

  startBtn.addEventListener('click', () => {
    if (!state.pendingUpload) return;
    const vocalCut = document.getElementById('chk-vocal-cut')?.checked || false;
    triggerStageFullscreenLandscape();
    openSongOnStage({ ...state.pendingUpload, vocalCut });
  });
}

async function handleMediaFileSelected(file) {
  const t = getT();
  const box = document.getElementById('upload-analysis-box');
  const nameEl = document.getElementById('upload-file-name');
  const statusEl = document.getElementById('upload-status-text');
  const fillEl = document.getElementById('upload-progress-fill');
  const readyControls = document.getElementById('upload-ready-controls');

  // [H-8] Cancel any in-flight previous upload analysis
  if (state.uploadAbortCtrl) {
    state.uploadAbortCtrl.abort();
  }
  const abortCtrl = new AbortController();
  state.uploadAbortCtrl = abortCtrl;

  box.hidden = false;
  readyControls.hidden = true;
  nameEl.textContent = file.name;
  statusEl.textContent = t.uploadAnalyzing;
  fillEl.style.width = '8%';

  if (state.localObjectUrl) {
    URL.revokeObjectURL(state.localObjectUrl);
  }
  const objUrl = URL.createObjectURL(file);
  state.localObjectUrl = objUrl;

  const isVideo = file.type.startsWith('video/');
  const cleanTitle = file.name.replace(/\.[^/.]+$/, '').slice(0, 100);
  const hashId = `upload:${cleanTitle.toLowerCase().replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9faf]+/g, '-').slice(0, 48)}-${file.size % 9973}`;

  try {
    const { analyzeUploadedMedia } = await loadUploadMod();
    const analyzed = await analyzeUploadedMedia(
      file,
      (pct) => {
        if (!abortCtrl.signal.aborted) fillEl.style.width = `${pct}%`;
      },
      abortCtrl.signal,
    );
    if (abortCtrl.signal.aborted) return;

    state.pendingUpload = {
      songId: hashId,
      source: 'upload',
      title: cleanTitle,
      artist: isVideo ? t.localVideoLabel : t.localAudioLabel,
      durationSec: analyzed.durationSec,
      notes: analyzed.notes,
      lyrics: state.pendingUploadLrc || [],
      mediaUrl: objUrl,
      isVideo,
    };
    statusEl.textContent = `${t.uploadReady} (${analyzed.notes.length} ${t.notesUnit})`;
    readyControls.hidden = false;
  } catch (err) {
    if (err?.name === 'AbortError' || abortCtrl.signal.aborted) return;
    fillEl.style.width = '100%';
    state.pendingUpload = {
      songId: hashId,
      source: 'upload',
      title: cleanTitle,
      artist: isVideo ? t.localVideoLabel : t.localAudioLabel,
      durationSec: 180,
      notes: [],
      lyrics: state.pendingUploadLrc || [],
      mediaUrl: objUrl,
      isVideo,
    };
    statusEl.textContent = t.uploadAdaptiveOnly;
    readyControls.hidden = false;
  }
}

/* ============================================================================
   LIVE KARAOKE STAGE CONTROLLER
   ============================================================================ */
async function openSongOnStage(song, { trainingMissedSet = null } = {}) {
  stopStagePlayback();
  const deps = await loadStageDeps();
  state.stageDeps = deps;
  if (!state.mic) {
    state.mic = new deps.MicController();
  }

  state.activeSong = song;
  state.trainingMissedSet = trainingMissedSet;
  state.keyShift = 0;
  state.lastResult = null;
  state.usedDemoMode = state.demoSingerMode;
  state.submissionState = { submitting: false, submitted: false, error: null };

  const scaleKey = document.getElementById('yt-scale-select')?.value || 'auto';
  state.engine = new deps.KaraokeScoringEngine(song, { keyShift: 0, adaptiveScale: scaleKey });

  if (!state.renderer) {
    state.renderer = new deps.PitchStageRenderer(
      document.getElementById('pitch-staff-canvas'),
      document.getElementById('phrase-spark-canvas'),
      document.getElementById('stage-bg-canvas'),
    );
  }
  state.renderer.reset(song);

  // [H-7] Clear stale lyric cache before rendering new song
  clearLyricsOverlay();
  switchView('stage');

  const viewport = document.getElementById('stage-viewport');
  viewport.dataset.source = song.source;
  viewport.dataset.hasVideo = song.source === 'youtube' || Boolean(song.isVideo) ? 'true' : 'false';
  viewport.dataset.hasLyrics = Array.isArray(song.lyrics) && song.lyrics.length > 0 ? 'true' : 'false';

  // Auto-load shared YouTube pitch bar map from Cloudflare D1 when available
  if (song.source === 'youtube' && (!song.notes || song.notes.length === 0)) {
    const loadForSongId = song.songId;
    fetchPitchMap(loadForSongId)
      .then((pm) => {
        if (pm?.found && Array.isArray(pm.notes) && pm.notes.length >= 8 && state.activeSong?.songId === loadForSongId) {
          song.notes = pm.notes;
          state.engine?.loadGuideNotes(pm.notes);
          state.renderer?.reset(song);
          state.renderer?.renderFrame({
            timeSec: getStageTimeSec(),
            song,
            engine: state.engine,
            frameResult: null,
            keyShift: state.keyShift,
            trainingMissedSet: state.trainingMissedSet,
            micRms: 0,
            showAmbientBg: false,
            emptyHint: getT().stageLiveHint,
          });
        }
      })
      .catch(() => {});
  }

  // If an uploaded file yielded almost no pitched melody notes (e.g. silent/noise), use live AI adaptive bars instead of a blank staff
  if (song.source === 'upload' && Array.isArray(song.notes) && song.notes.length > 0) {
    const minDenseNotes = Math.max(6, Math.floor((song.durationSec || 60) * 0.08));
    if (song.notes.length < minDenseNotes) {
      song.notes = [];
      state.engine = new deps.KaraokeScoringEngine(song, { keyShift: 0, adaptiveScale: scaleKey });
      state.renderer.reset(song);
    }
  }

  // Auto-load synced LRC lyrics (via LRCLIB proxy) for YouTube & uploaded tracks without custom .lrc
  if ((song.source === 'youtube' || song.source === 'upload') && (!song.lyrics || song.lyrics.length === 0) && song.title) {
    const loadForSongId = song.songId;
    // Keep 【】/[]/() brackets intact so Worker /api/lyrics cleanly strips 【カラオケ】 / (Official MV) tags
    const lyricsQuery = song.source === 'upload'
      ? (song.title
          .replace(/オリジナル曲|ボーカロイド|ボカロ|VOCALOID/gi, ' ')
          .replace(/[「」『』]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim() || song.title)
      : song.title;
    fetchSyncedLyrics(lyricsQuery)
      .then(async (res) => {
        if (!res?.found || !res.syncedLyrics || state.activeSong?.songId !== loadForSongId) return;
        const { parseLrc } = await loadUploadMod();
        if (state.activeSong?.songId !== loadForSongId) return;
        const parsed = parseLrc(res.syncedLyrics);
        if (parsed.length > 0) {
          song.lyrics = parsed;
          const vp = document.getElementById('stage-viewport');
          if (vp) vp.dataset.hasLyrics = 'true';
          updateLyricsOverlay(getStageTimeSec());
        }
      })
      .catch(() => {});
  }

  setText('stage-song-title', song.title);
  setText('stage-song-artist', song.artist || '');
  setText('stage-timer', `00:00 / ${formatTime(song.durationSec)}`);
  setText('key-value-display', '±0');
  setText('cnt-kobushi', '0');
  setText('cnt-shakuri', '0');
  setText('cnt-vibrato', '0');
  setText('live-pitch-pct', '0%');
  state.suspendedNoticeActive = false;
  state.micEndedNoticeActive = false;
  document.getElementById('stage-mic-notice').hidden = true;
  document.getElementById('training-banner').hidden = !trainingMissedSet;

  const ytWrap = document.getElementById('stage-yt-wrap');
  const videoEl = document.getElementById('stage-video-el');
  const bgCanvas = document.getElementById('stage-bg-canvas');
  const keyWrap = document.getElementById('key-control-wrap');
  const guideWrap = document.getElementById('guide-melody-wrap');
  const vocalCutWrap = document.getElementById('stage-vocal-cut-wrap');
  const vocalCutChk = document.getElementById('chk-stage-vocal-cut');
  const tabAudioBtn = document.getElementById('btn-tab-audio');
  const micBoostChk = document.getElementById('chk-mic-boost');

  ytWrap.hidden = true;
  videoEl.hidden = true;
  bgCanvas.hidden = false;
  keyWrap.hidden = song.source !== 'preset';
  guideWrap.hidden = song.source !== 'preset';
  vocalCutWrap.hidden = song.source !== 'upload';
  if (tabAudioBtn) {
    const canCaptureTab = song.source === 'youtube' && Boolean(navigator.mediaDevices?.getDisplayMedia);
    tabAudioBtn.hidden = !canCaptureTab;
    tabAudioBtn.textContent = getT().stageTabAudio;
  }
  if (micBoostChk) {
    micBoostChk.checked = state.highSensitivity;
  }

  if (song.source === 'preset') {
    state.synthPlayer = new deps.SynthBackingPlayer(song);
    state.synthPlayer.setGuideEnabled(state.guideMelodyEnabled);
  } else if (song.source === 'youtube') {
    ytWrap.hidden = false;
    bgCanvas.hidden = true;
    state.ytPlayer = new deps.YouTubeStagePlayer('stage-yt-wrap', {
      onStateChange: async (ytState) => {
        // [H-5] Auto-enable mic & sync duration when user clicks YouTube's own Play button
        if (ytState === 1) {
          const ytDur = state.ytPlayer?.getDuration() || 0;
          if (ytDur > 10) {
            song.durationSec = Math.ceil(ytDur);
            state.engine.durationSec = song.durationSec;
          }
          if (!state.demoSingerMode && !state.mic?.active) {
            await ensureMicReady();
          }
          if (!state.stagePlaying) {
            state.stagePlaying = true;
            if (state.demoSingerMode) state.usedDemoMode = true;
            updateStagePlayStatus();
            startStageLoop();
          }
        } else if (ytState === 2 && state.stagePlaying) {
          state.stagePlaying = false;
          state.engine?.notifyPause();
          updateStagePlayStatus();
        } else if (ytState === 0) {
          finishAndShowResult();
        }
      },
      onError: (code) => {
        state.suspendedNoticeActive = false;
        showStageNotice(code === 101 || code === 150 ? getT().ytEmbedBlocked : `YouTube error (${code})`);
      },
    });
    try {
      await state.ytPlayer.load(song.youtubeId);
      const ytDur = state.ytPlayer.getDuration();
      if (ytDur > 10) {
        song.durationSec = Math.ceil(ytDur);
        state.engine.durationSec = song.durationSec;
        setText('stage-timer', `00:00 / ${formatTime(song.durationSec)}`);
      }
    } catch (err) {
      state.suspendedNoticeActive = false;
      showStageNotice(err.message);
    }
  } else if (song.source === 'upload') {
    const { MediaVocalCutGraph } = await loadUploadMod();
    videoEl.src = song.mediaUrl;
    videoEl.hidden = !song.isVideo;
    bgCanvas.hidden = Boolean(song.isVideo);
    videoEl.currentTime = 0;
    videoEl.onended = () => finishAndShowResult();
    videoEl.onloadedmetadata = () => {
      if (Number.isFinite(videoEl.duration) && videoEl.duration > 1) {
        song.durationSec = Math.ceil(videoEl.duration);
        state.engine.durationSec = song.durationSec;
        setText('stage-timer', `00:00 / ${formatTime(song.durationSec)}`);
      }
    };
    if (!state.vocalCutGraph) {
      state.vocalCutGraph = new MediaVocalCutGraph(videoEl);
    }
    vocalCutChk.checked = Boolean(song.vocalCut);
    state.vocalCutGraph.setVocalCut(Boolean(song.vocalCut));
  }

  state.renderer.renderFrame({
    timeSec: 0,
    song,
    engine: state.engine,
    frameResult: null,
    keyShift: state.keyShift,
    trainingMissedSet: state.trainingMissedSet,
    micRms: 0,
    showAmbientBg: !bgCanvas.hidden,
    emptyHint: getT().stageLiveHint,
  });
  updateLyricsOverlay(0);
  updateStagePlayStatus();
}

function updateStagePlayStatus() {
  const t = getT();
  const pill = document.getElementById('stage-status-pill');
  const playBtn = document.getElementById('btn-stage-play');
  if (!pill || !playBtn) return;
  if (state.stagePlaying) {
    pill.textContent = t.stageScoringLive;
    pill.classList.add('is-live');
    playBtn.textContent = t.stagePause;
  } else {
    pill.textContent = state.engine?.frames?.length ? t.stagePaused : t.stageReady;
    pill.classList.remove('is-live');
    playBtn.textContent = t.stagePlay;
  }
}

async function ensureMicReady() {
  if (state.demoSingerMode) return true;
  if (state.mic?.active && !state.mic.isTrackEnded() && state.mic.mode === 'mic') {
    if (state.mic.isSuspended()) {
      state.mic.audioCtx?.resume?.().catch(() => {});
    }
    return true;
  }
  const t = getT();
  try {
    await state.mic.start({ highSensitivity: state.highSensitivity });
    state.mic.setEcho(state.echoEnabled);
    setText('btn-mic-toggle', t.stageMicActive);
    setText('btn-tab-audio', t.stageTabAudio);
    state.suspendedNoticeActive = false;
    state.micEndedNoticeActive = false;
    document.getElementById('stage-mic-notice').hidden = true;
    return true;
  } catch {
    state.suspendedNoticeActive = false;
    state.micEndedNoticeActive = false;
    showStageNotice(t.stageMicDenied);
    return false;
  }
}

function showStageNotice(msg) {
  const el = document.getElementById('stage-mic-notice');
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
}

async function toggleStagePlay() {
  if (!state.activeSong) return;

  if (state.stagePlaying) {
    state.stagePlaying = false;
    state.engine?.notifyPause();
    if (state.activeSong.source === 'preset') state.synthPlayer?.pause();
    else if (state.activeSong.source === 'youtube') state.ytPlayer?.pause();
    else if (state.activeSong.source === 'upload') document.getElementById('stage-video-el')?.pause();
    if (state.rafId) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    updateStagePlayStatus();
    return;
  }

  // Re-enter fullscreen landscape on Play unless user manually exited fullscreen during this song
  pwaManager?.enterFullscreenLandscape();

  if (!state.demoSingerMode && !state.mic?.active) {
    await ensureMicReady();
  }

  state.stagePlaying = true;
  if (state.demoSingerMode) state.usedDemoMode = true;

  if (state.activeSong.source === 'preset') {
    await state.synthPlayer?.play();
  } else if (state.activeSong.source === 'youtube') {
    state.ytPlayer?.play();
  } else if (state.activeSong.source === 'upload') {
    const vid = document.getElementById('stage-video-el');
    state.vocalCutGraph?.resume();
    vid?.play().catch(() => {});
  }
  updateStagePlayStatus();
  startStageLoop();
}

function restartStageSong() {
  if (!state.activeSong) return;
  const wasPlaying = state.stagePlaying;
  state.stagePlaying = false;
  if (state.rafId) cancelAnimationFrame(state.rafId);

  state.engine.reset();
  state.renderer.reset(state.activeSong);
  state.usedDemoMode = state.demoSingerMode;
  clearLyricsOverlay();
  setText('cnt-kobushi', '0');
  setText('cnt-shakuri', '0');
  setText('cnt-vibrato', '0');
  setText('live-pitch-pct', '0%');

  if (state.activeSong.source === 'preset') {
    state.synthPlayer?.stop();
    if (wasPlaying) toggleStagePlay();
    else { updateLyricsOverlay(0); updateStagePlayStatus(); }
  } else if (state.activeSong.source === 'youtube') {
    // [H-5] Seek without pause()/play() async race
    state.ytPlayer?.seekTo(0);
    if (wasPlaying) {
      pwaManager?.enterFullscreenLandscape();
      state.stagePlaying = true;
      state.ytPlayer?.play();
      updateStagePlayStatus();
      startStageLoop();
    } else {
      state.ytPlayer?.pause();
      updateStagePlayStatus();
    }
  } else if (state.activeSong.source === 'upload') {
    const vid = document.getElementById('stage-video-el');
    vid.currentTime = 0;
    if (wasPlaying) toggleStagePlay();
    else { vid.pause(); updateLyricsOverlay(0); updateStagePlayStatus(); }
  }
}

function stopStagePlayback() {
  state.stagePlaying = false;
  if (state.rafId) {
    cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }
  state.synthPlayer?.destroy();
  state.synthPlayer = null;
  state.ytPlayer?.destroy();
  state.ytPlayer = null;

  const vid = document.getElementById('stage-video-el');
  if (vid) {
    vid.pause();
    vid.removeAttribute('src');
    vid.load();
  }
  state.vocalCutGraph?.suspend();
  state.mic?.stop();
  state.suspendedNoticeActive = false;
  state.micEndedNoticeActive = false;
  setText('btn-mic-toggle', getT().stageMicEnable);
  setText('btn-tab-audio', getT().stageTabAudio);
}

function getStageTimeSec() {
  if (!state.activeSong) return 0;
  if (state.activeSong.source === 'preset') return state.synthPlayer?.getCurrentTime() || 0;
  if (state.activeSong.source === 'youtube') return state.ytPlayer?.getCurrentTime() || 0;
  if (state.activeSong.source === 'upload') return document.getElementById('stage-video-el')?.currentTime || 0;
  return 0;
}

function sampleDemoSinger(timeSec) {
  const song = state.activeSong;
  if (!song || !state.stageDeps) return { pitchHz: null, confidence: 0, rms: 0, db: -100 };

  const activeIdx = state.engine.findActiveNoteIndex(timeSec);
  const note = activeIdx >= 0 ? song.notes[activeIdx] : null;
  let targetMidi = null;
  let noteProgress = 0;
  let noteDur = 0.6;

  if (note) {
    targetMidi = note.midi + state.keyShift;
    noteProgress = Math.max(0, timeSec - note.start);
    noteDur = note.duration;
  } else if (!song.notes?.length && timeSec > 1.0) {
    const melody = [60, 62, 64, 67, 69, 67, 64, 62];
    const step = Math.floor(timeSec / 0.85) % melody.length;
    const localT = timeSec % 0.85;
    if (localT < 0.72) {
      targetMidi = melody[step];
      noteProgress = localT;
      noteDur = 0.72;
    }
  }

  if (targetMidi === null) {
    return { pitchHz: null, confidence: 0, rms: 0.002, db: -54 };
  }

  let offsetSemitones = 0;
  if (noteProgress < 0.16 && (Math.floor(targetMidi) % 3 === 0)) {
    offsetSemitones = -1.25 * (1 - noteProgress / 0.16);
  }
  if (noteDur >= 0.75 && noteProgress > 0.25) {
    offsetSemitones += Math.sin(timeSec * Math.PI * 2 * 5.6) * 0.36;
  }
  offsetSemitones += Math.sin(timeSec * 3.1) * 0.12;

  const rms = 0.08 + 0.065 * Math.abs(Math.sin(timeSec * 0.7));
  const db = 20 * Math.log10(rms);
  return {
    pitchHz: state.stageDeps.midiToHz(targetMidi + offsetSemitones),
    confidence: 0.94,
    rms,
    db,
  };
}

function startStageLoop() {
  if (state.rafId) cancelAnimationFrame(state.rafId);

  const tick = () => {
    if (!state.stagePlaying || !state.activeSong) return;
    const tSec = getStageTimeSec();
    const dur = Math.max(1, state.activeSong.durationSec || 60);

    if (state.activeSong.source === 'preset' && tSec >= dur) {
      finishAndShowResult();
      return;
    }

    if (state.demoSingerMode) state.usedDemoMode = true;
    const t = getT();
    const isMicEnded = !state.demoSingerMode && state.mic?.active && state.mic.isTrackEnded();
    const isMicSuspended = !state.demoSingerMode && !isMicEnded && state.mic?.active && state.mic.isSuspended();
    let statusOverlay = '';

    if (isMicEnded) {
      statusOverlay = t.stageMicEnded;
      if (!state.micEndedNoticeActive) {
        state.micEndedNoticeActive = true;
        state.suspendedNoticeActive = false;
        showStageNotice(t.stageMicEnded);
      }
    } else if (isMicSuspended) {
      statusOverlay = t.stageMicTapResume;
      if (!state.suspendedNoticeActive) {
        state.suspendedNoticeActive = true;
        state.micEndedNoticeActive = false;
        showStageNotice(t.stageMicTapResume);
      }
    } else if (state.suspendedNoticeActive || state.micEndedNoticeActive) {
      state.suspendedNoticeActive = false;
      state.micEndedNoticeActive = false;
      document.getElementById('stage-mic-notice').hidden = true;
    }

    const micSample = state.demoSingerMode
      ? sampleDemoSinger(tSec)
      : state.mic.samplePitch();

    const frameResult = state.engine.ingestFrame({
      timeSec: tSec,
      ...micSample,
    });

    const boostHint = !state.demoSingerMode && !statusOverlay && !state.highSensitivity && micSample.rms < 0.0025
      ? t.stageTapBoost
      : '';
    const bgHidden = document.getElementById('stage-bg-canvas').hidden;
    state.renderer.renderFrame({
      timeSec: tSec,
      song: state.activeSong,
      engine: state.engine,
      frameResult,
      keyShift: state.keyShift,
      trainingMissedSet: state.trainingMissedSet,
      micRms: micSample.rms,
      showAmbientBg: !bgHidden,
      emptyHint: t.stageLiveHint,
      statusOverlay,
      boostHint,
    });

    setText('stage-timer', `${formatTime(tSec)} / ${formatTime(dur)}`);
    document.getElementById('stage-progress-fill').style.width = `${Math.min(100, (tSec / dur) * 100)}%`;
    // Perceptual sqrt curve so quiet -45 dBFS mobile/BT mic audio visibly animates the meter
    const meterPct = micSample.rms > 0.0005 ? Math.min(100, Math.sqrt(micSample.rms) * 260) : 0;
    document.getElementById('mic-level-fill').style.width = `${meterPct.toFixed(1)}%`;
    setText('live-note-readout', frameResult.isVoiced ? state.stageDeps.midiToNoteName(frameResult.sungMidi) : '--');
    setText('cnt-kobushi', String(state.engine.kobushiCount));
    setText('cnt-shakuri', String(state.engine.shakuriCount));
    setText('cnt-vibrato', String(state.engine.vibratoCount));
    setText('live-pitch-pct', `${state.engine.getLivePitchAccuracyPct()}%`);

    updateLyricsOverlay(tSec);
    state.rafId = requestAnimationFrame(tick);
  };

  state.rafId = requestAnimationFrame(tick);
}

function clearLyricsOverlay() {
  const baseEl = document.getElementById('lyric-current-base');
  const fillEl = document.getElementById('lyric-current-fill');
  const nextEl = document.getElementById('lyric-next');
  if (baseEl) {
    delete baseEl.dataset.lineIdx;
    baseEl.textContent = '';
  }
  if (fillEl) {
    fillEl.textContent = '';
    fillEl.style.clipPath = 'inset(0 100% 0 0)';
  }
  if (nextEl) nextEl.textContent = '';
}

function updateLyricsOverlay(timeSec) {
  const baseEl = document.getElementById('lyric-current-base');
  const fillEl = document.getElementById('lyric-current-fill');
  const nextEl = document.getElementById('lyric-next');
  const lyrics = state.activeSong?.lyrics || [];

  if (lyrics.length === 0) {
    clearLyricsOverlay();
    return;
  }

  let curIdx = lyrics.findIndex((l) => timeSec >= l.start - 0.6 && timeSec <= l.end + 0.25);
  if (curIdx === -1) {
    curIdx = lyrics.findIndex((l) => l.start > timeSec);
    if (curIdx === -1) {
      clearLyricsOverlay();
      return;
    }
  }

  const cur = lyrics[curIdx];
  const next = lyrics[curIdx + 1];
  const html = state.activeSong.source === 'preset' ? cur.rubyHtml : escapeHtml(cur.text);

  if (baseEl.dataset.lineIdx !== String(curIdx)) {
    baseEl.dataset.lineIdx = String(curIdx);
    baseEl.innerHTML = html;
    fillEl.innerHTML = html;
    nextEl.textContent = next ? next.text : '';
  }

  const wipePct = timeSec < cur.start
    ? 0
    : Math.min(100, ((timeSec - cur.start) / Math.max(0.1, cur.end - cur.start)) * 100);
  fillEl.style.clipPath = `inset(0 ${(100 - wipePct).toFixed(1)}% 0 0)`;
}

/* ============================================================================
   RESULT SCREEN & NATIONAL RANKING SUBMISSION
   ============================================================================ */
async function finishAndShowResult() {
  if (!state.activeSong || !state.engine) return;
  const result = state.engine.computeFinalResult();
  const song = state.activeSong;
  const token = ++state.resultToken;

  stopStagePlayback();
  state.lastResult = result;
  state.lastNationalStats = null;
  state.submissionState = { submitting: false, submitted: false, error: null };
  state.pitchMapState = { saving: false, saved: false, error: null };

  saveLocalHistory(song, result);
  switchView('result');
  await renderCurrentResult();

  // [H-6] Surgical async national stats update with stale-token guard
  try {
    const stats = await fetchSongStats(song.songId);
    if (state.resultToken !== token || state.view !== 'result' || state.lastResult !== result) {
      return;
    }
    state.lastNationalStats = stats;
    const { patchNationalStatsDom } = await loadResultMod();
    patchNationalStatsDom(document.getElementById('result-container'), stats, getT());
  } catch {
    // offline fallback ok
  }
}

async function handleSaveSharedPitchMap() {
  const song = state.activeSong;
  const r = state.lastResult;
  if (!song || song.source !== 'youtube' || state.usedDemoMode || !r?.capturedNotes || r.capturedNotes.length < 8) {
    return;
  }
  state.pitchMapState = { saving: true, saved: false, error: null };
  await renderCurrentResult();
  try {
    await savePitchMap({
      songId: song.songId,
      notes: r.capturedNotes,
      detectedKey: r.detectedKeyName || '',
    });
    song.notes = r.capturedNotes;
    state.pitchMapState = { saving: false, saved: true, error: null };
  } catch (err) {
    state.pitchMapState = { saving: false, saved: false, error: err.message };
  }
  await renderCurrentResult();
}

async function renderCurrentResult() {
  if (!state.activeSong || !state.lastResult) return;
  const { renderResultView, exportScoreCardPng } = await loadResultMod();
  const container = document.getElementById('result-container');
  const t = getT();
  renderResultView(container, {
    song: state.activeSong,
    result: state.lastResult,
    lang: state.lang,
    t,
    user: state.user,
    usedDemoMode: state.usedDemoMode,
    nationalStats: state.lastNationalStats,
    submissionState: state.submissionState,
    pitchMapState: state.pitchMapState,
    onSubmitRank: handleSubmitNationalScore,
    onSavePitchMap: handleSaveSharedPitchMap,
    onSingAgain: () => {
      triggerStageFullscreenLandscape();
      openSongOnStage(state.activeSong);
    },
    onPitchTraining: () => {
      triggerStageFullscreenLandscape();
      openSongOnStage(state.activeSong, {
        trainingMissedSet: new Set(state.lastResult.missedNoteIndices || []),
      });
    },
    onChooseAnother: () => switchView('sing'),
    onShareCard: () => exportScoreCardPng({
      song: state.activeSong,
      result: state.lastResult,
      t,
      user: state.user,
      nationalStats: state.lastNationalStats,
    }),
  });
}

async function handleSubmitNationalScore(guestName) {
  if (!state.activeSong || !state.lastResult || state.usedDemoMode) return;
  state.submissionState = { submitting: true, submitted: false, error: null };
  await renderCurrentResult();

  const song = state.activeSong;
  const r = state.lastResult;
  const langCountry = { ja: 'JP', en: 'US', zh: 'CN', ko: 'KR', vi: 'VN' }[state.lang] || 'JP';

  try {
    const resp = await submitScore({
      songId: song.songId,
      source: song.source,
      title: song.title,
      artist: song.artist || '',
      youtubeId: song.youtubeId || null,
      thumbnailUrl: song.thumbnailUrl || null,
      durationSec: song.durationSec || 0,
      userName: state.user ? state.user.name : (guestName || getT().guest),
      countryCode: langCountry,
      pitchScore: r.pitchScore,
      stabilityScore: r.stabilityScore,
      expressionScore: r.expressionScore,
      longtoneScore: r.longtoneScore,
      techniqueScore: r.techniqueScore,
      aiBonus: r.aiBonus,
      kobushiCount: r.kobushiCount,
      shakuriCount: r.shakuriCount,
      vibratoCount: r.vibratoCount,
      vibratoType: r.vibratoMatrix?.type || 'none',
      rhythmOffset: r.rhythmOffset,
      singingDurationSec: r.singingDurationSec,
    }, authManager?.idToken || null);

    state.lastNationalStats = {
      nationalRank: resp.nationalRank,
      totalPlayers: resp.totalPlayers,
      nationalAverage: resp.nationalAverage,
      topScore: resp.topScore,
    };
    state.submissionState = { submitting: false, submitted: true, error: null };
    state.popularSongs = []; // Invalidate cache so new song appears in rankings
  } catch (err) {
    // [H-10] Clear stale Google session if backend rejected expired JWT
    if (/Google auth failed|Token expired/i.test(err.message)) {
      authManager?.signOut();
    }
    state.submissionState = { submitting: false, submitted: false, error: err.message };
  }
  await renderCurrentResult();
}

/* ============================================================================
   NATIONAL RANKING & LOCAL HISTORY VIEWS
   ============================================================================ */
async function loadRankingData() {
  const seq = ++state.rankingFetchSeq;
  state.rankingLoading = true;
  state.rankingError = null;
  await renderCurrentRanking();

  try {
    // [M-5] Refresh popular songs first when needed so selectedSongId is always valid
    if (state.popularSongs.length === 0 || state.rankingTab === 'song') {
      const popData = await fetchPopularSongs();
      if (seq !== state.rankingFetchSeq) return;
      state.popularSongs = popData.songs || [];
      if (state.rankingTab === 'song' && state.popularSongs.length && !state.popularSongs.some((s) => s.song_id === state.rankingSongId)) {
        state.rankingSongId = state.popularSongs[0].song_id;
      }
    }

    const rkData = await fetchRankings({
      tab: state.rankingTab,
      songId: state.rankingTab === 'song' ? state.rankingSongId : '',
      limit: 50,
    });
    if (seq !== state.rankingFetchSeq) return;
    state.rankingData = rkData;
  } catch (err) {
    if (seq !== state.rankingFetchSeq) return;
    state.rankingError = err.message;
  } finally {
    if (seq === state.rankingFetchSeq) {
      state.rankingLoading = false;
      await renderCurrentRanking();
    }
  }
}

async function renderCurrentRanking() {
  const { renderRankingView } = await loadRankingMod();
  const container = document.getElementById('ranking-container');
  renderRankingView(container, {
    data: state.rankingData,
    popularSongs: state.popularSongs,
    activeTab: state.rankingTab,
    selectedSongId: state.rankingSongId,
    t: getT(),
    loading: state.rankingLoading,
    error: state.rankingError,
    onTabChange: (tab) => {
      state.rankingTab = tab;
      loadRankingData();
    },
    onSongSelect: (songId) => {
      state.rankingSongId = songId;
      loadRankingData();
    },
    onChallenge: async (item) => {
      if (item.source === 'preset') {
        const found = PRESET_SONGS.find((s) => s.songId === item.songId);
        if (found) {
          triggerStageFullscreenLandscape();
          openSongOnStage(found);
        }
      } else if (item.youtubeId) {
        triggerStageFullscreenLandscape();
        const seq = ++state.stageOpenSeq;
        let durationSec = 210;
        try {
          const info = await fetchYouTubeVideo(item.youtubeId);
          if (info.durationSec > 10) durationSec = info.durationSec;
        } catch {
          // fallback synced on YT ready
        }
        if (seq !== state.stageOpenSeq) return;
        openSongOnStage({
          songId: item.songId,
          source: 'youtube',
          youtubeId: item.youtubeId,
          title: item.title,
          artist: item.artist,
          durationSec,
          notes: [],
          lyrics: [],
        });
      }
    },
  });
}

function saveLocalHistory(song, result) {
  try {
    const prev = JSON.parse(safeGetItem(HISTORY_STORAGE_KEY) || '[]');
    prev.unshift({
      id: Date.now(),
      songId: song.songId,
      source: song.source,
      youtubeId: song.youtubeId || null,
      title: song.title,
      artist: song.artist || '',
      totalScore: result.totalScore,
      grade: result.grade,
      aiBonus: result.aiBonus,
      kobushiCount: result.kobushiCount,
      shakuriCount: result.shakuriCount,
      vibratoCount: result.vibratoCount,
      createdAt: new Date().toISOString(),
    });
    safeSetItem(HISTORY_STORAGE_KEY, JSON.stringify(prev.slice(0, 40)));
  } catch {
    // ignore storage errors
  }
}

function renderHistoryView() {
  const list = document.getElementById('history-list');
  const t = getT();
  const localeMap = { ja: 'ja-JP', en: 'en-US', zh: 'zh-CN', ko: 'ko-KR', vi: 'vi-VN' };
  let entries = [];
  try {
    entries = JSON.parse(safeGetItem(HISTORY_STORAGE_KEY) || '[]');
  } catch {
    entries = [];
  }

  if (entries.length === 0) {
    list.innerHTML = `<p class="empty-state">${escapeHtml(t.historyEmpty)}</p>`;
    return;
  }

  list.innerHTML = entries.map((e) => `
    <article class="history-card">
      <div class="history-top">
        <strong>${escapeHtml(e.title)}</strong>
        <span class="history-score">${Number(e.totalScore || 0).toFixed(3)}</span>
      </div>
      <div class="song-card-meta">
        <span>${escapeHtml(e.artist)}</span>
        <span>${escapeHtml(new Date(e.createdAt).toLocaleDateString(localeMap[state.lang] || 'ja-JP'))}</span>
      </div>
      <div class="podium-tech">
        <span>GRADE ${escapeHtml(e.grade)}</span>
        <span>⚡${Number(e.kobushiCount) || 0}</span>
        <span>↗${Number(e.shakuriCount) || 0}</span>
        <span>≈${Number(e.vibratoCount) || 0}</span>
      </div>
    </article>
  `).join('');
}

/* ============================================================================
   EVENT BINDINGS & BOOTSTRAP
   ============================================================================ */
function bindEvents() {
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  document.getElementById('brand-home-link')?.addEventListener('click', (e) => {
    e.preventDefault();
    switchView('sing');
  });

  document.getElementById('btn-theme-toggle')?.addEventListener('click', toggleTheme);
  document.getElementById('btn-fullscreen')?.addEventListener('click', () => pwaManager?.toggleFullscreen({ landscape: state.view === 'stage' }));
  document.getElementById('btn-stage-fullscreen')?.addEventListener('click', () => pwaManager?.toggleFullscreen({ landscape: true }));
  document.getElementById('btn-install-pwa')?.addEventListener('click', () => pwaManager?.promptInstall());

  // Re-sync paused stage canvas cleanly after automatic landscape rotation / fullscreen resize
  let resizeRafId = 0;
  const redrawPausedStage = () => {
    resizeRafId = 0;
    if (state.view !== 'stage' || state.stagePlaying || !state.renderer || !state.activeSong || !state.engine) return;
    const bgHidden = document.getElementById('stage-bg-canvas')?.hidden;
    state.renderer.renderFrame({
      timeSec: getStageTimeSec(),
      song: state.activeSong,
      engine: state.engine,
      frameResult: null,
      keyShift: state.keyShift,
      trainingMissedSet: state.trainingMissedSet,
      micRms: 0,
      showAmbientBg: !bgHidden,
      emptyHint: getT().stageLiveHint,
    });
  };
  const scheduleRedrawPausedStage = () => {
    if (resizeRafId) return;
    resizeRafId = requestAnimationFrame(redrawPausedStage);
  };
  window.addEventListener('resize', scheduleRedrawPausedStage, { passive: true });
  window.screen?.orientation?.addEventListener?.('change', () => setTimeout(scheduleRedrawPausedStage, 120));
  window.addEventListener('orientationchange', () => setTimeout(scheduleRedrawPausedStage, 120), { passive: true });
  document.getElementById('btn-close-google-modal')?.addEventListener('click', () => authManager?.closeFallbackModal());
  document.getElementById('google-login-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'google-login-modal') authManager?.closeFallbackModal();
  });

  // Song source tabs + ArrowLeft/ArrowRight roving keyboard support ([M-7])
  const sourceTabs = [...document.querySelectorAll('.source-tab')];
  const activateSourceTab = (tab) => {
    const target = tab.dataset.source;
    sourceTabs.forEach((b) => {
      const active = b.dataset.source === target;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.source-content').forEach((p) => {
      p.hidden = p.id !== `panel-${target}`;
    });
  };
  sourceTabs.forEach((tab, idx) => {
    tab.addEventListener('click', () => activateSourceTab(tab));
    tab.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const nextIdx = (idx + (e.key === 'ArrowRight' ? 1 : -1) + sourceTabs.length) % sourceTabs.length;
        sourceTabs[nextIdx].focus();
        activateSourceTab(sourceTabs[nextIdx]);
      }
    });
  });

  document.getElementById('yt-search-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    runYouTubeSearch(document.getElementById('yt-query-input')?.value || '');
  });
  document.getElementById('yt-scale-select')?.addEventListener('change', (e) => {
    state.engine?.setAdaptiveScale(e.target.value);
  });

  setupUploadControls();

  // Stage controls
  document.getElementById('btn-stage-back')?.addEventListener('click', () => switchView('sing'));
  document.getElementById('btn-stage-play')?.addEventListener('click', toggleStagePlay);
  document.getElementById('btn-stage-restart')?.addEventListener('click', restartStageSong);
  document.getElementById('btn-stop-score')?.addEventListener('click', finishAndShowResult);
  const resumeOrReconnectMic = async () => {
    if (state.demoSingerMode) return;
    if (state.mic?.active && state.mic.isTrackEnded()) {
      await ensureMicReady();
      return;
    }
    if (state.mic?.active && state.mic.isSuspended()) {
      await state.mic.audioCtx?.resume?.().catch(() => {});
      if (!state.mic.isSuspended() && state.suspendedNoticeActive) {
        state.suspendedNoticeActive = false;
        document.getElementById('stage-mic-notice').hidden = true;
      }
      return;
    }
    if (!state.mic?.active && state.stagePlaying) {
      await ensureMicReady();
      return;
    }
    if (state.mic?.active && state.mic.mode === 'mic' && !state.highSensitivity && state.stagePlaying) {
      state.highSensitivity = true;
      const chk = document.getElementById('chk-mic-boost');
      if (chk) chk.checked = true;
      try {
        await state.mic.setHighSensitivity(true);
      } catch {
        state.highSensitivity = false;
        if (chk) chk.checked = false;
      }
    }
  };
  document.getElementById('pitch-staff-canvas')?.addEventListener('click', resumeOrReconnectMic);
  document.getElementById('stage-mic-notice')?.addEventListener('click', resumeOrReconnectMic);

  document.getElementById('btn-mic-toggle')?.addEventListener('click', async () => {
    if (state.mic?.active && state.mic.mode === 'mic') {
      if (state.mic.isTrackEnded()) {
        await ensureMicReady();
        return;
      }
      if (state.mic.isSuspended()) {
        await state.mic.audioCtx?.resume?.().catch(() => {});
        if (!state.mic.isSuspended() && state.suspendedNoticeActive) {
          state.suspendedNoticeActive = false;
          document.getElementById('stage-mic-notice').hidden = true;
        }
        return;
      }
      state.mic.stop();
      state.suspendedNoticeActive = false;
      state.micEndedNoticeActive = false;
      setText('btn-mic-toggle', getT().stageMicEnable);
    } else {
      await ensureMicReady();
    }
  });

  document.getElementById('btn-tab-audio')?.addEventListener('click', async () => {
    if (!state.mic) return;
    const t = getT();
    if (state.mic.active && state.mic.mode === 'tab') {
      state.mic.stop();
      setText('btn-tab-audio', t.stageTabAudio);
      setText('btn-mic-toggle', t.stageMicEnable);
      if (state.stagePlaying && !state.demoSingerMode) {
        await ensureMicReady();
      }
      return;
    }
    try {
      await state.mic.startTabAudio({
        onEnded: () => {
          setText('btn-tab-audio', getT().stageTabAudio);
          setText('btn-mic-toggle', getT().stageMicEnable);
        },
      });
      if (state.demoSingerMode) {
        state.demoSingerMode = false;
        const demoChk = document.getElementById('chk-demo-singer');
        if (demoChk) demoChk.checked = false;
      }
      state.suspendedNoticeActive = false;
      document.getElementById('stage-mic-notice').hidden = true;
      setText('btn-tab-audio', t.stageTabAudioActive);
      setText('btn-mic-toggle', t.stageMicEnable);
    } catch (err) {
      if (err?.name === 'NotAllowedError' || err?.name === 'AbortError') return;
      state.suspendedNoticeActive = false;
      showStageNotice(err?.message || t.stageMicDenied);
    }
  });

  document.getElementById('chk-demo-singer')?.addEventListener('change', (e) => {
    state.demoSingerMode = e.target.checked;
    if (state.demoSingerMode) {
      if (state.stagePlaying) state.usedDemoMode = true;
      state.suspendedNoticeActive = false;
      document.getElementById('stage-mic-notice').hidden = true;
    }
  });

  document.getElementById('btn-key-down')?.addEventListener('click', () => adjustKey(-1));
  document.getElementById('btn-key-up')?.addEventListener('click', () => adjustKey(1));
  document.getElementById('chk-echo')?.addEventListener('change', (e) => {
    state.echoEnabled = e.target.checked;
    state.mic?.setEcho(state.echoEnabled);
  });
  document.getElementById('chk-mic-boost')?.addEventListener('change', async (e) => {
    const next = e.target.checked;
    state.highSensitivity = next;
    try {
      await state.mic?.setHighSensitivity(next);
    } catch {
      state.highSensitivity = !next;
      e.target.checked = !next;
      setText('btn-mic-toggle', state.mic?.active && state.mic.mode === 'mic' ? getT().stageMicActive : getT().stageMicEnable);
      state.suspendedNoticeActive = false;
      showStageNotice(getT().stageMicDenied);
    }
  });
  document.getElementById('chk-guide-melody')?.addEventListener('change', (e) => {
    state.guideMelodyEnabled = e.target.checked;
    state.synthPlayer?.setGuideEnabled(state.guideMelodyEnabled);
  });
  document.getElementById('chk-stage-vocal-cut')?.addEventListener('change', (e) => {
    state.vocalCutGraph?.setVocalCut(e.target.checked);
  });
  document.getElementById('btn-toggle-bar-pos')?.addEventListener('click', () => {
    const vp = document.getElementById('stage-viewport');
    vp.dataset.barPos = vp.dataset.barPos === 'top' ? 'bottom' : 'top';
  });

  document.getElementById('btn-clear-history')?.addEventListener('click', () => {
    safeRemoveItem(HISTORY_STORAGE_KEY);
    renderHistoryView();
  });
}

function adjustKey(delta) {
  state.keyShift = Math.max(-6, Math.min(6, state.keyShift + delta));
  const label = state.keyShift === 0 ? '±0' : (state.keyShift > 0 ? `+${state.keyShift}` : String(state.keyShift));
  setText('key-value-display', label);
  state.engine?.setKeyShift(state.keyShift);
  state.synthPlayer?.setKeyShift(state.keyShift);
}

function initApp() {
  pwaManager = new PwaManager({
    onInstallReady: (ready) => {
      document.getElementById('btn-install-pwa').hidden = !ready;
    },
    onFullscreenChange: (isFs) => {
      updateFullscreenButtonLabel(isFs);
    },
  });

  authManager = new GoogleOneTapManager((user) => {
    state.user = user;
    renderAuthSlot();
    if (state.view === 'result' && state.lastResult) {
      renderCurrentResult();
    }
  });
  state.user = authManager.user;

  setupLangDropdown();
  bindEvents();
  applyTranslations(false);

  // [H-11] Handle PWA manifest shortcuts (#ranking and #stage)
  if (window.location.hash === '#ranking') {
    switchView('ranking');
  } else if (window.location.hash === '#stage') {
    openSongOnStage(PRESET_SONGS[0]);
  }
}

initApp();
