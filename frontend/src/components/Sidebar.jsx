import { Link, useLocation } from 'react-router-dom';
import { useState } from 'react';
import { 
  LayoutDashboardIcon, 
  ServerIcon, 
  BrainCircuitIcon, 
  ClockIcon,
  HardDriveDownloadIcon,
  ShieldCheck,
  Users,
  Menu,
  X,
  ChevronLeft,
  Sun,
  Moon,
  Search,
  Languages
} from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { useLanguage } from '../i18n/languageContextValue';
import { useAuth } from '../context/AuthContext';
import UserMenu from './UserMenu';

const baseNavigation = [
  { key: 'nav.dashboard', href: '/dashboard', icon: LayoutDashboardIcon },
  { key: 'nav.devices', href: '/devices', icon: ServerIcon },
  { key: 'nav.configurations', href: '/configurations', icon: BrainCircuitIcon },
  { key: 'nav.history', href: '/configuration-history', icon: ClockIcon },
  { key: 'nav.backups', href: '/backups', icon: HardDriveDownloadIcon },
  { key: 'nav.auditLogs', href: '/audit-logs', icon: ShieldCheck },
];

function Sidebar({
  connectionStatus = { backend: 'checking', database: 'checking', version: null },
  isCollapsed = false,
  onToggleCollapse,
  onOpenCommandPalette,
  hideDesktopUtilities = false,
}) {
  const location = useLocation();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const { isDark, toggleTheme } = useTheme();
  const { language, toggleLanguage, t } = useLanguage();
  const { can } = useAuth();
  const navigation = can('users:manage')
    ? [...baseNavigation, { key: 'nav.teamRoles', href: '/users', icon: Users }]
    : baseNavigation;

  const getStatusDisplay = (status) => {
    switch (status) {
      case 'connected':
        return {
          color: 'bg-green-400',
          ringColor: 'ring-green-400/30',
          textColor: 'text-green-600'
        };
      case 'error':
        return {
          color: 'bg-red-400',
          ringColor: 'ring-red-400/30',
          textColor: 'text-red-500'
        };
      case 'checking':
      default:
        return {
          color: 'bg-yellow-400',
          ringColor: 'ring-yellow-400/30',
          textColor: 'text-yellow-600'
        };
    }
  };

  // Overall status for mobile header
  const overallStatus = connectionStatus.backend === 'connected' && connectionStatus.database === 'connected' 
    ? 'connected' 
    : connectionStatus.backend === 'checking' || connectionStatus.database === 'checking'
    ? 'checking'
    : 'error';

  return (
    <>
      {/* Top Navigation Bar for Mobile/Tablet */}
      <nav className="lg:hidden fixed top-0 left-0 right-0 z-50 bg-white dark:bg-slate-900 shadow-sm border-b border-slate-200 dark:border-slate-800" aria-label="Mobile navigation">
        <div className="flex items-center justify-between px-4 py-3">
          {/* Left side - Hamburger menu and logo */}
          <div className="flex items-center space-x-3">
            <button
              onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
              className="p-2 rounded-md text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 transition-colors duration-200"
              aria-label="Toggle menu"
            >
              {isMobileMenuOpen ? (
                <X className="h-6 w-6" />
              ) : (
                <Menu className="h-6 w-6" />
              )}
            </button>
            
            <Link to="/" className="flex items-center space-x-2" onClick={() => setIsMobileMenuOpen(false)}>
              <img src="/logo.png" alt="Network Management Platform" className="h-8 w-8 rounded-lg" />
              <span className="text-lg font-bold text-slate-900 dark:text-white">NetAutomate</span>
            </Link>
          </div>

          {/* Right side - Command palette, Language, Theme toggle and Status indicator */}
          <div className="flex items-center space-x-1.5">
            {onOpenCommandPalette && (
              <button
                type="button"
                onClick={onOpenCommandPalette}
                className="p-2 rounded-lg text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                title="Quick search & commands (Ctrl+K)"
                aria-label="Open command palette"
              >
                <Search className="h-5 w-5" />
              </button>
            )}
            <button
              type="button"
              onClick={toggleLanguage}
              className="px-2 py-1.5 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              title={t('nav.switchLanguage')}
              aria-label={t('nav.switchLanguage')}
            >
              {language.toUpperCase()}
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              className="p-2 rounded-lg text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              title={isDark ? t('nav.switchToLight') : t('nav.switchToDark')}
              aria-label={isDark ? t('nav.switchToLight') : t('nav.switchToDark')}
            >
              {isDark ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
            </button>
            <div className={`h-2 w-2 rounded-full ${getStatusDisplay(overallStatus).color} ${overallStatus === 'checking' ? 'status-pulse' : ''}`}></div>
            <span className="text-xs text-slate-600 dark:text-slate-400 hidden sm:inline">
              {overallStatus === 'connected' ? t('nav.online') : overallStatus === 'error' ? t('nav.offline') : t('nav.checking')}
            </span>
          </div>
        </div>
      </nav>

      {/* Mobile menu overlay */}
      <div
        aria-hidden={!isMobileMenuOpen}
        onClick={() => setIsMobileMenuOpen(false)}
        className={`lg:hidden fixed inset-0 z-40 bg-black/50 backdrop-blur-[1px] transition-opacity duration-300 ease-out ${
          isMobileMenuOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
      />

      {/* Sidebar */}
      <div className={`
        fixed inset-y-0 left-0 z-50 bg-white dark:bg-slate-900 shadow-xl border-r border-slate-200 dark:border-slate-800
        lg:translate-x-0 lg:static lg:inset-0
        ${isCollapsed ? 'lg:w-20' : 'lg:w-64'}
        ${isMobileMenuOpen ? 'translate-x-0 w-72' : '-translate-x-full lg:translate-x-0'}
        transition-[width,transform] duration-300 ease-smooth
      `}>
        <div className="flex flex-col h-full">
          {/* Desktop Logo */}
          <div className="hidden lg:flex items-center justify-between px-4 py-4 border-b border-slate-200 dark:border-slate-800">
            <Link to="/" className={`flex items-center ${isCollapsed ? 'justify-center w-full' : 'space-x-3'}`}>
              <img src="/logo.png" alt="Network Management Platform" className="h-10 w-10 rounded-lg flex-shrink-0" />
              {!isCollapsed && (
                <div className="overflow-hidden">
                  <span className="text-xl font-bold text-slate-900 dark:text-white whitespace-nowrap">NetAutomate</span>
                  <p className="text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">{t('nav.platformTagline')}</p>
                </div>
              )}
            </Link>
          </div>

          {/* Toggle Button - Desktop Only (Accessible 28px+ target with focus ring) */}
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label={isCollapsed ? t('nav.expandSidebar') : t('nav.collapseSidebar')}
            className="hidden lg:flex absolute -right-3.5 top-20 z-50 items-center justify-center w-7 h-7 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-full shadow-md hover:bg-slate-50 dark:hover:bg-slate-700 hover:border-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 transition-colors duration-200"
            title={isCollapsed ? t('nav.expandSidebar') : t('nav.collapseSidebar')}
          >
            <ChevronLeft
              className={`h-4 w-4 text-slate-600 dark:text-slate-300 transition-transform duration-300 ease-smooth ${
                isCollapsed ? 'rotate-180' : ''
              }`}
            />
          </button>

          {/* Mobile Header - spacing for fixed navbar */}
          <div className="lg:hidden h-4"></div>

          {/* Desktop Quick Search / Command Palette Trigger (hidden when TopOperationalBar owns it) */}
          {onOpenCommandPalette && !hideDesktopUtilities && (
            <div className="hidden lg:block px-3 pt-3">
              <button
                type="button"
                onClick={onOpenCommandPalette}
                title="Command Palette (Ctrl+K)"
                aria-label="Open command palette"
                className={`w-full flex items-center ${
                  isCollapsed ? 'justify-center px-2 py-2.5' : 'justify-between px-3 py-2'
                } rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:border-slate-300 dark:hover:border-slate-700 transition-colors`}
              >
                <span className="flex items-center gap-2">
                  <Search className="h-4 w-4 shrink-0" />
                  {!isCollapsed && <span>{t('nav.quickSearch')}</span>}
                </span>
                {!isCollapsed && (
                  <kbd className="px-1.5 py-0.5 text-[10px] font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded text-slate-600 dark:text-slate-400">
                    Ctrl K
                  </kbd>
                )}
              </button>
            </div>
          )}

          {/* Navigation */}
          <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto custom-scrollbar">
            {navigation.map((item) => {
              const isActive = location.pathname === item.href;
              const Icon = item.icon;
              const label = t(item.key);
              
              return (
                <Link
                  key={item.href}
                  to={item.href}
                  onClick={() => setIsMobileMenuOpen(false)}
                  title={isCollapsed ? label : undefined}
                  aria-current={isActive ? 'page' : undefined}
                  className={`flex items-center ${isCollapsed ? 'justify-center px-2' : 'px-4'} py-2.5 rounded-xl text-sm font-medium transition-all duration-200 group nav-item-hover ${
                    isActive
                      ? 'bg-gradient-to-r from-blue-50 to-blue-100/80 dark:from-blue-950/80 dark:to-blue-900/40 text-blue-700 dark:text-blue-300 shadow-sm border-l-4 border-blue-500'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100/70 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <Icon className={`h-5 w-5 flex-shrink-0 transition-colors duration-200 ${
                    isActive ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400 group-hover:text-slate-700 dark:group-hover:text-slate-200'
                  } ${!isCollapsed && 'mr-3.5'}`} />
                  {!isCollapsed && (
                    <>
                      <span className="font-medium whitespace-nowrap">{label}</span>
                      {isActive && (
                        <div className="ml-auto">
                          <div className="w-2 h-2 bg-blue-500 rounded-full"></div>
                        </div>
                      )}
                    </>
                  )}
                </Link>
              );
            })}
          </nav>

          {/* Desktop Quick Language + System Status (hidden when TopOperationalBar owns it) */}
          {!hideDesktopUtilities && (
          <div
            className={`hidden lg:flex items-center ${isCollapsed ? 'justify-center px-2 py-2' : 'justify-between px-4 py-2.5'} border-t border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400`}
            title={`Backend: ${connectionStatus.backend} | Database: ${connectionStatus.database}`}
          >
            <div className="flex items-center gap-2">
              <span className={`h-2 w-2 rounded-full flex-shrink-0 ${getStatusDisplay(overallStatus).color} ${overallStatus === 'checking' ? 'status-pulse' : ''}`} />
              {!isCollapsed && (
                <span className="font-medium">
                  {overallStatus === 'connected' ? t('nav.apiOnline') : overallStatus === 'error' ? t('nav.apiOffline') : t('nav.checkingApi')}
                </span>
              )}
            </div>
            {!isCollapsed && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={toggleLanguage}
                  aria-label={t('nav.switchLanguage')}
                  title={t('nav.switchLanguage')}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-semibold text-[11px] transition-colors"
                >
                  <Languages className="h-3 w-3 text-blue-600 dark:text-blue-400" />
                  <span>{language.toUpperCase()}</span>
                </button>
                {connectionStatus.version && (
                  <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    v{connectionStatus.version}
                  </span>
                )}
              </div>
            )}
          </div>
          )}

          {/* User Menu */}
          <div className={`p-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 ${isCollapsed ? 'flex flex-col items-center' : ''}`}>
            <UserMenu collapsed={isCollapsed} />
          </div>
        </div>
      </div>
    </>
  );
}

export default Sidebar; 