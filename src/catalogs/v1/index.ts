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

const directoryLanguages = locales.map(tag => ({ tag, name: languages[tag], href: '/' + tag + '/' }));

export function timestampFor(locale: Locale) {
  const formatter = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'long', timeZone: 'UTC' });
  return (value: string | Date) => formatter.format(new Date(value));
}

export function uiContext(locale: Locale) {
  return { locale, directoryLanguages, t: messages[locale], dir: locale === 'ar' ? 'rtl' : 'ltr' };
}
