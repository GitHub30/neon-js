/**
 * Lazy-loaded YouTube IFrame Player wrapper with true 60fps interpolated clock.
 *
 * CRITICAL FIX:
 * YouTube's official IFrame API updates player.getCurrentTime() in coarse ~250ms steps
 * over postMessage. Returning raw stepped values causes 60fps pitch bars to jump +0.25s,
 * breaking continuous bar segmentation and vocal pitch ribbon trails.
 * This class interpolates smoothly between YouTube clock ticks using performance.now().
 */

const YT_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

export function extractYouTubeId(input) {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (YT_ID_RE.test(trimmed)) return trimmed;

  try {
    const url = new URL(trimmed);
    const host = url.hostname.replace(/^www\./, '');
    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0];
      return YT_ID_RE.test(id || '') ? id : null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
      const v = url.searchParams.get('v');
      if (v && YT_ID_RE.test(v)) return v;
      const parts = url.pathname.split('/').filter(Boolean);
      if ((parts[0] === 'embed' || parts[0] === 'shorts' || parts[0] === 'live') && YT_ID_RE.test(parts[1] || '')) {
        return parts[1];
      }
    }
  } catch {
    // not a valid URL
  }
  return null;
}

let ytApiPromise = null;

function loadYouTubeApi() {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise((resolve, reject) => {
    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof prevReady === 'function') prevReady();
      resolve(window.YT);
    };

    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.onerror = () => {
      ytApiPromise = null;
      reject(new Error('Failed to load YouTube IFrame API'));
    };
    document.head.appendChild(script);
  });

  return ytApiPromise;
}

export class YouTubeStagePlayer {
  constructor(containerId, { onStateChange, onError } = {}) {
    this.containerId = containerId;
    this.onStateChange = onStateChange;
    this.onError = onError;
    this.player = null;
    this.ready = false;

    // 60fps smooth clock interpolation state
    this.isPlaying = false;
    this.lastRawYtTime = 0;
    this.anchorYtTime = 0;
    this.anchorPerfMs = 0;
    this.lastSmoothTime = 0;
  }

  resetClock(timeSec = 0) {
    this.lastRawYtTime = timeSec;
    this.anchorYtTime = timeSec;
    this.anchorPerfMs = performance.now();
    this.lastSmoothTime = timeSec;
  }

  async load(videoId) {
    const YT = await loadYouTubeApi();
    this.destroy();

    const container = document.getElementById(this.containerId);
    if (!container) throw new Error('YouTube container missing');
    container.innerHTML = '<div id="yt-player-inner"></div>';

    return new Promise((resolve, reject) => {
      let settled = false;
      this.player = new YT.Player('yt-player-inner', {
        videoId,
        width: '100%',
        height: '100%',
        playerVars: {
          autoplay: 0,
          controls: 1,
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
          origin: window.location.origin,
        },
        events: {
          onReady: () => {
            this.ready = true;
            this.resetClock(0);
            if (!settled) {
              settled = true;
              resolve();
            }
          },
          onStateChange: (ev) => {
            const raw = Number(this.player?.getCurrentTime?.()) || 0;
            this.isPlaying = ev.data === 1;
            this.resetClock(raw);
            if (this.onStateChange) this.onStateChange(ev.data);
          },
          onError: (ev) => {
            this.isPlaying = false;
            if (this.onError) this.onError(ev.data);
            if (!settled) {
              settled = true;
              reject(new Error(`YouTube player error ${ev.data}`));
            }
          },
        },
      });
    });
  }

  play() {
    if (this.ready && this.player?.playVideo) this.player.playVideo();
  }

  pause() {
    this.isPlaying = false;
    if (this.ready && this.player?.pauseVideo) this.player.pauseVideo();
  }

  stop() {
    this.isPlaying = false;
    this.resetClock(0);
    if (this.ready && this.player?.stopVideo) this.player.stopVideo();
  }

  seekTo(sec) {
    this.resetClock(sec);
    if (this.ready && this.player?.seekTo) this.player.seekTo(sec, true);
  }

  /**
   * Returns a smooth, true-60fps interpolated playback position in seconds.
   */
  getCurrentTime() {
    if (!this.ready || !this.player?.getCurrentTime) return 0;
    const raw = Number(this.player.getCurrentTime()) || 0;
    const now = performance.now();

    if (!this.isPlaying) {
      this.resetClock(raw);
      return raw;
    }

    // Detect YouTube coarse clock tick (~250ms) or user manual seek
    if (Math.abs(raw - this.lastRawYtTime) > 0.001) {
      const jump = raw - this.lastSmoothTime;
      this.lastRawYtTime = raw;
      if (jump < -0.35 || jump > 0.75) {
        // Explicit user seek backward or forward
        this.anchorYtTime = raw;
        this.anchorPerfMs = now;
        this.lastSmoothTime = raw;
        return raw;
      }
      // Smoothly re-anchor forward without backward jitter
      this.anchorYtTime = Math.max(raw, this.lastSmoothTime - 0.01);
      this.anchorPerfMs = now;
    }

    const elapsed = Math.min(0.45, Math.max(0, (now - this.anchorPerfMs) / 1000));
    const smooth = this.anchorYtTime + elapsed;
    this.lastSmoothTime = Math.max(this.lastSmoothTime, smooth);
    return this.lastSmoothTime;
  }

  getDuration() {
    if (this.ready && this.player?.getDuration) {
      return Number(this.player.getDuration()) || 0;
    }
    return 0;
  }

  destroy() {
    this.ready = false;
    this.isPlaying = false;
    this.resetClock(0);
    if (this.player?.destroy) {
      try {
        this.player.destroy();
      } catch {
        // ignore
      }
    }
    this.player = null;
  }
}
