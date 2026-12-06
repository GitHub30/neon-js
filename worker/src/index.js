/**
 * NEON SCORE API — Hardened Cloudflare Worker + D1
 * Security & Anti-Cheat Hardening (Post Adversarial Review):
 *  - Immutable canonical song metadata on conflict (prevents title vandalism)
 *  - Server-side preset allowlist & YouTube songId/youtubeId binding check
 *  - Server-side AI Bonus recomputation, technique bound verification & per-user best score dedup
 *  - Cryptographic RS256 Google One Tap JWKS verification with cache-bust on key rotation + cooldown + email_verified
 *  - Atomic D1 rate limiting with automatic expired-row pruning across ALL write & YouTube endpoints
 *  - Strict CORS allowlist, URL sanitization, and exact rank tie-breaker parity
 */

const VALID_VIBRATO_TYPES = new Set([
  'fast_shallow', 'fast_standard', 'fast_deep',
  'standard_shallow', 'standard_standard', 'standard_deep',
  'slow_shallow', 'slow_standard', 'slow_deep',
  'none',
]);

const VALID_SOURCES = new Set(['preset', 'youtube', 'upload']);
const VALID_LANGS = new Set(['ja', 'en', 'zh', 'ko', 'vi']);
const YOUTUBE_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const COUNTRY_RE = /^[A-Z]{2}$/;

// Canonical built-in preset allowlist (prevents spoofed preset IDs or title/duration tampering)
const PRESET_SONGS_CANONICAL = new Map([
  ['preset:happy-birthday', { title: 'ハッピー・バースデイ・トゥ・ユー', artist: 'Traditional', durationSec: 28 }],
  ['preset:nanatsu-no-ko', { title: '七つの子', artist: '童謡 (本居長世)', durationSec: 34 }],
  ['preset:sakura-sakura', { title: 'さくらさくら', artist: '日本古謡', durationSec: 36 }],
  ['preset:furusato', { title: '故郷 (ふるさと)', artist: '文部省唱歌 (岡野貞一)', durationSec: 38 }],
  ['preset:twinkle-star', { title: 'きらきら星 (Twinkle Star)', artist: 'Traditional', durationSec: 30 }],
  ['preset:auld-lang-syne', { title: '蛍の光 (Auld Lang Syne)', artist: 'Scottish Folk', durationSec: 36 }],
]);

// In-memory JWKS cache per isolate with refresh cooldown (prevents kid-spam amplification)
let jwksCache = { keys: null, expiresAt: 0, lastForceRefreshAt: 0 };

function getAllowedOrigins(env) {
  const raw = env.ALLOWED_ORIGINS || 'https://github30.github.io';
  return new Set(raw.split(',').map((s) => s.trim()).filter(Boolean));
}

function buildCorsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = getAllowedOrigins(env);
  const headers = {
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  };
  if (allowed.has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

function jsonResponse(data, status, request, env, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...buildCorsHeaders(request, env),
      ...extraHeaders,
    },
  });
}

function sanitizeText(str, maxLen) {
  if (typeof str !== 'string') return '';
  return str
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function sanitizeUrl(urlStr) {
  if (typeof urlStr !== 'string' || !urlStr) return null;
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'https:') return null;
    const allowedHosts = [
      'lh3.googleusercontent.com',
      'i.ytimg.com',
      'i1.ytimg.com',
      'i2.ytimg.com',
      'i3.ytimg.com',
      'i4.ytimg.com',
      'img.youtube.com',
    ];
    if (!allowedHosts.includes(parsed.hostname)) return null;
    return parsed.toString().slice(0, 300);
  } catch {
    return null;
  }
}

