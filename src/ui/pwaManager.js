/**
 * Fullscreen Landscape PWA & Service Worker Manager
 * - Auto-enters fullscreen + locks Screen Orientation API to 'landscape' on karaoke stage user gestures
 * - Guards all pending requestFullscreen / orientation.lock / exitFullscreen promises with a monotonic sequence
 * - Automatically unlocks orientation when exiting fullscreen or leaving the stage
 * - Respects manual user exit (ESC / back swipe / toggle button) during the same song session
 * - Ignores nested cross-origin iframe native fullscreen so YouTube's button never corrupts app state
 * - [L-4] Handles already-complete document.readyState so SW always registers
 */

import { APP_CONFIG } from '../config.js';

export class PwaManager {
  constructor({ onInstallReady, onFullscreenChange } = {}) {
    this.deferredPrompt = null;
    this.onInstallReady = onInstallReady;
    this.onFullscreenChange = onFullscreenChange;
    this.orientationLocked = false;
    this.lockPending = false;
    this.programmaticExit = false;
    this.exitingFullscreen = false;
    this.userExitedFullscreen = false;
    this.desiredFullscreen = false;
    this.fsSeq = 0;
    this.wasFullscreen = this.isFullscreen();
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
      const isFs = this.isFullscreen();
      if (isFs === this.wasFullscreen) return;
      document.body.classList.toggle('is-fullscreen', isFs);
      if (this.wasFullscreen && !isFs) {
        this.unlockOrientation();
        if (!this.programmaticExit) {
          this.userExitedFullscreen = true;
          this.desiredFullscreen = false;
        }
        this.programmaticExit = false;
      } else if (isFs) {
        this.userExitedFullscreen = false;
        this.programmaticExit = false;
      }
      this.wasFullscreen = isFs;
      if (this.onFullscreenChange) this.onFullscreenChange(isFs);
    };
    document.addEventListener('fullscreenchange', fsHandler);
    document.addEventListener('webkitfullscreenchange', fsHandler);
  }

  /**
   * True only when the app root (documentElement) owns fullscreen (ignores YouTube iframe native fullscreen).
   */
  isFullscreen() {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement || null;
    return fsEl === document.documentElement;
  }

  isStandaloneDisplay() {
    return Boolean(
      window.matchMedia?.('(display-mode: fullscreen)')?.matches
      || window.matchMedia?.('(display-mode: standalone)')?.matches
      || window.navigator?.standalone,
    );
  }

  resetUserExitFlag() {
    this.userExitedFullscreen = false;
  }

  lockLandscape(seq = this.fsSeq) {
    try {
      const orientation = window.screen?.orientation;
      if (orientation && typeof orientation.lock === 'function') {
        this.lockPending = true;
        const p = orientation.lock('landscape');
        if (p && typeof p.then === 'function') {
          p.then(() => {
            this.lockPending = false;
            // If user exited fullscreen or left the stage while lock() was in flight, immediately unlock
            if (seq !== this.fsSeq || !this.desiredFullscreen || (!this.isFullscreen() && !this.isStandaloneDisplay())) {
              try {
                if (typeof orientation.unlock === 'function') orientation.unlock();
              } catch { /* no-op */ }
              this.orientationLocked = false;
              return;
            }
            this.orientationLocked = true;
          }).catch(() => {
            this.lockPending = false;
          });
        } else {
          this.lockPending = false;
          this.orientationLocked = true;
        }
      }
    } catch {
      this.lockPending = false;
      // Unsupported on desktop browsers / iOS Safari — safe no-op
    }
  }

  unlockOrientation() {
    try {
      const orientation = window.screen?.orientation;
      if ((this.orientationLocked || this.lockPending) && orientation && typeof orientation.unlock === 'function') {
        orientation.unlock();
      }
    } catch {
      // safe no-op
    }
    this.orientationLocked = false;
    this.lockPending = false;
  }

  /**
   * Synchronously invokes requestFullscreen inside a user gesture (must be called BEFORE any await!)
   * and locks the screen orientation to landscape once active.
   */
  enterFullscreenLandscape({ force = false } = {}) {
    if (!force && this.userExitedFullscreen) return;
    const seq = ++this.fsSeq;
    this.desiredFullscreen = true;

    if (this.isFullscreen() && !this.exitingFullscreen) {
      this.lockLandscape(seq);
      return;
    }

    const requestNow = () => {
      try {
        const el = document.documentElement;
        if (typeof el.requestFullscreen === 'function') {
          const p = el.requestFullscreen({ navigationUI: 'hide' });
          if (p && typeof p.then === 'function') {
            p.then(() => {
              if (seq !== this.fsSeq || !this.desiredFullscreen) {
                this._silentExitRootFullscreen();
                return;
              }
              this.lockLandscape(seq);
            }).catch(() => {
              if (seq === this.fsSeq && this.desiredFullscreen && this.isStandaloneDisplay()) {
                this.lockLandscape(seq);
              }
            });
          } else {
            this.lockLandscape(seq);
          }
        } else if (typeof el.webkitRequestFullscreen === 'function') {
          el.webkitRequestFullscreen();
          this.lockLandscape(seq);
        } else if (this.isStandaloneDisplay()) {
          this.lockLandscape(seq);
        }
      } catch {
        // Ignore browsers blocking fullscreen without gesture
      }
    };

    requestNow();
  }

  _silentExitRootFullscreen() {
    this.unlockOrientation();
    if (!this.isFullscreen()) return;
    this.programmaticExit = true;
    try {
      if (document.exitFullscreen) {
        Promise.resolve(document.exitFullscreen()).catch(() => {}).finally(() => {
          queueMicrotask(() => { this.programmaticExit = false; });
        });
      } else if (document.webkitExitFullscreen) {
        document.webkitExitFullscreen();
        queueMicrotask(() => { this.programmaticExit = false; });
      }
    } catch {
      this.programmaticExit = false;
    }
  }

  async exitFullscreenAndUnlock() {
    this.fsSeq += 1;
    this.desiredFullscreen = false;
    this.unlockOrientation();
    if (!this.isFullscreen()) {
      this.programmaticExit = false;
      return;
    }
    this.programmaticExit = true;
    this.exitingFullscreen = true;
    try {
      if (document.exitFullscreen) {
        await document.exitFullscreen();
      } else if (document.webkitExitFullscreen) {
        document.webkitExitFullscreen();
      }
    } catch {
      this.programmaticExit = false;
    } finally {
      this.exitingFullscreen = false;
      // Guard against silent webkitExitFullscreen failure where fullscreenchange never fires
      queueMicrotask(() => { this.programmaticExit = false; });
    }
  }

  async toggleFullscreen({ landscape = false } = {}) {
    const seq = ++this.fsSeq;
    try {
      if (this.isFullscreen()) {
        this.desiredFullscreen = false;
        this.exitingFullscreen = true;
        try {
          if (document.exitFullscreen) await document.exitFullscreen();
          else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
          this.userExitedFullscreen = true;
          this.unlockOrientation();
        } finally {
          this.exitingFullscreen = false;
        }
      } else {
        this.userExitedFullscreen = false;
        this.desiredFullscreen = true;
        const el = document.documentElement;
        if (typeof el.requestFullscreen === 'function') {
          await el.requestFullscreen({ navigationUI: 'hide' });
          if (seq !== this.fsSeq || !this.desiredFullscreen) {
            this._silentExitRootFullscreen();
            return;
          }
          if (landscape) this.lockLandscape(seq);
        } else if (typeof el.webkitRequestFullscreen === 'function') {
          el.webkitRequestFullscreen();
          if (landscape) this.lockLandscape(seq);
        } else if (landscape && this.isStandaloneDisplay()) {
          this.lockLandscape(seq);
        }
      }
    } catch {
      if (landscape && seq === this.fsSeq && this.desiredFullscreen && this.isStandaloneDisplay()) {
        this.lockLandscape(seq);
      }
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
