/**
 * JOYSOUND 分析採点AI+ Style Result Screen & Shareable PNG Score Card Generator
 *
 * Fixes applied from Adversarial Review:
 *  - [C-2] Blocks National Ranking submission when Demo Singer Mode was used
 *  - [H-6] Adds patchNationalStatsDom() so async stats update never wipes guest input or restarts animation
 *  - [M-1] Locale-aware rank/entry formatting via t.resultRankFormat / t.resultEntriesFormat
 *  - [M-8] Measures text widths with ctx.measureText() in PNG export (fixes 100.000 overlap) & guards localStorage
 *  - [L-5] Cancels prior RAF counter & respects prefers-reduced-motion
 */

import { generateCritique } from '../i18n/translations.js';

let activeScoreRafId = null;

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeGetStorage(key) {
  try {
    return localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function safeSetStorage(key, val) {
  try {
    localStorage.setItem(key, val);
  } catch {
    // ignore storage restrictions
  }
}

function formatScoreParts(score) {
  const fixed = Math.max(0, Math.min(100, Number(score) || 0)).toFixed(3);
  const [intPart, decPart] = fixed.split('.');
  return { intPart, decPart, full: fixed };
}

function formatNationalDisplays(nationalStats, t) {
  const natAvgDisplay = nationalStats?.nationalAverage
    ? `${Number(nationalStats.nationalAverage).toFixed(3)} ${t.resultPointUnit}`
    : '--';
  const natRankDisplay = nationalStats?.nationalRank
    ? t.resultRankFormat(nationalStats.nationalRank, nationalStats.totalPlayers)
    : (nationalStats?.totalEntries ? t.resultEntriesFormat(nationalStats.totalEntries) : '--');
  return { natAvgDisplay, natRankDisplay };
}

function buildSineWaveSvg(cycles, ampPx, active) {
  const w = 52;
  const h = 24;
  const mid = h / 2;
  const pts = [];
  for (let x = 2; x <= w - 2; x += 2) {
    const t = (x - 2) / (w - 4);
    const y = mid + Math.sin(t * Math.PI * 2 * cycles) * ampPx;
    pts.push(`${x},${y.toFixed(1)}`);
  }
  const stroke = active ? '#0B0E14' : 'currentColor';
  return `<svg viewBox="0 0 ${w} ${h}" width="52" height="24" aria-hidden="true"><polyline fill="none" stroke="${stroke}" stroke-width="${active ? 2.4 : 1.6}" stroke-linecap="round" stroke-linejoin="round" points="${pts.join(' ')}"/></svg>`;
}

/**
 * [H-6] Surgical DOM update for async national stats so input/animation stays untouched.
 */
export function patchNationalStatsDom(container, nationalStats, t) {
  if (!container) return;
  const { natAvgDisplay, natRankDisplay } = formatNationalDisplays(nationalStats, t);
  const avgEl = container.querySelector('#res-nat-avg-val');
  const rankEl = container.querySelector('#res-nat-rank-val');
  if (avgEl) avgEl.textContent = natAvgDisplay;
  if (rankEl) rankEl.textContent = natRankDisplay;
}

export function renderResultView(container, {
  song,
  result,
  lang,
  t,
  user,
  usedDemoMode = false,
  nationalStats,
  submissionState,
  pitchMapState,
  onSubmitRank,
  onSavePitchMap,
  onSingAgain,
  onPitchTraining,
  onChooseAnother,
  onShareCard,
}) {
  if (!container || !song || !result) return;

  const parts = formatScoreParts(result.totalScore);
  const critiqueLines = generateCritique(lang, result);
  const nowStr = new Date().toLocaleString(lang === 'ja' ? 'ja-JP' : lang === 'en' ? 'en-US' : lang, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });

  const axes = [
    { key: 'pitch', label: t.resultAxisPitch, value: result.pitchScore, max: 40, color: '#00D4FF' },
    { key: 'stability', label: t.resultAxisStability, value: result.stabilityScore, max: 30, color: '#F5B700' },
    { key: 'expression', label: t.resultAxisExpression, value: result.expressionScore, max: 15, color: '#00E599' },
    { key: 'longtone', label: t.resultAxisLongtone, value: result.longtoneScore, max: 10, color: '#F43F5E' },
    { key: 'technique', label: t.resultAxisTechnique, value: result.techniqueScore, max: 5, color: '#38BDF8' },
  ];

  const vibRows = [
    { key: 'fast', label: t.vibFast, cycles: 3.5 },
    { key: 'standard', label: t.vibStandard, cycles: 2.2 },
    { key: 'slow', label: t.vibSlow, cycles: 1.3 },
  ];
  const vibCols = [
    { key: 'shallow', label: t.vibShallow, amp: 3.2 },
    { key: 'standard', label: t.vibStandard, amp: 6.2 },
    { key: 'deep', label: t.vibDeep, amp: 9.0 },
  ];
  const activeVibType = result.vibratoMatrix?.type || 'none';

  const activeRhythmIdx = Math.max(0, Math.min(6, Math.round(result.rhythmOffset + 3)));
  const barHeights = [46, 62, 80, 100, 80, 62, 46];

  const { natAvgDisplay, natRankDisplay } = formatNationalDisplays(nationalStats, t);

  const canSubmit = !usedDemoMode && result.singingDurationSec >= 8 && !submissionState?.submitted;
  const singerName = user ? user.name : t.guest;

  const ringCircumference = 2 * Math.PI * 86;
  const ringOffset = ringCircumference * (1 - Math.min(100, result.totalScore) / 100);

  let submitBlockHtml;
  if (usedDemoMode) {
    submitBlockHtml = `<p class="warn-text">${escapeHtml(t.demoNoRankNotice)}</p>`;
  } else if (result.singingDurationSec < 8) {
    submitBlockHtml = `<p class="warn-text">${escapeHtml(t.resultMinDurationWarn)}</p>`;
  } else if (submissionState?.submitted) {
    submitBlockHtml = `<p class="success-text">✓ ${escapeHtml(t.resultSubmitted)}</p>`;
  } else {
    submitBlockHtml = `
      <div class="submit-rank-controls">
        ${!user ? `
          <label class="sr-only" for="guest-rank-name">${escapeHtml(t.resultGuestNamePrompt)}</label>
          <input id="guest-rank-name" class="text-input compact-input" type="text" maxlength="28"
            placeholder="${escapeHtml(t.resultGuestNamePrompt)}" value="${escapeHtml(safeGetStorage('neon_guest_name'))}">
        ` : ''}
        <button type="button" class="btn btn-primary" id="btn-submit-ranking" ${submissionState?.submitting ? 'disabled' : ''}>
          ${escapeHtml(submissionState?.submitting ? t.resultSubmitting : t.resultSubmitRank)}
        </button>
      </div>
      ${submissionState?.error ? `<p class="error-text">${escapeHtml(submissionState.error)}</p>` : ''}
    `;
  }

  container.innerHTML = `
    <div class="result-board">
      <div class="result-top-bar">
        <div class="result-song-meta">
          <div class="meta-pill"><span class="meta-k">${escapeHtml(t.resultSongTitle)}</span><span class="meta-v">${escapeHtml(song.title)}</span></div>
          <div class="meta-pill"><span class="meta-k">${escapeHtml(t.resultArtist)}</span><span class="meta-v">${escapeHtml(song.artist || '—')}</span></div>
        </div>
        <div class="result-brand-meta">
          <span class="result-badge-ai">${escapeHtml(t.resultHeader)}</span>
          <span class="result-timestamp">${escapeHtml(nowStr)} · ${escapeHtml(singerName)}${user?.isVerifiedGoogle ? ' ✓' : ''}</span>
        </div>
      </div>

      <div class="result-main-grid">
        <div class="result-axes-card">
          ${axes.map((ax) => {
            const pct = Math.min(100, (ax.value / ax.max) * 100);
            return `
              <div class="axis-row">
                <div class="axis-head">
                  <span class="axis-name">${escapeHtml(ax.label)}</span>
                  <span class="axis-val"><strong>${ax.value.toFixed(3)}</strong> <small>/ ${ax.max}${escapeHtml(t.resultPointUnit)}</small></span>
                </div>
                <div class="axis-meter" role="progressbar" aria-label="${escapeHtml(ax.label)}" aria-valuenow="${ax.value.toFixed(1)}" aria-valuemin="0" aria-valuemax="${ax.max}">
                  <div class="axis-meter-fill" style="width:${pct.toFixed(1)}%; background:${ax.color}"></div>
                </div>
              </div>
            `;
          }).join('')}
        </div>

        <div class="result-hero-ring-wrap">
          <div class="score-ring-box">
            <svg class="score-ring-svg" viewBox="0 0 200 200" width="210" height="210" aria-hidden="true">
              <circle cx="100" cy="100" r="86" fill="none" stroke="var(--ring-track)" stroke-width="14" stroke-dasharray="10 4"/>
              <circle class="score-ring-progress" cx="100" cy="100" r="86" fill="none" stroke="url(#scoreGoldGrad)" stroke-width="14"
                stroke-dasharray="${ringCircumference.toFixed(1)}" stroke-dashoffset="${ringOffset.toFixed(1)}"
                stroke-linecap="butt" transform="rotate(-90 100 100)"/>
              <defs>
                <linearGradient id="scoreGoldGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stop-color="#00D4FF"/>
                  <stop offset="50%" stop-color="#F5B700"/>
                  <stop offset="100%" stop-color="#FF9F1C"/>
                </linearGradient>
              </defs>
            </svg>
            <div class="score-ring-center">
              <span class="score-ring-label">${escapeHtml(t.resultTotalLabel)}</span>
              <div class="score-big-num" id="animated-total-score">
                <span class="score-int">${parts.intPart}</span><span class="score-dec">.${parts.decPart}</span>
              </div>
              <span class="score-unit">${escapeHtml(t.resultPointUnit)} · <strong class="grade-chip">${escapeHtml(result.grade)}</strong></span>
            </div>
          </div>
        </div>

        <div class="result-right-col">
          <div class="ai-bonus-card">
            <span class="ai-bonus-label">${escapeHtml(t.resultAiBonus)}</span>
            <div class="ai-bonus-val">+${result.aiBonus.toFixed(3)}<small>${escapeHtml(t.resultPointUnit)}</small></div>
          </div>
          <div class="national-comp-card">
            <div class="nat-row">
              <span>${escapeHtml(t.resultNatAvg)}</span>
              <strong id="res-nat-avg-val">${escapeHtml(natAvgDisplay)}</strong>
            </div>
            <div class="nat-row">
              <span>${escapeHtml(t.resultNatRank)}</span>
              <strong id="res-nat-rank-val" class="nat-rank-highlight">${escapeHtml(natRankDisplay)}</strong>
            </div>
          </div>
        </div>
      </div>

      <div class="result-critique-box">
        <span class="critique-tag">${escapeHtml(t.resultCritiqueLabel)}</span>
        <div class="critique-lines">
          <p>${escapeHtml(critiqueLines[0])}</p>
          <p>${escapeHtml(critiqueLines[1])}</p>
        </div>
      </div>

      <div class="result-tech-panel">
        <div class="tech-counts-col">
          <h3 class="panel-subhead">${escapeHtml(t.resultTechDetail)}</h3>
          <div class="tech-stat-row tech-kobushi">
            <span class="tech-dot" aria-hidden="true">⚡</span>
            <span class="tech-name">${escapeHtml(t.techKobushi)}</span>
            <strong>${Number(result.kobushiCount) || 0} <small>${escapeHtml(t.timesUnit)}</small></strong>
          </div>
          <div class="tech-stat-row tech-shakuri">
            <span class="tech-dot" aria-hidden="true">↗</span>
            <span class="tech-name">${escapeHtml(t.techShakuri)}</span>
            <strong>${Number(result.shakuriCount) || 0} <small>${escapeHtml(t.timesUnit)}</small></strong>
          </div>
          <div class="tech-stat-row tech-vibrato">
            <span class="tech-dot" aria-hidden="true">≈</span>
            <span class="tech-name">${escapeHtml(t.techVibrato)}</span>
            <strong>${Number(result.vibratoCount) || 0} <small>${escapeHtml(t.timesUnit)}</small></strong>
          </div>
        </div>

        <div class="vibrato-matrix-col">
          <h3 class="panel-subhead">${escapeHtml(t.resultVibratoType)}</h3>
          <div class="vib-grid">
            ${vibRows.map((row) => `
              <span class="vib-row-label">${escapeHtml(row.label)}</span>
              ${vibCols.map((col) => {
                const key = `${row.key}_${col.key}`;
                const isActive = activeVibType === key;
                return `<div class="vib-cell${isActive ? ' active' : ''}" title="${escapeHtml(row.label)} / ${escapeHtml(col.label)}">${buildSineWaveSvg(row.cycles, col.amp, isActive)}</div>`;
              }).join('')}
            `).join('')}
            <span></span>
            ${vibCols.map((c) => `<span class="vib-col-label">${escapeHtml(c.label)}</span>`).join('')}
          </div>
        </div>

        <div class="rhythm-gauge-col">
          <h3 class="panel-subhead">${escapeHtml(t.resultRhythm)}</h3>
          <div class="rhythm-bars" aria-label="${escapeHtml(t.resultRhythm)}">
            ${barHeights.map((ht, i) => `
              <div class="rhythm-bar${i === activeRhythmIdx ? ' active' : ''}" style="height:${ht}%"></div>
            `).join('')}
          </div>
          <div class="rhythm-labels">
            <span>${escapeHtml(t.rhythmBack)}</span>
            <span>${escapeHtml(t.rhythmFront)}</span>
          </div>
        </div>
      </div>

      <div class="result-submit-area">${submitBlockHtml}</div>

      <div class="result-actions-bar">
        ${song.source === 'youtube' && !usedDemoMode && result.capturedNotes?.length >= 8
          ? `<button type="button" class="btn btn-secondary" id="btn-save-pitch-map" ${pitchMapState?.saving || pitchMapState?.saved ? 'disabled' : ''}>${escapeHtml(pitchMapState?.saved ? `✓ ${t.savePitchMapBtn}` : `${t.savePitchMapBtn} (${result.capturedNotes.length})`)}</button>`
          : ''
        }
        ${result.missedNoteIndices?.length > 0 && song.notes?.length > 0
          ? `<button type="button" class="btn btn-secondary" id="btn-pitch-training">${escapeHtml(t.resultPitchTraining)} (${result.missedNoteIndices.length})</button>`
          : ''
        }
        <button type="button" class="btn btn-secondary" id="btn-sing-again">${escapeHtml(t.resultSingAgain)}</button>
        <button type="button" class="btn btn-secondary" id="btn-share-card">${escapeHtml(t.resultShare)}</button>
        <button type="button" class="btn btn-ghost" id="btn-choose-another">${escapeHtml(t.resultChooseAnother)}</button>
      </div>
      ${pitchMapState?.saved ? `<p class="success-text" style="text-align:center">${escapeHtml(t.pitchMapSaved)}</p>` : ''}
    </div>
  `;

  animateScoreCounter(container.querySelector('#animated-total-score'), result.totalScore);

  const submitBtn = container.querySelector('#btn-submit-ranking');
  if (submitBtn && canSubmit) {
    submitBtn.addEventListener('click', () => {
      const guestInput = container.querySelector('#guest-rank-name');
      const guestName = guestInput ? guestInput.value.trim() : '';
      if (guestName) safeSetStorage('neon_guest_name', guestName);
      if (onSubmitRank) onSubmitRank(guestName);
    });
  }

  container.querySelector('#btn-save-pitch-map')?.addEventListener('click', () => onSavePitchMap && onSavePitchMap());
  container.querySelector('#btn-pitch-training')?.addEventListener('click', () => onPitchTraining && onPitchTraining());
  container.querySelector('#btn-sing-again')?.addEventListener('click', () => onSingAgain && onSingAgain());
  container.querySelector('#btn-share-card')?.addEventListener('click', () => onShareCard && onShareCard());
  container.querySelector('#btn-choose-another')?.addEventListener('click', () => onChooseAnother && onChooseAnother());
}

function animateScoreCounter(el, targetScore) {
  if (activeScoreRafId) {
    cancelAnimationFrame(activeScoreRafId);
    activeScoreRafId = null;
  }
  if (!el) return;

  const prefersReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (prefersReduced) {
    const { intPart, decPart } = formatScoreParts(targetScore);
    el.innerHTML = `<span class="score-int">${intPart}</span><span class="score-dec">.${decPart}</span>`;
    return;
  }

  const start = performance.now();
  const dur = 750;
  function tick(now) {
    const p = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - p, 3);
    const { intPart, decPart } = formatScoreParts(targetScore * eased);
    el.innerHTML = `<span class="score-int">${intPart}</span><span class="score-dec">.${decPart}</span>`;
    if (p < 1) {
      activeScoreRafId = requestAnimationFrame(tick);
    } else {
      activeScoreRafId = null;
    }
  }
  activeScoreRafId = requestAnimationFrame(tick);
}