function base64UrlToUint8Array(base64Url) {
  if (typeof base64Url !== 'string' || !/^[A-Za-z0-9_-]+$/.test(base64Url)) {
    throw new Error('Invalid base64url encoding');
  }
  const padded = base64Url.replace(/-/g, '+').replace(/_/g, '/')
    + '='.repeat((4 - (base64Url.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function fetchGoogleJwks(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && jwksCache.keys && now < jwksCache.expiresAt) {
    return jwksCache.keys;
  }
  if (forceRefresh && jwksCache.keys && now - jwksCache.lastForceRefreshAt < 30_000) {
    return jwksCache.keys;
  }

  // Bypass Cloudflare edge cache on forced key-rotation refresh
  const url = forceRefresh
    ? `https://www.googleapis.com/oauth2/v3/certs?cb=${Math.floor(now / 30000)}`
    : 'https://www.googleapis.com/oauth2/v3/certs';
  const resp = await fetch(url, {
    cf: forceRefresh ? { cacheTtl: 0, cacheEverything: false } : { cacheTtl: 1800, cacheEverything: true },
  });
  if (!resp.ok) {
    throw new Error('Failed to fetch Google JWKS');
  }
  const data = await resp.json();
  const keys = Array.isArray(data.keys) ? data.keys : [];
  jwksCache = {
    keys,
    expiresAt: now + 1800 * 1000,
    lastForceRefreshAt: forceRefresh ? now : jwksCache.lastForceRefreshAt,
  };
  return keys;
}

/**
 * Cryptographically verify a Google One Tap ID token (JWT RS256)
 */
async function verifyGoogleIdToken(token, expectedClientId) {
  if (!expectedClientId || typeof expectedClientId !== 'string') {
    throw new Error('OAuth client not configured');
  }
  if (typeof token !== 'string' || token.length > 4096) {
    throw new Error('Invalid credential');
  }
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Malformed JWT');

  const [headerB64, payloadB64, sigB64] = parts;
  let header;
  let payload;
  let signature;
  try {
    header = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(headerB64)));
    payload = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(payloadB64)));
    signature = base64UrlToUint8Array(sigB64);
  } catch {
    throw new Error('Invalid JWT encoding');
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || header.kid.length > 128) {
    throw new Error('Unsupported JWT algorithm');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.iss !== 'https://accounts.google.com' && payload.iss !== 'accounts.google.com') {
    throw new Error('Invalid token issuer');
  }
  if (payload.aud !== expectedClientId) {
    throw new Error('Token audience mismatch');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec - 30) {
    throw new Error('Token expired');
  }
  if (typeof payload.nbf === 'number' && payload.nbf > nowSec + 60) {
    throw new Error('Token not yet valid');
  }
  if (typeof payload.sub !== 'string' || !payload.sub) {
    throw new Error('Missing subject');
  }
  if (payload.email_verified !== true) {
    throw new Error('Unverified Google account');
  }

  let keys = await fetchGoogleJwks(false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await fetchGoogleJwks(true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk || jwk.kty !== 'RSA' || (jwk.use && jwk.use !== 'sig')) {
    throw new Error('Unknown or invalid signing key');
  }

  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  );

  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    signature,
    signingInput,
  );

  if (!valid) {
    throw new Error('Invalid token signature');
  }

  return {
    sub: payload.sub,
    name: sanitizeText(payload.name || payload.given_name || 'Google User', 40) || 'Google User',
    picture: sanitizeUrl(payload.picture),
    exp: payload.exp,
  };
}

/**
 * Atomic D1 sliding-window rate limiter with probabilistic expired-row pruning
 */
async function checkRateLimit(env, bucketKey, maxRequests, windowSeconds) {
  const nowSec = Math.floor(Date.now() / 1000);

  const row = await env.DB.prepare(`
    INSERT INTO rate_limits (key, count, window_start)
    VALUES (?, 1, ?)
    ON CONFLICT(key) DO UPDATE SET
      count = CASE WHEN (? - rate_limits.window_start) >= ? THEN 1 ELSE rate_limits.count + 1 END,
      window_start = CASE WHEN (? - rate_limits.window_start) >= ? THEN ? ELSE rate_limits.window_start END
    RETURNING count, window_start
  `).bind(bucketKey, nowSec, nowSec, windowSeconds, nowSec, windowSeconds, nowSec).first();

  // Probabilistically prune expired rows (> 1 hour old) to prevent unbounded D1 growth
  if (Math.random() < 0.05) {
    env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?')
      .bind(nowSec - 3600)
      .run()
      .catch(() => {});
  }

  const count = row?.count ?? 1;
  const windowStart = row?.window_start ?? nowSec;
  if (count > maxRequests) {
    return { allowed: false, retryAfter: Math.max(1, windowSeconds - (nowSec - windowStart)) };
  }
  return { allowed: true, remaining: maxRequests - count };
}

function getClientIp(request) {
  return request.headers.get('CF-Connecting-IP')
    || request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim()
    || 'anon';
}

function parseDurationIso8601(iso) {
  if (typeof iso !== 'string') return 0;
  const m = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!m) return 0;
  return (parseInt(m[1] || '0', 10) * 3600)
    + (parseInt(m[2] || '0', 10) * 60)
    + parseInt(m[3] || '0', 10);
}

function clampNum(val, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  if (n < min || n > max) return null;
  return n;
}

async function handleHealth(request, env) {
  const countRow = await env.DB.prepare('SELECT COUNT(*) AS total FROM scores').first();
  return jsonResponse({
    ok: true,
    service: 'neon-js-api',
    totalScores: countRow?.total ?? 0,
    timestamp: new Date().toISOString(),
  }, 200, request, env);
}

async function handleGoogleAuth(request, env) {
  const rl = await checkRateLimit(env, `auth:${getClientIp(request)}`, 30, 600);
  if (!rl.allowed) {
    return jsonResponse({ error: 'Too many authentication attempts' }, 429, request, env, {
      'Retry-After': String(rl.retryAfter),
    });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400, request, env);
  }
  try {
    const user = await verifyGoogleIdToken(body.credential, env.GOOGLE_OAUTH_CLIENT_ID);
    return jsonResponse({
      verified: true,
      user: {
        id: `google:${user.sub}`,
        name: user.name,
        picture: user.picture,
        isVerifiedGoogle: true,
        exp: user.exp,
      },
    }, 200, request, env);
  } catch (err) {
    return jsonResponse({ error: err.message || 'Token verification failed' }, 401, request, env);
  }
}

