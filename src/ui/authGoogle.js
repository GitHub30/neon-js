/**
 * Google One Tap (Google Identity Services + FedCM) Manager
 *
 * Fixes applied from Adversarial Review:
 *  - [H-10] Explicit Sign-In opens official Google renderButton modal directly (immune to FedCM cooldown)
 *  - [H-10] Offline fallback NEVER claims isVerifiedGoogle: true, validates picture URL, uses real JWT exp
 *  - [M-7] Accessible dialog focus management + Escape key close + focus restore
 */

import { APP_CONFIG } from '../config.js';
import { verifyGoogleCredential } from '../api/client.js';

const SESSION_KEY = 'neon_score_google_session';

function sanitizeAvatarUrl(url) {
  if (typeof url !== 'string' || !url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' && parsed.hostname === 'lh3.googleusercontent.com') {
      return parsed.toString();
    }
  } catch {
    // ignore
  }
  return null;
}

export class GoogleOneTapManager {
  constructor(onAuthChange) {
    this.onAuthChange = onAuthChange;
    this.user = null;
    this.idToken = null;
    this.gsiLoaded = false;
    this.gsiInitialized = false;
    this.loadingPromise = null;
    this.oneTapArmed = false;
    this.lastFocusedEl = null;

    this.restoreSession();
    this.armLazyOneTap();
    this.bindModalKeyboard();
  }

  bindModalKeyboard() {
    document.addEventListener('keydown', (e) => {
      const modal = document.getElementById('google-login-modal');
      if (e.key === 'Escape' && modal && !modal.hidden) {
        this.closeFallbackModal();
      }
    });
  }

  restoreSession() {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.user && parsed.idToken && parsed.exp > Date.now() + 15_000) {
        this.user = parsed.user;
        this.idToken = parsed.idToken;
      } else {
        sessionStorage.removeItem(SESSION_KEY);
      }
    } catch {
      sessionStorage.removeItem(SESSION_KEY);
    }
  }

  saveSession(user, idToken, expMs) {
    this.user = user;
    this.idToken = idToken;
    const safeExp = Number.isFinite(expMs) && expMs > Date.now()
      ? expMs
      : Date.now() + 50 * 60 * 1000;
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({
        user,
        idToken,
        exp: safeExp,
      }));
    } catch {
      // ignore storage quota errors
    }
    if (this.onAuthChange) this.onAuthChange(this.user);
  }

  signOut() {
    this.user = null;
    this.idToken = null;
    try {
      sessionStorage.removeItem(SESSION_KEY);
    } catch {
      // ignore
    }
    try {
      if (window.google?.accounts?.id) {
        window.google.accounts.id.disableAutoSelect();
      }
    } catch {
      // ignore
    }
    if (this.onAuthChange) this.onAuthChange(null);
  }

  isOriginAllowedForAutoOneTap() {
    return window.location.hostname === 'github30.github.io';
  }

  armLazyOneTap() {
    if (this.user || this.oneTapArmed || !this.isOriginAllowedForAutoOneTap()) return;
    this.oneTapArmed = true;

    const trigger = () => {
      cleanup();
      if (!this.user) {
        this.promptOneTap().catch(() => {});
      }
    };

    const cleanup = () => {
      window.removeEventListener('pointerdown', trigger);
      window.removeEventListener('keydown', trigger);
      window.removeEventListener('scroll', trigger);
    };

    window.addEventListener('pointerdown', trigger, { once: true, passive: true });
    window.addEventListener('keydown', trigger, { once: true, passive: true });
    window.addEventListener('scroll', trigger, { once: true, passive: true });
  }

  loadGsiScript() {
    if (this.gsiLoaded && window.google?.accounts?.id) {
      return Promise.resolve();
    }
    if (this.loadingPromise) return this.loadingPromise;

    this.loadingPromise = new Promise((resolve, reject) => {
      if (window.google?.accounts?.id) {
        this.gsiLoaded = true;
        resolve();
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.onload = () => {
        this.gsiLoaded = true;
        resolve();
      };
      script.onerror = () => {
        this.loadingPromise = null;
        reject(new Error('Failed to load Google Identity Services'));
      };
      document.head.appendChild(script);
    });

    return this.loadingPromise;
  }

  async ensureInitialized() {
    await this.loadGsiScript();
    if (this.gsiInitialized) return;
    if (!window.google?.accounts?.id) {
      throw new Error('Google Identity Services unavailable');
    }

    window.google.accounts.id.initialize({
      client_id: APP_CONFIG.GOOGLE_OAUTH_CLIENT_ID,
      callback: (response) => this.handleCredentialResponse(response),
      auto_select: false,
      cancel_on_tap_outside: true,
      context: 'signin',
      itp_support: true,
      use_fedcm_for_prompt: true,
    });
    this.gsiInitialized = true;
  }

  async handleCredentialResponse(response) {
    const credential = response?.credential;
    if (!credential) return;

    try {
      const verified = await verifyGoogleCredential(credential);
      if (verified?.verified && verified.user) {
        const expMs = verified.user.exp ? verified.user.exp * 1000 : Date.now() + 50 * 60 * 1000;
        this.saveSession(verified.user, credential, expMs);
        this.closeFallbackModal();
        return;
      }
    } catch {
      // Offline fallback: do NOT mark isVerifiedGoogle: true until server verifies!
    }

    try {
      const payloadPart = credential.split('.')[1];
      const padded = payloadPart.replace(/-/g, '+').replace(/_/g, '/')
        + '='.repeat((4 - (payloadPart.length % 4)) % 4);
      const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(padded), (c) => c.charCodeAt(0))));
      const expMs = typeof json.exp === 'number' ? json.exp * 1000 : Date.now() + 50 * 60 * 1000;
      if (expMs <= Date.now()) return;
      this.saveSession({
        id: `google:${json.sub}`,
        name: String(json.name || json.given_name || 'Google User').slice(0, 40),
        picture: sanitizeAvatarUrl(json.picture),
        isVerifiedGoogle: false,
      }, credential, expMs);
      this.closeFallbackModal();
    } catch {
      // ignore malformed token
    }
  }

  async promptOneTap() {
    await this.ensureInitialized();
    window.google.accounts.id.prompt();
  }

  /**
   * [H-10] Explicit user click on Login button always renders the reliable Google button
   * inside the accessible dialog (immune to FedCM/One Tap suppression cooldown).
   */
  async openSignInDialog() {
    this.lastFocusedEl = document.activeElement;
    const modal = document.getElementById('google-login-modal');
    const slot = document.getElementById('google-signin-button-slot');
    if (!modal || !slot) return;
    slot.innerHTML = '';
    modal.hidden = false;
    document.getElementById('btn-close-google-modal')?.focus();

    try {
      await this.ensureInitialized();
      const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
      window.google.accounts.id.renderButton(slot, {
        theme: isDark ? 'filled_black' : 'outline',
        size: 'large',
        shape: 'pill',
        width: 280,
        text: 'signin_with',
      });
      // Also trigger One Tap prompt concurrently when supported
      window.google.accounts.id.prompt();
    } catch {
      slot.textContent = 'Google Sign-In unavailable offline.';
    }
  }

  closeFallbackModal() {
    const modal = document.getElementById('google-login-modal');
    if (modal) modal.hidden = true;
    if (this.lastFocusedEl && typeof this.lastFocusedEl.focus === 'function') {
      this.lastFocusedEl.focus();
      this.lastFocusedEl = null;
    }
  }
}
