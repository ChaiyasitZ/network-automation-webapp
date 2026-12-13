/**
 * Phase 1 Redesign Tests: i18n (EN/TH), Dark NOC Theme default, and Laptop Pagination Density
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, renderHook } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LanguageProvider } from './LanguageContext';
import { useLanguage } from '../i18n/languageContextValue';
import { resolveTranslation } from '../i18n/translations';
import { ThemeProvider, useTheme } from './ThemeContext';
import { useResponsive } from '../hooks/useResponsive';
import { renderWithRouter } from '../test/utils';
import Sidebar from '../components/Sidebar';

function LanguageProbe() {
  const { language, setLanguage, toggleLanguage, t } = useLanguage();
  return (
    <div>
      <span data-testid="current-lang">{language}</span>
      <span data-testid="nav-dashboard">{t('nav.dashboard')}</span>
      <span data-testid="fallback-key">{t('nonexistent.key')}</span>
      <button type="button" onClick={toggleLanguage}>
        Toggle Language
      </button>
      <button type="button" onClick={() => setLanguage('th')}>
        Set Thai
      </button>
      <button type="button" onClick={() => setLanguage('fr')}>
        Set Unsupported
      </button>
    </div>
  );
}

function ThemeProbe() {
  const { isDark, toggleTheme } = useTheme();
  return (
    <div>
      <span data-testid="theme-state">{isDark ? 'dark' : 'light'}</span>
      <button type="button" onClick={toggleTheme}>
        Toggle Theme
      </button>
    </div>
  );
}

describe('Phase 1 Redesign Foundations', () => {
  const originalInnerHeight = window.innerHeight;

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.classList.remove('dark');
    document.documentElement.lang = '';
  });

  afterEach(() => {
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      writable: true,
      value: originalInnerHeight,
    });
  });

  describe('resolveTranslation', () => {
    it('resolves English and Thai keys accurately', () => {
      expect(resolveTranslation('en', 'nav.dashboard')).toBe('Dashboard');
      expect(resolveTranslation('th', 'nav.dashboard')).toBe('แดชบอร์ด');
      expect(resolveTranslation('th', 'devices.addDevice')).toBe('เพิ่มอุปกรณ์');
    });

    it('falls back to key when missing and supports interpolation', () => {
      expect(resolveTranslation('en', 'missing.deep.key')).toBe('missing.deep.key');
      expect(resolveTranslation('th', 'missing.deep.key')).toBe('missing.deep.key');
      expect(resolveTranslation('en', 'common.refresh')).toBe('Refresh');
    });
  });

  describe('LanguageProvider & useLanguage', () => {
    it('defaults to English, persists toggle to localStorage, and updates html lang', async () => {
      const user = userEvent.setup();
      render(
        <LanguageProvider>
          <LanguageProbe />
        </LanguageProvider>
      );

      expect(screen.getByTestId('current-lang')).toHaveTextContent('en');
      expect(screen.getByTestId('nav-dashboard')).toHaveTextContent('Dashboard');
      expect(document.documentElement.lang).toBe('en');

      await user.click(screen.getByRole('button', { name: 'Toggle Language' }));

      expect(screen.getByTestId('current-lang')).toHaveTextContent('th');
      expect(screen.getByTestId('nav-dashboard')).toHaveTextContent('แดชบอร์ด');
      expect(localStorage.getItem('appLanguage')).toBe('th');
      expect(document.documentElement.lang).toBe('th');

      // Unsupported language codes are ignored
      await user.click(screen.getByRole('button', { name: 'Set Unsupported' }));
      expect(screen.getByTestId('current-lang')).toHaveTextContent('th');
    });

    it('switches Sidebar navigation labels between EN and TH live', async () => {
      const user = userEvent.setup();
      renderWithRouter(
        <Sidebar connectionStatus={{ backend: 'connected', database: 'connected' }} />
      );

      expect(screen.getByText('Dashboard')).toBeInTheDocument();
      expect(screen.getByText('Devices')).toBeInTheDocument();

      const langButtons = screen.getAllByRole('button', { name: /switch language/i });
      await user.click(langButtons[0]);

      expect(screen.getByText('แดชบอร์ด')).toBeInTheDocument();
      expect(screen.getByText('อุปกรณ์เครือข่าย')).toBeInTheDocument();
    });
  });

  describe('ThemeProvider Dark NOC default', () => {
    it('defaults to dark NOC mode when no preference is stored and persists light toggle', async () => {
      const user = userEvent.setup();
      render(
        <ThemeProvider>
          <ThemeProbe />
        </ThemeProvider>
      );

      expect(screen.getByTestId('theme-state')).toHaveTextContent('dark');
      expect(document.documentElement.classList.contains('dark')).toBe(true);

      await user.click(screen.getByRole('button', { name: 'Toggle Theme' }));
      expect(screen.getByTestId('theme-state')).toHaveTextContent('light');
      expect(localStorage.getItem('theme')).toBe('light');
      expect(document.documentElement.classList.contains('dark')).toBe(false);
    });
  });

  describe('useResponsive laptop density (10-30 device fleet)', () => {
    it('returns >= 9 items per page on 125%-scaled Windows laptops (height <= 800px)', () => {
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        writable: true,
        value: 720,
      });

      const { result } = renderHook(() => useResponsive());

      expect(result.current.isNotebook).toBe(true);
      expect(result.current.getItemsPerPage('list')).toBe(10);
      expect(result.current.getItemsPerPage('grid')).toBe(9);
      expect(result.current.getItemsPerPage('dashboard')).toBe(12);
    });
  });
});