async function handleGetRankings(request, env, url) {
  const tab = url.searchParams.get('tab') || 'overall';
  const songId = sanitizeText(url.searchParams.get('songId') || '', 120);
  const limitRaw = parseInt(url.searchParams.get('limit') || '50', 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 100) : 50;

  let rows;
  let summary = null;

  if (tab === 'song' && songId) {
    // Per-song ranking: best score per user_id so one account cannot flood the song board
    const res = await env.DB.prepare(`
      WITH ranked_user AS (
        SELECT sc.*,
               ROW_NUMBER() OVER (PARTITION BY sc.user_id ORDER BY sc.total_score DESC, sc.created_at ASC) AS rn
        FROM scores sc
        WHERE sc.song_id = ?
      )
      SELECT sc.id, sc.song_id, s.title AS song_title, s.artist AS song_artist, s.source, s.youtube_id, s.thumbnail_url,
             sc.user_name, sc.user_picture, sc.is_verified_google, sc.country_code,
             sc.total_score, sc.pitch_score, sc.stability_score, sc.expression_score,
             sc.longtone_score, sc.technique_score, sc.ai_bonus,
             sc.kobushi_count, sc.shakuri_count, sc.vibrato_count, sc.vibrato_type, sc.rhythm_offset, sc.created_at
      FROM ranked_user sc
      JOIN songs s ON s.song_id = sc.song_id
      WHERE sc.rn = 1
      ORDER BY sc.total_score DESC, sc.created_at ASC
      LIMIT ?
    `).bind(songId, limit).all();
    rows = res.results || [];

    const stats = await env.DB.prepare(`
      SELECT COUNT(*) AS total_entries, AVG(total_score) AS avg_score, MAX(total_score) AS top_score
      FROM scores WHERE song_id = ?
    `).bind(songId).first();
    summary = {
      songId,
      totalEntries: stats?.total_entries || 0,
      nationalAverage: stats?.avg_score ? Number(Number(stats.avg_score).toFixed(3)) : 0,
      topScore: stats?.top_score ? Number(Number(stats.top_score).toFixed(3)) : 0,
    };
  } else if (tab === 'recent') {
    const res = await env.DB.prepare(`
      SELECT sc.id, sc.song_id, s.title AS song_title, s.artist AS song_artist, s.source, s.youtube_id, s.thumbnail_url,
             sc.user_name, sc.user_picture, sc.is_verified_google, sc.country_code,
             sc.total_score, sc.pitch_score, sc.stability_score, sc.expression_score,
             sc.longtone_score, sc.technique_score, sc.ai_bonus,
             sc.kobushi_count, sc.shakuri_count, sc.vibrato_count, sc.vibrato_type, sc.rhythm_offset, sc.created_at
      FROM scores sc
      JOIN songs s ON s.song_id = sc.song_id
      ORDER BY sc.created_at DESC
      LIMIT ?
    `).bind(limit).all();
    rows = res.results || [];
  } else {
    // Overall national ranking: top personal best per (user_id, song_id)
    const res = await env.DB.prepare(`
      WITH ranked_entry AS (
        SELECT sc.*,
               ROW_NUMBER() OVER (PARTITION BY sc.user_id, sc.song_id ORDER BY sc.total_score DESC, sc.created_at ASC) AS rn
        FROM scores sc
      )
      SELECT sc.id, sc.song_id, s.title AS song_title, s.artist AS song_artist, s.source, s.youtube_id, s.thumbnail_url,
             sc.user_name, sc.user_picture, sc.is_verified_google, sc.country_code,
             sc.total_score, sc.pitch_score, sc.stability_score, sc.expression_score,
             sc.longtone_score, sc.technique_score, sc.ai_bonus,
             sc.kobushi_count, sc.shakuri_count, sc.vibrato_count, sc.vibrato_type, sc.rhythm_offset, sc.created_at
      FROM ranked_entry sc
      JOIN songs s ON s.song_id = sc.song_id
      WHERE sc.rn = 1
      ORDER BY sc.total_score DESC, sc.created_at ASC
      LIMIT ?
    `).bind(limit).all();
    rows = res.results || [];

    const stats = await env.DB.prepare(`
      SELECT COUNT(*) AS total_entries, AVG(total_score) AS avg_score, MAX(total_score) AS top_score
      FROM scores
    `).first();
    summary = {
      totalEntries: stats?.total_entries || 0,
      nationalAverage: stats?.avg_score ? Number(Number(stats.avg_score).toFixed(3)) : 0,
      topScore: stats?.top_score ? Number(Number(stats.top_score).toFixed(3)) : 0,
    };
  }

  return jsonResponse({
    tab,
    summary,
    rankings: rows.map((r, idx) => ({
      rank: idx + 1,
      ...r,
      is_verified_google: Boolean(r.is_verified_google),
    })),
  }, 200, request, env, { 'Cache-Control': 'public, max-age=15' });
}

