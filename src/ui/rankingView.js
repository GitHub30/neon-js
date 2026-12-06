/**
 * National Karaoke Ranking View (全国ランキング)
 * [M-1] Localized loading text
 * [M-7] Proper ARIA tabpanel & aria-controls
 * [L-1] Complete 5-segment mini-axis bar (100% total) & coerced numeric interpolations
 */

import { getCountryFlagSvg } from '../i18n/flags.js';
import { escapeHtml } from './resultView.js';

export function renderRankingView(container, {
  data,
  popularSongs,
  activeTab,
  selectedSongId,
  t,
  loading,
  error,
  onTabChange,
  onSongSelect,
  onChallenge,
}) {
  const rankings = data?.rankings || [];
  const summary = data?.summary;
  const top3 = rankings.slice(0, 3);

  container.innerHTML = `
    <div class="ranking-shell">
      <div class="section-header-row">
        <div>
          <h2 class="section-title">${escapeHtml(t.rankingTitle)}</h2>
          <p class="section-subtitle">${escapeHtml(t.rankingSubtitle)}</p>
        </div>
        ${summary ? `
          <div class="ranking-summary-strip">
            <div class="sum-chip"><span>${escapeHtml(t.rankingTotalEntries)}</span><strong>${Number(summary.totalEntries) || 0}</strong></div>
            <div class="sum-chip"><span>${escapeHtml(t.resultNatAvg)}</span><strong>${Number(summary.nationalAverage || 0).toFixed(3)}</strong></div>
            <div class="sum-chip"><span>${escapeHtml(t.rankingTopScore)}</span><strong>${Number(summary.topScore || 0).toFixed(3)}</strong></div>
          </div>
        ` : ''}
      </div>

      <div class="ranking-controls">
        <div class="segmented-tabs" role="tablist" aria-label="${escapeHtml(t.rankingTitle)}">
          <button type="button" role="tab" id="rtab-overall" aria-controls="ranking-tabpanel" class="seg-tab${activeTab === 'overall' ? ' active' : ''}" aria-selected="${activeTab === 'overall'}" data-rtab="overall">${escapeHtml(t.rankingTabOverall)}</button>
          <button type="button" role="tab" id="rtab-song" aria-controls="ranking-tabpanel" class="seg-tab${activeTab === 'song' ? ' active' : ''}" aria-selected="${activeTab === 'song'}" data-rtab="song">${escapeHtml(t.rankingTabSong)}</button>
          <button type="button" role="tab" id="rtab-recent" aria-controls="ranking-tabpanel" class="seg-tab${activeTab === 'recent' ? ' active' : ''}" aria-selected="${activeTab === 'recent'}" data-rtab="recent">${escapeHtml(t.rankingTabRecent)}</button>
        </div>

        ${activeTab === 'song' ? `
          <div class="ranking-song-picker">
            <label for="ranking-song-select" class="sr-only">${escapeHtml(t.rankingSelectSong)}</label>
            <select id="ranking-song-select" class="select-input">
              ${(popularSongs || []).map((s) => `
                <option value="${escapeHtml(s.song_id)}" ${s.song_id === selectedSongId ? 'selected' : ''}>
                  ${escapeHtml(s.title)} (${Number(s.entry_count) || 0})
                </option>
              `).join('')}
            </select>
          </div>
        ` : ''}
      </div>

      <div id="ranking-tabpanel" role="tabpanel" aria-labelledby="rtab-${escapeHtml(activeTab)}">
        ${loading ? `<div class="loading-box" role="status">${escapeHtml(t.loadingText)}</div>` : ''}
        ${error ? `<div class="error-banner" role="alert">${escapeHtml(error)}</div>` : ''}

        ${!loading && !error && top3.length > 0 && activeTab !== 'recent' ? `
          <div class="podium-grid">
            ${top3.map((row, i) => `
              <article class="podium-card podium-rank-${i + 1}">
                <div class="podium-rank-badge">#${i + 1}</div>
                <div class="podium-singer">
                  ${getCountryFlagSvg(row.country_code)}
                  <span class="podium-name">${escapeHtml(row.user_name)}</span>
                  ${row.is_verified_google ? `<span class="verified-pill" title="${escapeHtml(t.verifiedBadge)}">✓</span>` : ''}
                </div>
                <div class="podium-song">${escapeHtml(row.song_title)}</div>
                <div class="podium-score">${Number(row.total_score || 0).toFixed(3)}<small>${escapeHtml(t.resultPointUnit)}</small></div>
                <div class="podium-tech">
                  <span>⚡${Number(row.kobushi_count) || 0}</span>
                  <span>↗${Number(row.shakuri_count) || 0}</span>
                  <span>≈${Number(row.vibrato_count) || 0}</span>
                </div>
              </article>
            `).join('')}
          </div>
        ` : ''}

        ${!loading && !error && rankings.length === 0 ? `<p class="empty-state">${escapeHtml(t.rankingEmpty)}</p>` : ''}

        ${!loading && !error && rankings.length > 0 ? `
          <div class="ranking-table-wrap">
            <table class="ranking-table">
              <thead>
                <tr>
                  <th>${escapeHtml(t.rankingColRank)}</th>
                  <th>${escapeHtml(t.rankingColSinger)}</th>
                  <th>${escapeHtml(t.rankingColSong)}</th>
                  <th>${escapeHtml(t.rankingColScore)}</th>
                  <th>${escapeHtml(t.rankingColTech)}</th>
                  <th>${escapeHtml(t.rankingColAction)}</th>
                </tr>
              </thead>
              <tbody>
                ${rankings.map((row) => {
                  const rank = Number(row.rank) || 0;
                  const p = Math.min(40, Math.max(0, Number(row.pitch_score) || 0));
                  const s = Math.min(30, Math.max(0, Number(row.stability_score) || 0));
                  const e = Math.min(15, Math.max(0, Number(row.expression_score) || 0));
                  const l = Math.min(10, Math.max(0, Number(row.longtone_score) || 0));
                  const tc = Math.min(5, Math.max(0, Number(row.technique_score) || 0));
                  return `
                    <tr>
                      <td class="rank-cell"><span class="rank-num rank-n-${rank <= 3 ? rank : 'other'}">${rank}</span></td>
                      <td class="singer-cell">
                        <div class="singer-cell-inner">
                          ${getCountryFlagSvg(row.country_code)}
                          <span class="singer-name-text">${escapeHtml(row.user_name)}</span>
                          ${row.is_verified_google ? `<span class="verified-pill" title="${escapeHtml(t.verifiedBadge)}">✓</span>` : ''}
                        </div>
                      </td>
                      <td class="song-cell">
                        <div class="song-title-cell">${escapeHtml(row.song_title)}</div>
                        <div class="song-artist-cell">${escapeHtml(row.song_artist || '')}</div>
                      </td>
                      <td class="score-cell">
                        <strong>${Number(row.total_score || 0).toFixed(3)}</strong>
                        <div class="mini-axis-bar" title="P:${p.toFixed(1)} S:${s.toFixed(1)} E:${e.toFixed(1)} L:${l.toFixed(1)} T:${tc.toFixed(1)}">
                          <span style="width:${p.toFixed(1)}%;background:#00D4FF"></span>
                          <span style="width:${s.toFixed(1)}%;background:#F5B700"></span>
                          <span style="width:${e.toFixed(1)}%;background:#00E599"></span>
                          <span style="width:${l.toFixed(1)}%;background:#F43F5E"></span>
                          <span style="width:${tc.toFixed(1)}%;background:#38BDF8"></span>
                        </div>
                      </td>
                      <td class="tech-cell">
                        <span>⚡${Number(row.kobushi_count) || 0}</span>
                        <span>↗${Number(row.shakuri_count) || 0}</span>
                        <span>≈${Number(row.vibrato_count) || 0}</span>
                      </td>
                      <td class="action-cell">
                        ${row.source === 'preset' || row.youtube_id
                          ? `<button type="button" class="btn btn-sm btn-secondary challenge-btn" data-song-id="${escapeHtml(row.song_id)}" data-source="${escapeHtml(row.source)}" data-yt-id="${escapeHtml(row.youtube_id || '')}" data-title="${escapeHtml(row.song_title)}" data-artist="${escapeHtml(row.song_artist || '')}">${escapeHtml(t.rankingChallenge)}</button>`
                          : '<span class="muted-dash">—</span>'
                        }
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        ` : ''}
      </div>
    </div>
  `;

  container.querySelectorAll('[data-rtab]').forEach((btn) => {
    btn.addEventListener('click', () => onTabChange && onTabChange(btn.dataset.rtab));
  });

  container.querySelector('#ranking-song-select')?.addEventListener('change', (e) => {
    if (onSongSelect) onSongSelect(e.target.value);
  });

  container.querySelectorAll('.challenge-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (onChallenge) {
        onChallenge({
          songId: btn.dataset.songId,
          source: btn.dataset.source,
          youtubeId: btn.dataset.ytId || null,
          title: btn.dataset.title,
          artist: btn.dataset.artist,
        });
      }
    });
  });
}
