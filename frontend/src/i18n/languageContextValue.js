import { createContext, useContext } from 'react';
import { resolveTranslation } from './translations';

export const LanguageContext = createContext({
  language: 'en',
  setLanguage: () => {},
  toggleLanguage: () => {},
  t: (key, params) => resolveTranslation('en', key, params),
});

export function useLanguage() {
  return useContext(LanguageContext);
}