async function handleGetPopularSongs(request, env) {
  const res = await env.DB.prepare(`
    SELECT s.song_id, s.source, s.title, s.artist, s.youtube_id, s.thumbnail_url, s.duration_sec,
           COUNT(sc.id) AS entry_count,
           ROUND(AVG(sc.total_score), 3) AS avg_score,
           ROUND(MAX(sc.total_score), 3) AS top_score
    FROM songs s
    LEFT JOIN scores sc ON sc.song_id = s.song_id
    GROUP BY s.song_id
    ORDER BY entry_count DESC, s.play_count DESC
    LIMIT 30
  `).all();
  return jsonResponse({ songs: res.results || [] }, 200, request, env, {
    'Cache-Control': 'public, max-age=30',
  });
}

async function handleGetSongStats(request, env, rawSongId) {
  let decoded;
  try {
    decoded = decodeURIComponent(rawSongId);
  } catch {
    return jsonResponse({ error: 'Malformed songId encoding' }, 400, request, env);
  }
  const cleanId = sanitizeText(decoded, 120);
  if (!cleanId) return jsonResponse({ error: 'Invalid songId' }, 400, request, env);

  const stats = await env.DB.prepare(`
    SELECT COUNT(*) AS total_entries, AVG(total_score) AS avg_score, MAX(total_score) AS top_score
    FROM scores WHERE song_id = ?
  `).bind(cleanId).first();

  return jsonResponse({
    songId: cleanId,
    totalEntries: stats?.total_entries || 0,
    nationalAverage: stats?.avg_score ? Number(Number(stats.avg_score).toFixed(3)) : 0,
    topScore: stats?.top_score ? Number(Number(stats.top_score).toFixed(3)) : 0,
  }, 200, request, env, { 'Cache-Control': 'public, max-age=15' });
}

