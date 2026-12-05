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
  Search
} from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import UserMenu from './UserMenu';

const baseNavigation = [
  { name: 'Dashboard', href: '/dashboard', icon: LayoutDashboardIcon },
  { name: 'Devices', href: '/devices', icon: ServerIcon },
  { name: 'Configurations', href: '/configurations', icon: BrainCircuitIcon },
  { name: 'History', href: '/configuration-history', icon: ClockIcon },
  { name: 'Backups', href: '/backups', icon: HardDriveDownloadIcon },
  { name: 'Audit Logs', href: '/audit-logs', icon: ShieldCheck },
];

function Sidebar({ connectionStatus = { backend: 'checking', database: 'checking', version: null }, isCollapsed = false, onToggleCollapse, onOpenCommandPalette }) {
  const location = useLocation();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const { isDark, toggleTheme } = useTheme();
  const { can } = useAuth();
  const navigation = can('users:manage')
    ? [...baseNavigation, { name: 'Team & Roles', href: '/users', icon: Users }]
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
      <nav className="lg:hidden fixed top-0 left-0 right-0 z-50 bg-white dark:bg-gray-900 shadow-sm border-b border-gray-200 dark:border-gray-700" aria-label="Mobile navigation">
        <div className="flex items-center justify-between px-4 py-3">
          {/* Left side - Hamburger menu and logo */}
          <div className="flex items-center space-x-3">
            <button
              onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
              className="p-2 rounded-md text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500 transition-colors duration-200"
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
              <span className="text-lg font-bold text-gray-900 dark:text-white">NetAutomate</span>
            </Link>
          </div>

          {/* Right side - Command palette, Theme toggle and Status indicator */}
          <div className="flex items-center space-x-2">
            {onOpenCommandPalette && (
              <button
                type="button"
                onClick={onOpenCommandPalette}
                className="p-2 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
                title="Quick search & commands (Ctrl+K)"
                aria-label="Open command palette"
              >
                <Search className="h-5 w-5" />
              </button>
            )}
            <button
              onClick={toggleTheme}
              className="p-2 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
              title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {isDark ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
            </button>
            <div className={`h-2 w-2 rounded-full ${getStatusDisplay(overallStatus).color} ${overallStatus === 'checking' ? 'status-pulse' : ''}`}></div>
            <span className="text-xs text-gray-500 dark:text-gray-400 hidden sm:inline">
              {overallStatus === 'connected' ? 'Online' : overallStatus === 'error' ? 'Offline' : 'Checking...'}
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
        fixed inset-y-0 left-0 z-50 bg-white dark:bg-gray-900 shadow-xl border-r border-gray-200 dark:border-gray-700
        lg:translate-x-0 lg:static lg:inset-0
        ${isCollapsed ? 'lg:w-20' : 'lg:w-64'}
        ${isMobileMenuOpen ? 'translate-x-0 w-72' : '-translate-x-full lg:translate-x-0'}
        transition-[width,transform] duration-300 ease-smooth
      `}>
        <div className="flex flex-col h-full">
          {/* Desktop Logo */}
          <div className="hidden lg:flex items-center justify-between px-4 py-4 border-b border-gray-200 dark:border-gray-700">
            <Link to="/" className={`flex items-center ${isCollapsed ? 'justify-center w-full' : 'space-x-3'}`}>
              <img src="/logo.png" alt="Network Management Platform" className="h-10 w-10 rounded-lg flex-shrink-0" />
              {!isCollapsed && (
                <div className="overflow-hidden">
                  <span className="text-xl font-bold text-gray-900 dark:text-white whitespace-nowrap">NetAutomate</span>
                  <p className="text-sm text-gray-500 dark:text-gray-400 whitespace-nowrap">Network Platform</p>
                </div>
              )}
            </Link>
          </div>

          {/* Toggle Button - Desktop Only */}
          <button
            onClick={onToggleCollapse}
            className="hidden lg:flex absolute -right-3 top-20 z-50 items-center justify-center w-6 h-6 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded-full shadow-md hover:bg-gray-50 dark:hover:bg-gray-700 hover:border-gray-400 transition-colors duration-200"
            title={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            <ChevronLeft
              className={`h-4 w-4 text-gray-600 dark:text-gray-300 transition-transform duration-300 ease-smooth ${
                isCollapsed ? 'rotate-180' : ''
              }`}
            />
          </button>

          {/* Mobile Header - spacing for fixed navbar */}
          <div className="lg:hidden h-4"></div>

          {/* Desktop Quick Search / Command Palette Trigger */}
          {onOpenCommandPalette && (
            <div className="hidden lg:block px-3 pt-3">
              <button
                type="button"
                onClick={onOpenCommandPalette}
                title="Command Palette (Ctrl+K)"
                aria-label="Open command palette"
                className={`w-full flex items-center ${
                  isCollapsed ? 'justify-center px-2 py-2.5' : 'justify-between px-3 py-2'
                } rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/80 text-xs text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200 hover:border-gray-300 dark:hover:border-gray-600 transition-colors`}
              >
                <span className="flex items-center gap-2">
                  <Search className="h-4 w-4 shrink-0" />
                  {!isCollapsed && <span>Quick Search...</span>}
                </span>
                {!isCollapsed && (
                  <kbd className="px-1.5 py-0.5 text-[10px] font-mono bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded">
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
              
              return (
                <Link
                  key={item.name}
                  to={item.href}
                  onClick={() => setIsMobileMenuOpen(false)}
                  title={isCollapsed ? item.name : undefined}
                  className={`flex items-center ${isCollapsed ? 'justify-center px-2' : 'px-4'} py-3 rounded-xl text-sm font-medium transition-all duration-200 group nav-item-hover ${
                    isActive
                      ? 'bg-gradient-to-r from-blue-50 to-blue-100 dark:from-blue-900/50 dark:to-blue-800/50 text-blue-700 dark:text-blue-300 shadow-sm border-l-4 border-blue-500'
                      : 'text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-50 dark:hover:bg-gray-800'
                  }`}
                >
                  <Icon className={`h-5 w-5 flex-shrink-0 transition-colors duration-200 ${
                    isActive ? 'text-blue-600 dark:text-blue-400' : 'text-gray-400 dark:text-gray-500 group-hover:text-gray-600 dark:group-hover:text-gray-300'
                  } ${!isCollapsed && 'mr-4'}`} />
                  {!isCollapsed && (
                    <>
                      <span className="font-medium whitespace-nowrap">{item.name}</span>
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

          {/* Desktop System Status */}
          <div
            className={`hidden lg:flex items-center ${isCollapsed ? 'justify-center px-2 py-2' : 'justify-between px-4 py-2'} border-t border-gray-200 dark:border-gray-700 text-xs text-gray-500 dark:text-gray-400`}
            title={`Backend: ${connectionStatus.backend} | Database: ${connectionStatus.database}`}
          >
            <div className="flex items-center gap-2">
              <span className={`h-2 w-2 rounded-full flex-shrink-0 ${getStatusDisplay(overallStatus).color} ${overallStatus === 'checking' ? 'status-pulse' : ''}`} />
              {!isCollapsed && (
                <span className="font-medium">
                  {overallStatus === 'connected' ? 'API Online' : overallStatus === 'error' ? 'API Offline' : 'Checking API'}
                </span>
              )}
            </div>
            {!isCollapsed && connectionStatus.version && (
              <span className="font-mono text-[11px] text-gray-400 dark:text-gray-500 tabular-nums">
                v{connectionStatus.version}
              </span>
            )}
          </div>

          {/* User Menu */}
          <div className={`p-4 border-t border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/50 ${isCollapsed ? 'flex flex-col items-center' : ''}`}>
            <UserMenu collapsed={isCollapsed} />
          </div>
        </div>
      </div>
    </>
  );
}

export default Sidebar; 