import en from './en.js';
import pt from './pt.js';
import ptBR from './pt-BR.js';
import ar from './ar.js';

export const languages = {
  en: 'English', pt: 'Português', 'pt-BR': 'Português (Brasil)', ar: 'العربية',
};
export type Locale = keyof typeof languages;
export const locales = Object.keys(languages) as Locale[];
export const messages = {
  en, pt: { ...en, ...pt }, 'pt-BR': { ...en, ...pt, ...ptBR }, ar: { ...en, ...ar },
};

// Synthetic until the legacy UI Catalog import.
export const legacyUI: Record<number, Locale> = { 7: 'pt-BR' };

export function uiContext(locale: Locale) {
  return { locale, t: messages[locale], dir: locale === 'ar' ? 'rtl' : 'ltr' };
}