async function handlePostScore(request, env) {
  const ip = getClientIp(request);
  const rl = await checkRateLimit(env, `score:${ip}`, 10, 600);
  if (!rl.allowed) {
    return jsonResponse(
      { error: 'Rate limit exceeded. Please wait before submitting more scores.' },
      429,
      request,
      env,
      { 'Retry-After': String(rl.retryAfter || 60) },
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400, request, env);
  }

  // Optional verified Google One Tap token via Authorization: Bearer <idToken>
  let verifiedUser = null;
  const authHeader = request.headers.get('Authorization') || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) {
      try {
        verifiedUser = await verifyGoogleIdToken(token, env.GOOGLE_OAUTH_CLIENT_ID);
      } catch (err) {
        return jsonResponse({ error: `Google auth failed: ${err.message}` }, 401, request, env);
      }
    }
  }

  const source = VALID_SOURCES.has(body.source) ? body.source : null;
  let songId = sanitizeText(body.songId, 120);
  let title = sanitizeText(body.title, 140);
  let artist = sanitizeText(body.artist || '', 100);
  let youtubeId = body.youtubeId && YOUTUBE_ID_RE.test(String(body.youtubeId))
    ? String(body.youtubeId)
    : null;
  let thumbnailUrl = sanitizeUrl(body.thumbnailUrl);
  let durationSec = clampNum(body.durationSec ?? 0, 0, 7200);

  if (!source || !songId || !title || durationSec === null) {
    return jsonResponse({ error: 'Invalid song metadata' }, 400, request, env);
  }

  // [C-1] Enforce canonical preset allowlist & strict YouTube songId binding
  if (source === 'preset') {
    const canonical = PRESET_SONGS_CANONICAL.get(songId);
    if (!canonical) {
      return jsonResponse({ error: 'Unknown preset song ID' }, 400, request, env);
    }
    title = canonical.title;
    artist = canonical.artist;
    durationSec = canonical.durationSec;
    youtubeId = null;
    thumbnailUrl = null;
  } else if (source === 'youtube') {
    if (!youtubeId || songId !== `yt:${youtubeId}`) {
      return jsonResponse({ error: 'YouTube songId must match yt:<videoId>' }, 400, request, env);
    }
  } else if (source === 'upload') {
    if (!songId.startsWith('upload:')) {
      return jsonResponse({ error: 'Upload songId must use upload: prefix' }, 400, request, env);
    }
    youtubeId = null;
    thumbnailUrl = null;
  }

  const pitchScore = clampNum(body.pitchScore, 0, 40);
  const stabilityScore = clampNum(body.stabilityScore, 0, 30);
  const expressionScore = clampNum(body.expressionScore, 0, 15);
  const longtoneScore = clampNum(body.longtoneScore, 0, 10);
  const rawTechScore = clampNum(body.techniqueScore, 0, 5);
  const singingDurationSec = clampNum(body.singingDurationSec, 8, 7200);

  if (
    pitchScore === null || stabilityScore === null || expressionScore === null
    || longtoneScore === null || rawTechScore === null || singingDurationSec === null
  ) {
    return jsonResponse({ error: 'Score values out of valid bounds (minimum 8s singing required)' }, 400, request, env);
  }

  if (durationSec > 0 && singingDurationSec > durationSec + 15) {
    return jsonResponse({ error: 'Singing duration exceeds song duration' }, 400, request, env);
  }

  const kobushiCount = Math.floor(clampNum(body.kobushiCount ?? 0, 0, 200) ?? 0);
  const shakuriCount = Math.floor(clampNum(body.shakuriCount ?? 0, 0, 200) ?? 0);
  const vibratoCount = Math.floor(clampNum(body.vibratoCount ?? 0, 0, 200) ?? 0);
  const vibratoType = VALID_VIBRATO_TYPES.has(body.vibratoType) ? body.vibratoType : 'none';
  const rhythmOffset = clampNum(body.rhythmOffset ?? 0, -3, 3) ?? 0;

  // [C-2] Server-side anti-cheat consistency bounds matching scoringEngine.js formulas
  const maxTechAllowed = Math.min(
    5,
    Math.min(2.2, vibratoCount * 0.28)
      + Math.min(1.6, shakuriCount * 0.22)
      + Math.min(1.2, kobushiCount * 0.32)
      + Math.min(1.4, (pitchScore / 40) * 1.4),
  );
  const techniqueScore = Number(Math.min(rawTechScore, Math.max(1.4, maxTechAllowed + 0.05)).toFixed(3));

  // Recompute AI Bonus deterministically server-side (prevents fabricated +10.000 bonus)
  const computedAiBonus = Math.min(
    10,
    Math.max(
      0,
      (expressionScore / 15) * 4.2 + (techniqueScore / 5) * 3.4 + (stabilityScore / 30) * 2.4,
    ),
  );
  const aiBonus = Number(Math.min(computedAiBonus, clampNum(body.aiBonus ?? computedAiBonus, 0, 10) ?? computedAiBonus).toFixed(3));

  const rawTotal = pitchScore + stabilityScore + expressionScore + longtoneScore + techniqueScore + aiBonus;
  const totalScore = Number(Math.min(100, Math.max(0, rawTotal)).toFixed(3));

  const userId = verifiedUser
    ? `google:${verifiedUser.sub}`
    : `guest:${ip.slice(0, 24)}`;
  const userName = verifiedUser
    ? verifiedUser.name
    : (sanitizeText(body.userName || 'Guest', 32) || 'Guest');
  const userPicture = verifiedUser ? verifiedUser.picture : null;
  const isVerifiedGoogle = verifiedUser ? 1 : 0;

  // [L-2] Prefer Cloudflare's verified geo country over client-supplied value
  const cfCountry = (request.cf?.country || '').toUpperCase();
  const bodyCountry = typeof body.countryCode === 'string' ? body.countryCode.toUpperCase() : '';
  const countryCode = COUNTRY_RE.test(cfCountry)
    ? cfCountry
    : (COUNTRY_RE.test(bodyCountry) ? bodyCountry : 'JP');

  // [C-1] Immutable song title on conflict — ONLY increment play_count!
  await env.DB.prepare(`
    INSERT INTO songs (song_id, source, title, artist, youtube_id, thumbnail_url, duration_sec, play_count)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1)
    ON CONFLICT(song_id) DO UPDATE SET
      play_count = play_count + 1
  `).bind(songId, source, title, artist, youtubeId, thumbnailUrl, Math.round(durationSec)).run();

  const scoreId = crypto.randomUUID();
  const createdAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  await env.DB.prepare(`
    INSERT INTO scores (
      id, song_id, user_id, user_name, user_picture, is_verified_google, country_code,
      total_score, pitch_score, stability_score, expression_score, longtone_score, technique_score, ai_bonus,
      kobushi_count, shakuri_count, vibrato_count, vibrato_type, rhythm_offset, singing_duration_sec, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    scoreId, songId, userId, userName, userPicture, isVerifiedGoogle, countryCode,
    totalScore,
    Number(pitchScore.toFixed(3)),
    Number(stabilityScore.toFixed(3)),
    Number(expressionScore.toFixed(3)),
    Number(longtoneScore.toFixed(3)),
    techniqueScore,
    aiBonus,
    kobushiCount, shakuriCount, vibratoCount, vibratoType,
    Number(rhythmOffset.toFixed(2)),
    Number(singingDurationSec.toFixed(1)),
    createdAt,
  ).run();

  // Exact tie-breaker parity with ORDER BY total_score DESC, created_at ASC
  const rankRow = await env.DB.prepare(`
    SELECT COUNT(*) + 1 AS national_rank
    FROM scores
    WHERE song_id = ?
      AND (total_score > ? OR (total_score = ? AND created_at < ?))
  `).bind(songId, totalScore, totalScore, createdAt).first();

  const songStats = await env.DB.prepare(`
    SELECT COUNT(*) AS total_players, AVG(total_score) AS national_avg, MAX(total_score) AS top_score
    FROM scores
    WHERE song_id = ?
  `).bind(songId).first();

  return jsonResponse({
    id: scoreId,
    songId,
    totalScore,
    aiBonus,
    nationalRank: rankRow?.national_rank || 1,
    totalPlayers: songStats?.total_players || 1,
    nationalAverage: songStats?.national_avg ? Number(Number(songStats.national_avg).toFixed(3)) : totalScore,
    topScore: songStats?.top_score ? Number(Number(songStats.top_score).toFixed(3)) : totalScore,
    isVerifiedGoogle: Boolean(isVerifiedGoogle),
  }, 201, request, env);
}

async function handleYoutubeSearch(request, env, url) {
  if (!env.YOUTUBE_DATA_API_KEY) {
    return jsonResponse({ error: 'YouTube API not configured on server' }, 503, request, env);
  }

  const q = sanitizeText(url.searchParams.get('q') || '', 100);
  if (!q) {
    return jsonResponse({ error: 'Query parameter q is required' }, 400, request, env);
  }

  const rawLang = sanitizeText(url.searchParams.get('lang') || 'ja', 5).toLowerCase();
  const lang = VALID_LANGS.has(rawLang) ? rawLang : 'ja';
  const maxResults = Math.min(Math.max(parseInt(url.searchParams.get('maxResults') || '8', 10) || 8, 1), 12);

  // Check Cloudflare Edge Cache first (saves YouTube API quota)
  const cache = caches.default;
  const cacheUrl = new URL(`https://cache.neon-js-api.internal/yt-search?q=${encodeURIComponent(q.toLowerCase())}&lang=${lang}&n=${maxResults}`);
  const cacheKey = new Request(cacheUrl.toString(), { method: 'GET' });
  const cached = await cache.match(cacheKey);
  if (cached) {
    const cachedData = await cached.json();
    return jsonResponse({ ...cachedData, cached: true }, 200, request, env, {
      'Cache-Control': 'public, max-age=1800',
    });
  }

  // Tight rate limit for uncached search.list calls (100 YouTube quota units each)
  const rl = await checkRateLimit(env, `yt-search:${getClientIp(request)}`, 12, 600);
  if (!rl.allowed) {
    return jsonResponse({ error: 'YouTube search rate limit exceeded. Try again shortly.' }, 429, request, env, {
      'Retry-After': String(rl.retryAfter),
    });
  }

  const ytUrl = new URL('https://www.googleapis.com/youtube/v3/search');
  ytUrl.searchParams.set('part', 'snippet');
  ytUrl.searchParams.set('type', 'video');
  ytUrl.searchParams.set('videoEmbeddable', 'true');
  ytUrl.searchParams.set('maxResults', String(maxResults));
  ytUrl.searchParams.set('relevanceLanguage', lang);
  ytUrl.searchParams.set('q', q);
  ytUrl.searchParams.set('key', env.YOUTUBE_DATA_API_KEY);

  const ytResp = await fetch(ytUrl.toString());
  if (!ytResp.ok) {
    return jsonResponse({ error: 'YouTube search temporarily unavailable', status: ytResp.status }, 502, request, env);
  }
  const ytJson = await ytResp.json();
  const items = (ytJson.items || [])
    .filter((item) => item?.id?.videoId && YOUTUBE_ID_RE.test(item.id.videoId))
    .map((item) => ({
      videoId: item.id.videoId,
      title: sanitizeText(item.snippet?.title || '', 140),
      channelTitle: sanitizeText(item.snippet?.channelTitle || '', 100),
      thumbnail: sanitizeUrl(item.snippet?.thumbnails?.medium?.url || item.snippet?.thumbnails?.default?.url) || '',
      publishedAt: item.snippet?.publishedAt || '',
    }));

  const payload = { items };
  await cache.put(cacheKey, new Response(JSON.stringify(payload), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' },
  }));

  return jsonResponse({ ...payload, cached: false }, 200, request, env, {
    'Cache-Control': 'public, max-age=1800',
  });
}

