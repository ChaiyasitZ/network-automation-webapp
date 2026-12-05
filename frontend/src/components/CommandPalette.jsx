import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Dialog, DialogBackdrop, DialogPanel } from '@headlessui/react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  BrainCircuitIcon,
  ClockIcon,
  CornerDownLeft,
  HardDriveDownloadIcon,
  LayoutDashboardIcon,
  Moon,
  PanelLeft,
  RefreshCw,
  Search,
  ServerIcon,
  ShieldCheck,
  Sun,
  Users,
} from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { useDevicesQuery, useInvalidateNetworkQueries } from '../hooks/useApiQueries';
import StatusBadge from './ui/StatusBadge';

const NAVIGATION_ITEMS = [
  { id: 'nav:/dashboard', group: 'Navigation', label: 'Dashboard', subtitle: 'Platform overview and recent activity', to: '/dashboard', icon: LayoutDashboardIcon },
  { id: 'nav:/devices', group: 'Navigation', label: 'Devices', subtitle: 'Manage routers, L2/L3 switches and SSH status', to: '/devices', icon: ServerIcon },
  { id: 'nav:/configurations', group: 'Navigation', label: 'Configurations', subtitle: 'Gemini AI CLI generator, Dry-Run & deploy', to: '/configurations', icon: BrainCircuitIcon },
  { id: 'nav:/configuration-history', group: 'Navigation', label: 'Configuration History', subtitle: 'Inspect past configs and rollback deployments', to: '/configuration-history', icon: ClockIcon },
  { id: 'nav:/backups', group: 'Navigation', label: 'Backup Management', subtitle: 'Backup snapshots, compare diffs & restore', to: '/backups', icon: HardDriveDownloadIcon },
  { id: 'nav:/audit-logs', group: 'Navigation', label: 'Audit Logs', subtitle: 'Security events, deployments and audit trail', to: '/audit-logs', icon: ShieldCheck },
];

