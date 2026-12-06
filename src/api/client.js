/**
 * API Client for NEON SCORE Cloudflare Worker (D1 National Rankings, Google Auth, YouTube Proxy)
 */

import { APP_CONFIG } from '../config.js';

async function apiFetch(path, options = {}) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), options.timeoutMs || 10000);
  try {
    const resp = await fetch(`${APP_CONFIG.API_BASE}${path}`, {
      ...options,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.error || `HTTP ${resp.status}`);
    }
    return data;
  } finally {
    clearTimeout(timeoutId);
  }
}

export function fetchRankings({ tab = 'overall', songId = '', limit = 50 } = {}) {
  const params = new URLSearchParams({ tab, limit: String(limit) });
  if (songId) params.set('songId', songId);
  return apiFetch(`/api/rankings?${params.toString()}`, { method: 'GET' });
}

export function fetchPopularSongs() {
  return apiFetch('/api/songs/popular', { method: 'GET' });
}

export function fetchSongStats(songId) {
  return apiFetch(`/api/stats/${encodeURIComponent(songId)}`, { method: 'GET' });
}

export function submitScore(payload, idToken = null) {
  const headers = {};
  if (idToken) {
    headers.Authorization = `Bearer ${idToken}`;
  }
  return apiFetch('/api/scores', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
}

export function searchYouTube(q, lang = 'ja', maxResults = 8) {
  const params = new URLSearchParams({
    q,
    lang,
    maxResults: String(maxResults),
  });
  return apiFetch(`/api/youtube/search?${params.toString()}`, { method: 'GET' });
}

export function fetchYouTubeVideo(videoId) {
  const params = new URLSearchParams({ id: videoId });
  return apiFetch(`/api/youtube/video?${params.toString()}`, { method: 'GET' });
}

export function verifyGoogleCredential(credential) {
  return apiFetch('/api/auth/google', {
    method: 'POST',
    body: JSON.stringify({ credential }),
  });
}

export function fetchPitchMap(songId) {
  return apiFetch(`/api/pitch-map/${encodeURIComponent(songId)}`, { method: 'GET' });
}

export function savePitchMap({ songId, notes, detectedKey }) {
  return apiFetch('/api/pitch-map', {
    method: 'POST',
    body: JSON.stringify({ songId, notes, detectedKey }),
  });
}

export function fetchSyncedLyrics(q) {
  return apiFetch(`/api/lyrics?q=${encodeURIComponent(q)}`, { method: 'GET' });
}