async function handleYoutubeVideo(request, env, url) {
  if (!env.YOUTUBE_DATA_API_KEY) {
    return jsonResponse({ error: 'YouTube API not configured on server' }, 503, request, env);
  }
  const videoId = sanitizeText(url.searchParams.get('id') || '', 20);
  if (!YOUTUBE_ID_RE.test(videoId)) {
    return jsonResponse({ error: 'Invalid YouTube video ID' }, 400, request, env);
  }

  const cache = caches.default;
  const cacheKey = new Request(`https://cache.neon-js-api.internal/yt-video?id=${videoId}`, { method: 'GET' });
  const cached = await cache.match(cacheKey);
  if (cached) {
    return jsonResponse(await cached.json(), 200, request, env, { 'Cache-Control': 'public, max-age=3600' });
  }

  // [H-2] Rate-limit uncached video lookups to protect YouTube API quota
  const rl = await checkRateLimit(env, `yt-vid:${getClientIp(request)}`, 30, 600);
  if (!rl.allowed) {
    return jsonResponse({ error: 'YouTube lookup rate limit exceeded. Try again shortly.' }, 429, request, env, {
      'Retry-After': String(rl.retryAfter),
    });
  }

  const ytUrl = new URL('https://www.googleapis.com/youtube/v3/videos');
  ytUrl.searchParams.set('part', 'snippet,contentDetails,status');
  ytUrl.searchParams.set('id', videoId);
  ytUrl.searchParams.set('key', env.YOUTUBE_DATA_API_KEY);

  const ytResp = await fetch(ytUrl.toString());
  if (!ytResp.ok) {
    return jsonResponse({ error: 'YouTube video lookup failed' }, 502, request, env);
  }
  const ytJson = await ytResp.json();
  const v = ytJson.items?.[0];
  if (!v) {
    return jsonResponse({ error: 'Video not found' }, 404, request, env);
  }

  const payload = {
    videoId: v.id,
    title: sanitizeText(v.snippet?.title || '', 140),
    channelTitle: sanitizeText(v.snippet?.channelTitle || '', 100),
    thumbnail: sanitizeUrl(v.snippet?.thumbnails?.medium?.url || v.snippet?.thumbnails?.default?.url) || '',
    durationSec: parseDurationIso8601(v.contentDetails?.duration || ''),
    embeddable: v.status?.embeddable !== false,
  };

  await cache.put(cacheKey, new Response(JSON.stringify(payload), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=86400' },
  }));

  return jsonResponse(payload, 200, request, env, { 'Cache-Control': 'public, max-age=3600' });
}

