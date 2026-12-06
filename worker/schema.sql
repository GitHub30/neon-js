-- NEON SCORE (JOYSOUND-style Karaoke Scoring App) Cloudflare D1 Schema

CREATE TABLE IF NOT EXISTS songs (
  song_id TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('preset', 'youtube', 'upload')),
  title TEXT NOT NULL,
  artist TEXT NOT NULL DEFAULT '',
  youtube_id TEXT,
  thumbnail_url TEXT,
  duration_sec INTEGER NOT NULL DEFAULT 0,
  play_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS scores (
  id TEXT PRIMARY KEY,
  song_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  user_picture TEXT,
  is_verified_google INTEGER NOT NULL DEFAULT 0,
  country_code TEXT NOT NULL DEFAULT 'JP',
  total_score REAL NOT NULL,
  pitch_score REAL NOT NULL,
  stability_score REAL NOT NULL,
  expression_score REAL NOT NULL,
  longtone_score REAL NOT NULL,
  technique_score REAL NOT NULL,
  ai_bonus REAL NOT NULL DEFAULT 0,
  kobushi_count INTEGER NOT NULL DEFAULT 0,
  shakuri_count INTEGER NOT NULL DEFAULT 0,
  vibrato_count INTEGER NOT NULL DEFAULT 0,
  vibrato_type TEXT NOT NULL DEFAULT 'standard_standard',
  rhythm_offset REAL NOT NULL DEFAULT 0,
  singing_duration_sec REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  FOREIGN KEY (song_id) REFERENCES songs(song_id)
);

CREATE INDEX IF NOT EXISTS idx_scores_song_total ON scores(song_id, total_score DESC, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_scores_total ON scores(total_score DESC, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_scores_created ON scores(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scores_user ON scores(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS pitch_maps (
  song_id TEXT PRIMARY KEY,
  notes_json TEXT NOT NULL,
  detected_key TEXT NOT NULL DEFAULT '',
  note_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- Seed built-in public-domain karaoke songs so National Ranking has live baselines immediately
INSERT OR IGNORE INTO songs (song_id, source, title, artist, duration_sec, play_count) VALUES
  ('preset:happy-birthday', 'preset', 'ハッピー・バースデイ・トゥ・ユー', 'Traditional', 28, 12),
  ('preset:nanatsu-no-ko', 'preset', '七つの子', '童謡', 34, 15),
  ('preset:sakura-sakura', 'preset', 'さくらさくら', '日本古謡', 36, 11),
  ('preset:furusato', 'preset', '故郷 (ふるさと)', '文部省唱歌', 38, 14),
  ('preset:twinkle-star', 'preset', 'きらきら星 (Twinkle Star)', 'Traditional', 30, 10),
  ('preset:auld-lang-syne', 'preset', '蛍の光 (Auld Lang Syne)', 'Scottish Folk', 36, 9);

-- Seed initial realistic baseline scores for National Ranking comparison
INSERT OR IGNORE INTO scores (
  id, song_id, user_id, user_name, user_picture, is_verified_google, country_code,
  total_score, pitch_score, stability_score, expression_score, longtone_score, technique_score, ai_bonus,
  kobushi_count, shakuri_count, vibrato_count, vibrato_type, rhythm_offset, singing_duration_sec, created_at
) VALUES
  ('seed-01', 'preset:nanatsu-no-ko', 'seed:vocal-master-01', '蒼井ソラ', NULL, 1, 'JP', 97.343, 34.136, 24.694, 14.531, 9.036, 4.946, 10.000, 4, 16, 22, 'standard_standard', -0.4, 33.5, '2026-12-01T09:15:00Z'),
  ('seed-02', 'preset:nanatsu-no-ko', 'seed:vocal-master-02', '東急ミサキ', NULL, 1, 'JP', 95.812, 36.240, 26.410, 12.880, 8.622, 4.160, 7.500, 1, 8, 18, 'standard_deep', 0.1, 33.0, '2026-12-02T11:30:00Z'),
  ('seed-03', 'preset:nanatsu-no-ko', 'seed:vocal-master-03', 'Kenji_Vocal', NULL, 1, 'JP', 91.425, 33.800, 24.920, 12.105, 8.100, 3.800, 8.700, 2, 5, 11, 'slow_standard', 0.3, 32.8, '2026-12-03T14:20:00Z'),
  ('seed-04', 'preset:happy-birthday', 'seed:vocal-master-04', 'Haruka_Sings', NULL, 1, 'JP', 96.480, 36.850, 26.900, 13.120, 8.510, 4.200, 6.900, 1, 9, 14, 'standard_standard', 0.0, 27.5, '2026-12-02T08:10:00Z'),
  ('seed-05', 'preset:happy-birthday', 'seed:vocal-master-05', 'Alex_Melody', NULL, 1, 'US', 93.150, 35.100, 25.400, 12.650, 8.100, 3.900, 8.000, 0, 6, 9, 'fast_shallow', -0.2, 27.0, '2026-12-03T18:45:00Z'),
  ('seed-06', 'preset:sakura-sakura', 'seed:vocal-master-06', '美桜-Mio', NULL, 1, 'JP', 98.124, 37.920, 27.850, 13.854, 9.100, 4.600, 4.800, 6, 12, 20, 'slow_deep', -0.1, 35.5, '2026-12-04T06:30:00Z'),
  ('seed-07', 'preset:sakura-sakura', 'seed:vocal-master-07', 'Minji_KR', NULL, 1, 'KR', 94.610, 35.910, 26.100, 12.900, 8.400, 4.100, 7.200, 3, 7, 15, 'standard_standard', 0.2, 35.2, '2026-12-04T12:15:00Z'),
  ('seed-08', 'preset:furusato', 'seed:vocal-master-08', 'Ren_Tenor', NULL, 1, 'JP', 96.915, 37.115, 27.200, 13.400, 8.900, 4.300, 6.000, 2, 10, 19, 'standard_deep', 0.0, 37.4, '2026-12-04T15:05:00Z'),
  ('seed-09', 'preset:furusato', 'seed:vocal-master-09', 'Linh_VN', NULL, 1, 'VN', 92.840, 34.940, 25.600, 12.400, 8.200, 3.800, 7.900, 1, 6, 12, 'standard_shallow', -0.3, 37.0, '2026-12-04T20:40:00Z'),
  ('seed-10', 'preset:twinkle-star', 'seed:vocal-master-10', 'Wei_CN', NULL, 1, 'CN', 94.280, 36.180, 26.300, 12.500, 8.300, 3.700, 7.300, 0, 4, 8, 'fast_standard', 0.1, 29.5, '2026-12-05T03:10:00Z'),
  ('seed-11', 'preset:auld-lang-syne', 'seed:vocal-master-11', 'Yuto_Studio', NULL, 1, 'JP', 95.530, 36.430, 26.700, 13.000, 8.700, 4.100, 6.600, 2, 8, 16, 'slow_standard', -0.2, 35.8, '2026-12-05T04:55:00Z');
