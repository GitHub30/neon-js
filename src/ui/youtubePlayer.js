/**
 * Lazy-loaded YouTube IFrame Player wrapper.
 * Loads https://www.youtube.com/iframe_api ONLY when a user selects a YouTube video,
 * guaranteeing zero third-party script impact on initial Lighthouse scores.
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
  }

  async load(videoId) {
    const YT = await loadYouTubeApi();
    this.destroy();

    const container = document.getElementById(this.containerId);
    if (!container) throw new Error('YouTube container missing');
    container.innerHTML = '<div id="yt-player-inner"></div>';

    return new Promise((resolve, reject) => {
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
            resolve();
          },
          onStateChange: (ev) => {
            // 1 = PLAYING, 2 = PAUSED, 0 = ENDED
            if (this.onStateChange) this.onStateChange(ev.data);
          },
          onError: (ev) => {
            if (this.onError) this.onError(ev.data);
            reject(new Error(`YouTube player error ${ev.data}`));
          },
        },
      });
    });
  }

  play() {
    if (this.ready && this.player?.playVideo) this.player.playVideo();
  }

  pause() {
    if (this.ready && this.player?.pauseVideo) this.player.pauseVideo();
  }

  stop() {
    if (this.ready && this.player?.stopVideo) this.player.stopVideo();
  }

  seekTo(sec) {
    if (this.ready && this.player?.seekTo) this.player.seekTo(sec, true);
  }

  getCurrentTime() {
    if (this.ready && this.player?.getCurrentTime) {
      return Number(this.player.getCurrentTime()) || 0;
    }
    return 0;
  }

  getDuration() {
    if (this.ready && this.player?.getDuration) {
      return Number(this.player.getDuration()) || 0;
    }
    return 0;
  }

  destroy() {
    this.ready = false;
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