async function handleGetPitchMap(request, env, rawSongId) {
  let decoded;
  try {
    decoded = decodeURIComponent(rawSongId);
  } catch {
    return jsonResponse({ error: 'Malformed songId encoding' }, 400, request, env);
  }
  const songId = sanitizeText(decoded, 120);
  if (!songId) return jsonResponse({ error: 'Invalid songId' }, 400, request, env);

  const row = await env.DB.prepare(
    'SELECT song_id, notes_json, detected_key, note_count, updated_at FROM pitch_maps WHERE song_id = ?',
  ).bind(songId).first();

  if (!row) {
    return jsonResponse({ found: false, songId, notes: [], detectedKey: '' }, 200, request, env, {
      'Cache-Control': 'public, max-age=30',
    });
  }

  let notes = [];
  try {
    notes = JSON.parse(row.notes_json);
  } catch {
    notes = [];
  }

  return jsonResponse({
    found: true,
    songId: row.song_id,
    notes,
    detectedKey: row.detected_key || '',
    noteCount: row.note_count || notes.length,
    updatedAt: row.updated_at,
  }, 200, request, env, { 'Cache-Control': 'public, max-age=60' });
}

async function handlePostPitchMap(request, env) {
  const rl = await checkRateLimit(env, `pmap:${getClientIp(request)}`, 6, 600);
  if (!rl.allowed) {
    return jsonResponse({ error: 'Rate limit exceeded' }, 429, request, env, {
      'Retry-After': String(rl.retryAfter),
    });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400, request, env);
  }

  const songId = sanitizeText(body.songId || '', 120);
  if (!songId.startsWith('yt:') || !YOUTUBE_ID_RE.test(songId.slice(3))) {
    return jsonResponse({ error: 'Pitch maps can only be saved for valid yt:<videoId> songs' }, 400, request, env);
  }

  if (!Array.isArray(body.notes) || body.notes.length < 8 || body.notes.length > 2000) {
    return jsonResponse({ error: 'Pitch map requires 8..2000 valid notes' }, 400, request, env);
  }

  const cleanNotes = [];
  for (const n of body.notes) {
    const start = clampNum(n?.start, 0, 7200);
    const end = clampNum(n?.end, 0, 7200);
    const midi = clampNum(n?.midi, 36, 96);
    if (start === null || end === null || midi === null || end <= start + 0.06 || (end - start) > 20) {
      continue;
    }
    cleanNotes.push({
      start: Number(start.toFixed(3)),
      end: Number(end.toFixed(3)),
      duration: Number((end - start).toFixed(3)),
      midi: Math.round(midi),
    });
  }

  if (cleanNotes.length < 8) {
    return jsonResponse({ error: 'Insufficient valid notes in pitch map' }, 400, request, env);
  }

  cleanNotes.sort((a, b) => a.start - b.start);
  const detectedKey = sanitizeText(body.detectedKey || '', 32);
  const notesJson = JSON.stringify(cleanNotes);
  if (notesJson.length > 180_000) {
    return jsonResponse({ error: 'Pitch map payload too large' }, 413, request, env);
  }

  // Only replace existing map if none exists or the new capture is more complete
  const existing = await env.DB.prepare('SELECT note_count FROM pitch_maps WHERE song_id = ?').bind(songId).first();
  if (existing && existing.note_count > cleanNotes.length) {
    return jsonResponse({ saved: false, reason: 'existing_more_complete', noteCount: existing.note_count }, 200, request, env);
  }

  await env.DB.prepare(`
    INSERT INTO pitch_maps (song_id, notes_json, detected_key, note_count, updated_at)
    VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    ON CONFLICT(song_id) DO UPDATE SET
      notes_json = excluded.notes_json,
      detected_key = excluded.detected_key,
      note_count = excluded.note_count,
      updated_at = excluded.updated_at
  `).bind(songId, notesJson, detectedKey, cleanNotes.length).run();

  return jsonResponse({ saved: true, songId, noteCount: cleanNotes.length, detectedKey }, 201, request, env);
}