const CommandPalette = memo(function CommandPalette({
  isOpen,
  onClose,
  onOpen,
  onToggleSidebar,
  canManageUsers = false,
}) {
  const navigate = useNavigate();
  const inputRef = useRef(null);
  const { isDark, toggleTheme } = useTheme();
  const { invalidateAll } = useInvalidateNetworkQueries();
  const { data: devices = [] } = useDevicesQuery({ enabled: isOpen });

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    const handleGlobalKeyDown = (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (isOpen) {
          onClose();
        } else {
          onOpen();
        }
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [isOpen, onClose, onOpen]);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setActiveIndex(0);
    }
  }, [isOpen]);

  const sections = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matchesQuery = (text) => !q || String(text || '').toLowerCase().includes(q);

    const availableNav = canManageUsers
      ? [
          ...NAVIGATION_ITEMS,
          {
            id: 'nav:/users',
            group: 'Navigation',
            label: 'Team & Roles',
            subtitle: 'Manage workspace users, RBAC roles, and access',
            to: '/users',
            icon: Users,
          },
        ]
      : NAVIGATION_ITEMS;

    const navMatches = availableNav.filter(
      (item) => matchesQuery(item.label) || matchesQuery(item.subtitle)
    ).map((item) => ({
      ...item,
      onSelect: () => navigate(item.to),
    }));

    const quickActions = [
      {
        id: 'action:theme',
        group: 'Quick Actions',
        label: isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode',
        subtitle: 'Toggle application color theme',
        icon: isDark ? Sun : Moon,
        onSelect: () => toggleTheme(),
      },
      {
        id: 'action:sidebar',
        group: 'Quick Actions',
        label: 'Toggle Sidebar',
        subtitle: 'Collapse or expand left navigation panel',
        icon: PanelLeft,
        onSelect: () => onToggleSidebar?.(),
      },
      {
        id: 'action:refresh',
        group: 'Quick Actions',
        label: 'Refresh All Cached Data',
        subtitle: 'Invalidate and refetch devices, configs, backups & logs',
        icon: RefreshCw,
        onSelect: () => {
          invalidateAll();
          toast.success('Refreshed cached data');
        },
      },
    ].filter((item) => matchesQuery(item.label) || matchesQuery(item.subtitle));

    const deviceMatches = devices
      .filter(
        (d) =>
          matchesQuery(d.name) ||
          matchesQuery(d.ip_address) ||
          matchesQuery(d.type) ||
          matchesQuery(d.location)
      )
      .slice(0, 8)
      .map((device) => ({
        id: `device:${device.id || device._id}`,
        group: 'Devices',
        label: device.name,
        subtitle: `${device.ip_address}${device.type ? ` • ${device.type}` : ''}${device.location ? ` • ${device.location}` : ''}`,
        icon: ServerIcon,
        deviceStatus: device.status,
        onSelect: () => navigate(`/devices?search=${encodeURIComponent(device.name)}`),
      }));

    return [
      { title: 'Navigation', items: navMatches },
      { title: 'Quick Actions', items: quickActions },
      { title: 'Devices', items: deviceMatches },
    ].filter((sec) => sec.items.length > 0);
  }, [canManageUsers, devices, invalidateAll, isDark, navigate, onToggleSidebar, query, toggleTheme]);

  const flatItems = useMemo(
    () => sections.flatMap((sec) => sec.items),
    [sections]
  );

  const clampedIndex = flatItems.length > 0 ? Math.min(activeIndex, flatItems.length - 1) : 0;

  const executeItem = (item) => {
    if (!item) return;
    item.onSelect();
    onClose();
  };

  const handleInputKeyDown = (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (flatItems.length > 0) {
        setActiveIndex((prev) => (prev + 1) % flatItems.length);
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (flatItems.length > 0) {
        setActiveIndex((prev) => (prev - 1 + flatItems.length) % flatItems.length);
      }
    } else if (event.key === 'Enter' && flatItems[clampedIndex]) {
      event.preventDefault();
      executeItem(flatItems[clampedIndex]);
    }
  };

  let runningFlatIndex = -1;

  return (
    <Dialog open={isOpen} onClose={onClose} initialFocus={inputRef} className="relative z-50">
      <DialogBackdrop
        transition
        className="fixed inset-0 bg-gray-950/60 backdrop-blur-sm transition duration-200 ease-out data-[closed]:opacity-0"
      />
      <div className="fixed inset-0 flex items-start justify-center p-4 sm:pt-20 overflow-y-auto">
        <DialogPanel
          transition
          className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-2xl shadow-2xl max-w-xl w-full overflow-hidden transition duration-200 ease-smooth data-[closed]:opacity-0 data-[closed]:scale-95 data-[closed]:-translate-y-3"
        >
          {/* Search Input */}
          <div className="flex items-center px-4 py-3 border-b border-gray-200 dark:border-gray-800 gap-3">
            <Search className="h-5 w-5 text-gray-400 shrink-0" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIndex(0);
              }}
              onKeyDown={handleInputKeyDown}
              placeholder="Jump to page, search device name/IP, or run action..."
              aria-label="Command palette search"
              className="w-full bg-transparent text-sm text-gray-900 dark:text-gray-100 placeholder:text-gray-400 focus:outline-none border-0 p-0 focus:ring-0"
            />
            <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 text-[11px] font-mono text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-gray-800 rounded border border-gray-200 dark:border-gray-700">
              ESC
            </kbd>
          </div>

          {/* Results List */}
          <div className="max-h-96 overflow-y-auto custom-scrollbar p-2 space-y-3" role="listbox" aria-label="Command results">
            {flatItems.length === 0 ? (
              <div className="py-10 text-center text-sm text-gray-500 dark:text-gray-400">
                No matching pages, actions, or devices found.
              </div>
            ) : (
              sections.map((section) => (
                <div key={section.title}>
                  <div className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-gray-400 dark:text-gray-500">
                    {section.title}
                  </div>
                  <div className="space-y-0.5 mt-0.5">
                    {section.items.map((item) => {
                      runningFlatIndex += 1;
                      const currentIdx = runningFlatIndex;
                      const isActive = currentIdx === clampedIndex;
                      const Icon = item.icon;

                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          onMouseEnter={() => setActiveIndex(currentIdx)}
                          onClick={() => executeItem(item)}
                          className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-xl text-left transition-colors ${
                            isActive
                              ? 'bg-blue-50 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300'
                              : 'text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800/70'
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <Icon
                              className={`h-4 w-4 shrink-0 ${
                                isActive
                                  ? 'text-blue-600 dark:text-blue-400'
                                  : 'text-gray-400 dark:text-gray-500'
                              }`}
                            />
                            <div className="min-w-0">
                              <div className="text-sm font-medium truncate">{item.label}</div>
                              {item.subtitle && (
                                <div className="text-xs text-gray-500 dark:text-gray-400 truncate font-mono">
                                  {item.subtitle}
                                </div>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            {item.deviceStatus && (
                              <StatusBadge status={item.deviceStatus} size="sm" dot />
                            )}
                            {isActive && (
                              <CornerDownLeft className="h-3.5 w-3.5 text-blue-500 dark:text-blue-400" />
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Footer Legend */}
          <div className="px-4 py-2 bg-gray-50 dark:bg-gray-950/70 border-t border-gray-200 dark:border-gray-800 flex items-center justify-between text-[11px] text-gray-500 dark:text-gray-400">
            <span>↑↓ navigate · ↵ select · esc close</span>
            <span className="font-mono">Ctrl+K</span>
          </div>
        </DialogPanel>
      </div>
    </Dialog>
  );
});

export default CommandPalette;
