import { useState, useRef, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useLanguage } from '../i18n/languageContextValue';
import { ROLE_META, normalizeRole } from '../utils/rbac';
import { 
  LogOutIcon,
  ChevronDownIcon,
  SunIcon,
  MoonIcon,
  Languages
} from 'lucide-react';

function UserMenu({ collapsed = false }) {
  const navigate = useNavigate();
  const { user, role, logout, isAuthenticated } = useAuth();
  const { isDark, toggleTheme } = useTheme();
  const { language, setLanguage, t } = useLanguage();
  const [isOpen, setIsOpen] = useState(false);
  const menuRef = useRef(null);

  const normalizedRole = normalizeRole(role || user?.role);
  const roleMeta = ROLE_META[normalizedRole] || ROLE_META.viewer;

  // Close menu on outside click or Escape key
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (menuRef.current && !menuRef.current.contains(event.target)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  if (!isAuthenticated || !user) {
    return null;
  }

  const handleLogout = async () => {
    setIsOpen(false);
    await logout();
    navigate('/login', { replace: true });
  };

  const getInitials = (name) => {
    return name
      .split(' ')
      .map(n => n[0])
      .join('')
      .toUpperCase()
      .slice(0, 2);
  };

  return (
    <div className="relative" ref={menuRef}>
      {/* User Button */}
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        aria-expanded={isOpen}
        aria-haspopup="menu"
        className={`flex items-center gap-2 p-2 rounded-xl hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-all duration-200 w-full focus:outline-none focus:ring-2 focus:ring-blue-500 ${
          collapsed ? 'justify-center' : ''
        }`}
      >
        {/* Avatar */}
        {user.picture ? (
          <img
            src={user.picture}
            alt={user.name}
            className="w-9 h-9 rounded-full object-cover ring-2 ring-white dark:ring-gray-700 shadow-sm"
            referrerPolicy="no-referrer"
          />
        ) : (
          <div className="w-9 h-9 rounded-full bg-gradient-to-br from-blue-500 to-purple-600 flex items-center justify-center text-white text-sm font-semibold shadow-sm">
            {getInitials(user.name)}
          </div>
        )}
        
        {/* User Info (hidden when collapsed) */}
        {!collapsed && (
          <>
            <div className="flex-1 text-left min-w-0">
              <p className="text-sm font-semibold text-gray-900 dark:text-white truncate">
                {user.name}
              </p>
              <p className="text-xs text-gray-500 dark:text-gray-400 truncate">
                {user.email}
              </p>
            </div>
            <ChevronDownIcon 
              className={`w-4 h-4 text-gray-400 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} 
            />
          </>
        )}
      </button>

      {/* Dropdown Menu */}
      {isOpen && (
        <div className={`absolute ${collapsed ? 'left-full ml-2' : 'left-0 right-0'} bottom-full mb-2 bg-white dark:bg-gray-800 rounded-2xl shadow-xl border border-gray-200 dark:border-gray-700 overflow-hidden z-50 min-w-max animate-dropdown-up origin-bottom`}>
          {/* User Info Header */}
          <div className="p-4 bg-gradient-to-r from-gray-50 to-gray-100 dark:from-gray-800 dark:to-gray-700">
            <div className="flex items-center gap-3">
              {user.picture ? (
                <img
                  src={user.picture}
                  alt={user.name}
                  className="w-12 h-12 rounded-full object-cover ring-2 ring-white dark:ring-gray-700 shadow-md"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div className="w-12 h-12 rounded-full bg-gradient-to-br from-blue-500 to-purple-600 flex items-center justify-center text-white text-lg font-semibold shadow-md flex-shrink-0">
                  {getInitials(user.name)}
                </div>
              )}
              <div>
                <p className="text-base font-semibold text-gray-900 dark:text-white">
                  {user.name}
                </p>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  {user.email}
                </p>
                <div className="flex items-center gap-1.5 mt-1">
                  <span className={`inline-block px-2 py-0.5 text-xs font-medium rounded-full ${roleMeta.badgeClass}`}>
                    {roleMeta.label}
                  </span>
                  {user.workspaceId && (
                    <span className="inline-block px-2 py-0.5 text-[11px] font-mono bg-gray-100 dark:bg-gray-600 text-gray-600 dark:text-gray-300 rounded-full">
                      ws: {user.workspaceId}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Language Toggle */}
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-center justify-between gap-4">
              <span className="text-sm font-medium text-slate-700 dark:text-slate-300 inline-flex items-center gap-1.5">
                <Languages className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                {t('common.language')}
              </span>
              <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setLanguage('en')}
                  aria-pressed={language === 'en'}
                  className={`px-2 py-1 rounded-md transition-colors ${
                    language === 'en'
                      ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  EN
                </button>
                <button
                  type="button"
                  onClick={() => setLanguage('th')}
                  aria-pressed={language === 'th'}
                  className={`px-2 py-1 rounded-md transition-colors ${
                    language === 'th'
                      ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  ไทย
                </button>
              </div>
            </div>
          </div>

          {/* Theme Toggle */}
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-slate-700 dark:text-slate-300">{t('common.theme')}</span>
              <button
                type="button"
                onClick={toggleTheme}
                aria-label={isDark ? t('nav.switchToLight') : t('nav.switchToDark')}
                className={`relative inline-flex h-8 w-16 items-center rounded-full transition-colors duration-300 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 dark:focus:ring-offset-slate-800 ${
                  isDark ? 'bg-slate-700' : 'bg-slate-200'
                }`}
              >
                <span
                  className={`inline-flex h-6 w-6 transform items-center justify-center rounded-full bg-white shadow-md transition-transform duration-300 ${
                    isDark ? 'translate-x-9' : 'translate-x-1'
                  }`}
                >
                  {isDark ? (
                    <MoonIcon className="h-4 w-4 text-slate-700" />
                  ) : (
                    <SunIcon className="h-4 w-4 text-amber-500" />
                  )}
                </span>
              </button>
            </div>
          </div>

          {/* Logout */}
          <div className="p-2">
            <button
              type="button"
              onClick={handleLogout}
              className="flex items-center gap-3 w-full px-3 py-2.5 text-sm font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-xl transition-colors"
            >
              <LogOutIcon className="w-5 h-5" />
              {t('common.signOut')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default UserMenu;