async function handleGetLyrics(request, env, url) {
  const rawQ = sanitizeText(url.searchParams.get('q') || '', 120);
  if (!rawQ) return jsonResponse({ found: false, syncedLyrics: '' }, 200, request, env);

  // Strip common YouTube boilerplate tags so LRCLIB matches the actual song title
  const cleaned = rawQ
    .replace(/[【\[（(][^】\]）)]*(?:カラオケ|karaoke|off\s*vocal|official|mv|music\s*video|lyric|歌詞|ガイド|歌っちゃ王|inst|ver\.?|cover|live|hd|4k)[^】\]）)]*[】\]）)]/gi, ' ')
    .replace(/\b(?:official\s*(?:music\s*)?video|official\s*mv|official\s*audio|music\s*video|mv|karaoke|off\s*vocal|lyrics?)\b/gi, ' ')
    .replace(/[|｜/／「」『』'"`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);

  if (cleaned.length < 2) {
    return jsonResponse({ found: false, syncedLyrics: '' }, 200, request, env);
  }

  const cache = caches.default;
  const cacheKey = new Request(`https://cache.neon-js-api.internal/lyrics?q=${encodeURIComponent(cleaned.toLowerCase())}`, { method: 'GET' });
  const cached = await cache.match(cacheKey);
  if (cached) {
    return jsonResponse(await cached.json(), 200, request, env, { 'Cache-Control': 'public, max-age=3600' });
  }

  const rl = await checkRateLimit(env, `lrc:${getClientIp(request)}`, 25, 600);
  if (!rl.allowed) {
    return jsonResponse({ found: false, syncedLyrics: '' }, 429, request, env);
  }

  const resp = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(cleaned)}`, {
    headers: { 'User-Agent': 'NEON-SCORE/1.0 (https://github30.github.io/neon-js/)' },
  });
  if (!resp.ok) {
    return jsonResponse({ found: false, syncedLyrics: '' }, 200, request, env);
  }
  const list = await resp.json();
  const match = Array.isArray(list) ? list.find((item) => typeof item?.syncedLyrics === 'string' && item.syncedLyrics.includes('[')) : null;

  const payload = match
    ? {
        found: true,
        trackName: sanitizeText(match.trackName || '', 120),
        artistName: sanitizeText(match.artistName || '', 100),
        duration: Number(match.duration) || 0,
        syncedLyrics: match.syncedLyrics.slice(0, 40000),
      }
    : { found: false, syncedLyrics: '' };

  await cache.put(cacheKey, new Response(JSON.stringify(payload), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=86400' },
  }));

  return jsonResponse(payload, 200, request, env, { 'Cache-Control': 'public, max-age=3600' });
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: buildCorsHeaders(request, env) });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (request.method === 'GET' && path === '/api/health') {
        return await handleHealth(request, env);
      }
      if (request.method === 'POST' && path === '/api/auth/google') {
        return await handleGoogleAuth(request, env);
      }
      if (request.method === 'GET' && path === '/api/rankings') {
        return await handleGetRankings(request, env, url);
      }
      if (request.method === 'GET' && path === '/api/songs/popular') {
        return await handleGetPopularSongs(request, env);
      }
      if (request.method === 'GET' && path.startsWith('/api/stats/')) {
        return await handleGetSongStats(request, env, path.slice('/api/stats/'.length));
      }
      if (request.method === 'GET' && path.startsWith('/api/pitch-map/')) {
        return await handleGetPitchMap(request, env, path.slice('/api/pitch-map/'.length));
      }
      if (request.method === 'POST' && path === '/api/pitch-map') {
        return await handlePostPitchMap(request, env);
      }
      if (request.method === 'GET' && path === '/api/lyrics') {
        return await handleGetLyrics(request, env, url);
      }
      if (request.method === 'POST' && path === '/api/scores') {
        return await handlePostScore(request, env);
      }
      if (request.method === 'GET' && path === '/api/youtube/search') {
        return await handleYoutubeSearch(request, env, url);
      }
      if (request.method === 'GET' && path === '/api/youtube/video') {
        return await handleYoutubeVideo(request, env, url);
      }
      return jsonResponse({ error: 'Not found' }, 404, request, env);
    } catch {
      return jsonResponse({ error: 'Internal server error' }, 500, request, env);
    }
  },
};