/**
 * Generates a crisp 1200x675 PNG score card with measured typography (zero overlap for 100.000).
 */
export async function exportScoreCardPng({ song, result, t, user, nationalStats }) {
  const canvas = document.createElement('canvas');
  canvas.width = 1200;
  canvas.height = 675;
  const ctx = canvas.getContext('2d');

  const grad = ctx.createLinearGradient(0, 0, 1200, 675);
  grad.addColorStop(0, '#090D16');
  grad.addColorStop(0.5, '#121D33');
  grad.addColorStop(1, '#0A0F1A');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1200, 675);

  ctx.fillStyle = '#00D4FF';
  ctx.font = 'bold 26px system-ui, sans-serif';
  ctx.fillText('NEON SCORE  |  ' + t.resultHeader, 48, 56);

  ctx.fillStyle = '#F8FAFC';
  ctx.font = 'bold 34px system-ui, sans-serif';
  ctx.fillText(song.title.slice(0, 36), 48, 114);

  ctx.fillStyle = '#94A3B8';
  ctx.font = '22px system-ui, sans-serif';
  ctx.fillText(`${song.artist || ''}   ·   ${user ? user.name : t.guest}`, 48, 148);

  const cx = 600;
  const cy = 335;
  ctx.beginPath();
  ctx.arc(cx, cy, 138, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.lineWidth = 22;
  ctx.stroke();

  const endAngle = -Math.PI / 2 + (Math.min(100, result.totalScore) / 100) * Math.PI * 2;
  ctx.beginPath();
  ctx.arc(cx, cy, 138, -Math.PI / 2, endAngle);
  ctx.strokeStyle = '#F5B700';
  ctx.lineWidth = 22;
  ctx.stroke();

  ctx.fillStyle = '#F8FAFC';
  ctx.textAlign = 'center';
  ctx.font = 'bold 22px system-ui, sans-serif';
  ctx.fillText(t.resultTotalLabel, cx, cy - 52);

  // [M-8] Measure exact widths so 100.000 and 8.500 both center cleanly without overlap
  const { intPart, decPart } = formatScoreParts(result.totalScore);
  const decText = `.${decPart}`;
  ctx.font = 'bold 84px system-ui, sans-serif';
  const intW = ctx.measureText(intPart).width;
  ctx.font = 'bold 38px system-ui, sans-serif';
  const decW = ctx.measureText(decText).width;
  const startX = cx - (intW + decW) / 2;

  ctx.textAlign = 'left';
  ctx.fillStyle = '#F8FAFC';
  ctx.font = 'bold 84px system-ui, sans-serif';
  ctx.fillText(intPart, startX, cy + 28);
  ctx.fillStyle = '#F5B700';
  ctx.font = 'bold 38px system-ui, sans-serif';
  ctx.fillText(decText, startX + intW + 2, cy + 28);

  ctx.textAlign = 'center';
  ctx.font = 'bold 24px system-ui, sans-serif';
  ctx.fillStyle = '#00D4FF';
  ctx.fillText(`GRADE ${result.grade}  |  +${result.aiBonus.toFixed(3)} AI`, cx, cy + 78);

  ctx.textAlign = 'left';
  const axes = [
    [t.resultAxisPitch, result.pitchScore, 40, '#00D4FF'],
    [t.resultAxisStability, result.stabilityScore, 30, '#F5B700'],
    [t.resultAxisExpression, result.expressionScore, 15, '#00E599'],
    [t.resultAxisLongtone, result.longtoneScore, 10, '#F43F5E'],
    [t.resultAxisTechnique, result.techniqueScore, 5, '#38BDF8'],
  ];
  axes.forEach(([label, val, max, color], idx) => {
    const y = 215 + idx * 72;
    ctx.fillStyle = '#E2E8F0';
    ctx.font = 'bold 21px system-ui, sans-serif';
    ctx.fillText(`${label}`, 48, y);
    ctx.textAlign = 'right';
    ctx.fillText(`${val.toFixed(3)} / ${max}`, 390, y);
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(48, y + 12, 342, 14);
    ctx.fillStyle = color;
    ctx.fillRect(48, y + 12, 342 * Math.min(1, val / max), 14);
  });

  ctx.fillStyle = '#E2E8F0';
  ctx.font = 'bold 24px system-ui, sans-serif';
  ctx.fillText(`${t.techKobushi}: ${result.kobushiCount}`, 830, 240);
  ctx.fillText(`${t.techShakuri}: ${result.shakuriCount}`, 830, 290);
  ctx.fillText(`${t.techVibrato}: ${result.vibratoCount}`, 830, 340);

  if (nationalStats?.nationalRank) {
    ctx.fillStyle = '#F5B700';
    ctx.font = 'bold 30px system-ui, sans-serif';
    ctx.fillText(`${t.resultNatRank}: #${nationalStats.nationalRank}`, 830, 420);
  }
  ctx.fillStyle = '#94A3B8';
  ctx.font = '18px system-ui, sans-serif';
  ctx.fillText('https://github30.github.io/neon-js/', 48, 635);

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) return;

  const file = new File([blob], `neon-score-${intPart}.png`, { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({
        title: `NEON SCORE: ${result.totalScore.toFixed(3)} (${song.title})`,
        files: [file],
      });
      return;
    } catch {
      // Fall through to download
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `neon-score-${intPart}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
