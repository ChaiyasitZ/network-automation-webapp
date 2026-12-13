import { useState, useEffect, useCallback, useMemo } from 'react';
import { LanguageContext } from '../i18n/languageContextValue';
import { SUPPORTED_LANGUAGES, resolveTranslation } from '../i18n/translations';

const STORAGE_KEY = 'appLanguage';

export function LanguageProvider({ children, initialLanguage = null }) {
  const [language, setLanguageState] = useState(() => {
    if (initialLanguage && SUPPORTED_LANGUAGES.includes(initialLanguage)) {
      return initialLanguage;
    }
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved && SUPPORTED_LANGUAGES.includes(saved)) {
        return saved;
      }
    } catch {
      // Ignore storage restrictions
    }
    return 'en';
  });

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, language);
    } catch {
      // Ignore storage restrictions
    }
    if (typeof document !== 'undefined') {
      document.documentElement.lang = language;
    }
  }, [language]);

  const setLanguage = useCallback((nextLang) => {
    if (SUPPORTED_LANGUAGES.includes(nextLang)) {
      setLanguageState(nextLang);
    }
  }, []);

  const toggleLanguage = useCallback(() => {
    setLanguageState((prev) => (prev === 'en' ? 'th' : 'en'));
  }, []);

  const t = useCallback(
    (key, params) => resolveTranslation(language, key, params),
    [language]
  );

  const value = useMemo(
    () => ({ language, setLanguage, toggleLanguage, t }),
    [language, setLanguage, toggleLanguage, t]
  );

  return (
    <LanguageContext.Provider value={value}>
      {children}
    </LanguageContext.Provider>
  );
}

export default LanguageProvider;
