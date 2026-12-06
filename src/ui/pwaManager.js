/**
 * Fullscreen PWA & Service Worker Manager
 * [L-4] Handles already-complete document.readyState so SW always registers.
 */

import { APP_CONFIG } from '../config.js';

export class PwaManager {
  constructor({ onInstallReady, onFullscreenChange }) {
    this.deferredPrompt = null;
    this.onInstallReady = onInstallReady;
    this.onFullscreenChange = onFullscreenChange;
    this.init();
  }

  init() {
    if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
      const registerSw = () => {
        navigator.serviceWorker.register(`${APP_CONFIG.BASE_PATH}sw.js`, { scope: APP_CONFIG.BASE_PATH })
          .catch(() => {});
      };
      if (document.readyState === 'complete') {
        registerSw();
      } else {
        window.addEventListener('load', registerSw, { once: true });
      }
    }

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.deferredPrompt = e;
      if (this.onInstallReady) this.onInstallReady(true);
    });

    window.addEventListener('appinstalled', () => {
      this.deferredPrompt = null;
      if (this.onInstallReady) this.onInstallReady(false);
    });

    const fsHandler = () => {
      if (this.onFullscreenChange) this.onFullscreenChange(this.isFullscreen());
    };
    document.addEventListener('fullscreenchange', fsHandler);
    document.addEventListener('webkitfullscreenchange', fsHandler);
  }

  isFullscreen() {
    return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  }

  async toggleFullscreen() {
    try {
      if (this.isFullscreen()) {
        if (document.exitFullscreen) await document.exitFullscreen();
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      } else {
        const el = document.documentElement;
        if (el.requestFullscreen) await el.requestFullscreen({ navigationUI: 'hide' });
        else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
      }
    } catch {
      // ignore restricted fullscreen calls
    }
  }

  async promptInstall() {
    if (!this.deferredPrompt) return false;
    this.deferredPrompt.prompt();
    const choice = await this.deferredPrompt.userChoice;
    this.deferredPrompt = null;
    if (this.onInstallReady) this.onInstallReady(false);
    return choice?.outcome === 'accepted';
  }
}
