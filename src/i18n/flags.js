/**
 * Crisp inline SVG country flags for ja, en, zh, ko, vi.
 * [H-9] Zero hardcoded SVG IDs (prevents duplicate-id bugs when multiple US flags render).
 * [L-2] Neutral globe icon for countries outside the 5 flagship SVGs.
 */

export const LANGUAGES = [
  { code: 'ja', country: 'JP', label: '日本語', nativeName: '日本語', locale: 'ja_JP' },
  { code: 'en', country: 'US', label: 'English', nativeName: 'English', locale: 'en_US' },
  { code: 'zh', country: 'CN', label: '中文', nativeName: '简体中文', locale: 'zh_CN' },
  { code: 'ko', country: 'KR', label: '한국어', nativeName: '한국어', locale: 'ko_KR' },
  { code: 'vi', country: 'VN', label: 'Tiếng Việt', nativeName: 'Tiếng Việt', locale: 'vi_VN' },
];

export const FLAG_SVGS = {
  ja: `<svg class="flag-icon" viewBox="0 0 28 20" width="22" height="16" aria-hidden="true"><rect width="28" height="20" fill="#FFFFFF"/><circle cx="14" cy="10" r="5.5" fill="#BC002D"/><rect width="28" height="20" fill="none" stroke="rgba(0,0,0,0.14)" stroke-width="0.8"/></svg>`,
  en: `<svg class="flag-icon" viewBox="0 0 28 20" width="22" height="16" aria-hidden="true"><rect width="28" height="20" fill="#B22234"/><path d="M0 2.5h28M0 5.6h28M0 8.7h28M0 11.8h28M0 14.9h28M0 18h28" stroke="#FFFFFF" stroke-width="1.55"/><rect width="12.5" height="10.8" fill="#3C3B6E"/><g fill="#FFFFFF"><circle cx="2.3" cy="2.1" r="0.65"/><circle cx="5.0" cy="2.1" r="0.65"/><circle cx="7.7" cy="2.1" r="0.65"/><circle cx="10.4" cy="2.1" r="0.65"/><circle cx="3.6" cy="4.0" r="0.65"/><circle cx="6.3" cy="4.0" r="0.65"/><circle cx="9.0" cy="4.0" r="0.65"/><circle cx="2.3" cy="5.9" r="0.65"/><circle cx="5.0" cy="5.9" r="0.65"/><circle cx="7.7" cy="5.9" r="0.65"/><circle cx="10.4" cy="5.9" r="0.65"/><circle cx="3.6" cy="7.8" r="0.65"/><circle cx="6.3" cy="7.8" r="0.65"/><circle cx="9.0" cy="7.8" r="0.65"/><circle cx="2.3" cy="9.5" r="0.65"/><circle cx="5.0" cy="9.5" r="0.65"/><circle cx="7.7" cy="9.5" r="0.65"/><circle cx="10.4" cy="9.5" r="0.65"/></g></svg>`,
  zh: `<svg class="flag-icon" viewBox="0 0 28 20" width="22" height="16" aria-hidden="true"><rect width="28" height="20" fill="#DE2910"/><polygon fill="#FFDE00" points="5.5,3.2 6.3,5.5 8.7,5.5 6.8,6.9 7.5,9.2 5.5,7.8 3.5,9.2 4.2,6.9 2.3,5.5 4.7,5.5"/><circle cx="10.3" cy="2.8" r="0.85" fill="#FFDE00"/><circle cx="11.8" cy="4.8" r="0.85" fill="#FFDE00"/><circle cx="11.7" cy="7.4" r="0.85" fill="#FFDE00"/><circle cx="10.1" cy="9.2" r="0.85" fill="#FFDE00"/></svg>`,
  ko: `<svg class="flag-icon" viewBox="0 0 28 20" width="22" height="16" aria-hidden="true"><rect width="28" height="20" fill="#FFFFFF"/><g stroke="#111827" stroke-width="1.05" stroke-linecap="round"><path d="M4.2 6.5L7.1 3.6M5.4 7.7L8.3 4.8M6.6 8.9L9.5 6.0"/><path d="M20.9 3.6L23.8 6.5M19.7 4.8L22.6 7.7M18.5 6.0L21.4 8.9"/><path d="M4.2 13.5L7.1 16.4M5.4 12.3L8.3 15.2M6.6 11.1L9.5 14.0"/><path d="M20.9 16.4L23.8 13.5M19.7 15.2L22.6 12.3M18.5 14.0L21.4 11.1"/></g><circle cx="14" cy="10" r="4.3" fill="#CD2E3A"/><path d="M9.7 10a4.3 4.3 0 0 0 8.6 0 2.15 2.15 0 0 1-4.3 0 2.15 2.15 0 0 0-4.3 0z" fill="#0047A0"/><rect width="28" height="20" fill="none" stroke="rgba(0,0,0,0.14)" stroke-width="0.8"/></svg>`,
  vi: `<svg class="flag-icon" viewBox="0 0 28 20" width="22" height="16" aria-hidden="true"><rect width="28" height="20" fill="#DA251D"/><polygon fill="#FFFF00" points="14,4.2 15.6,8.8 20.4,8.8 16.5,11.6 18.0,16.2 14,13.4 10.0,16.2 11.5,11.6 7.6,8.8 12.4,8.8"/></svg>`,
  global: `<svg class="flag-icon" viewBox="0 0 28 20" width="22" height="16" aria-hidden="true"><rect width="28" height="20" fill="#1E293B"/><circle cx="14" cy="10" r="6.5" fill="none" stroke="#38BDF8" stroke-width="1.3"/><ellipse cx="14" cy="10" rx="3.2" ry="6.5" fill="none" stroke="#38BDF8" stroke-width="1.1"/><path d="M7.5 10h13M8.8 6.8h10.4M8.8 13.2h10.4" stroke="#38BDF8" stroke-width="1"/></svg>`,
};

export function getCountryFlagSvg(countryCode) {
  const map = { JP: 'ja', US: 'en', GB: 'en', CA: 'en', AU: 'en', CN: 'zh', TW: 'zh', HK: 'zh', KR: 'ko', VN: 'vi' };
  const lang = map[(countryCode || '').toUpperCase()] || 'global';
  return FLAG_SVGS[lang];
}
