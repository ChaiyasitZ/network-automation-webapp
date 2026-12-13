import { HashRouter as Router, Routes, Route, Navigate, Outlet, useLocation } from 'react-router-dom';
import { useState, useCallback, lazy, Suspense } from 'react';
import { Toaster } from 'react-hot-toast';
import axios from 'axios';

// Components
import Sidebar from './components/Sidebar';
import TopOperationalBar from './components/TopOperationalBar';
import ErrorBoundary from './components/ErrorBoundary';
import ProtectedRoute from './components/ProtectedRoute';
import PageLoader from './components/PageLoader';
import CommandPalette from './components/CommandPalette';
import { useHealthStatusQuery, useInvalidateNetworkQueries } from './hooks/useApiQueries';

// Context
import { AuthProvider, useAuth } from './context/AuthContext';

// Critical pages - eagerly loaded for instant navigation
import Dashboard from './pages/Dashboard';
import Login from './pages/Login';
import AuthCallback from './pages/AuthCallback';

// Secondary pages - lazy loaded to reduce initial bundle size
const Devices = lazy(() => import('./pages/Devices'));
const Configurations = lazy(() => import('./pages/Configurations'));
const ConfigurationHistory = lazy(() => import('./pages/ConfigurationHistory'));
const BackupManagement = lazy(() => import('./pages/BackupManagement'));
const AuditLogs = lazy(() => import('./pages/AuditLogs'));
const UserManagement = lazy(() => import('./pages/UserManagement'));
const NotFound = lazy(() => import('./pages/NotFound'));
const BatchDeployDrawer = lazy(() => import('./components/jobs/BatchDeployDrawer'));

import './App.css';

// Local backend API URL (works for both vite dev and vite preview)
const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001/api';

axios.defaults.baseURL = API_BASE_URL;
axios.defaults.withCredentials = true;

// Layout component for authenticated pages — Sidebar persists across route switches
function AuthenticatedLayout({
  connectionStatus,
  sidebarCollapsed,
  onToggleSidebar,
  commandPaletteOpen,
  onOpenCommandPalette,
  onCloseCommandPalette,
}) {
  const location = useLocation();
  const { can } = useAuth();
  const { invalidateConfigurations, invalidateAuditLogs } = useInvalidateNetworkQueries();
  const [inspectedJob, setInspectedJob] = useState(null);
  const [inspectedQueueBackend, setInspectedQueueBackend] = useState(null);

  const handleInspectJob = useCallback((job, queueBackend = null) => {
    setInspectedJob(job);
    setInspectedQueueBackend(queueBackend);
  }, []);

  const handleCloseJobDrawer = useCallback(() => {
    setInspectedJob(null);
  }, []);

  const handleJobUpdate = useCallback((updatedJob) => {
    setInspectedJob(updatedJob);
    if (['completed', 'halted', 'failed', 'cancelled'].includes(updatedJob?.status)) {
      invalidateConfigurations();
      invalidateAuditLogs();
    }
  }, [invalidateAuditLogs, invalidateConfigurations]);

  return (
    <div className="flex min-h-screen bg-slate-50 dark:bg-slate-950 w-full transition-colors duration-200">
      <Sidebar 
        connectionStatus={connectionStatus} 
        isCollapsed={sidebarCollapsed}
        onToggleCollapse={onToggleSidebar}
        onOpenCommandPalette={onOpenCommandPalette}
        hideDesktopUtilities
      />
      
      {/* Main content area with unified TopOperationalBar */}
      <div className="flex-1 flex flex-col lg:ml-0 min-w-0">
        <TopOperationalBar
          connectionStatus={connectionStatus}
          onOpenCommandPalette={onOpenCommandPalette}
          onInspectJob={handleInspectJob}
        />

        <main className="flex-1 pt-20 lg:pt-6 pb-8 px-4 sm:px-6 lg:px-8 overflow-x-hidden">
          <div key={location.pathname} className="max-w-7xl mx-auto w-full animate-page-enter">
            <Suspense fallback={<PageLoader />}>
              <Outlet />
            </Suspense>
          </div>
        </main>
      </div>

      <CommandPalette
        isOpen={commandPaletteOpen}
        onOpen={onOpenCommandPalette}
        onClose={onCloseCommandPalette}
        onToggleSidebar={onToggleSidebar}
        canManageUsers={can('users:manage')}
      />

      {inspectedJob && (
        <Suspense fallback={null}>
          <BatchDeployDrawer
            isOpen={Boolean(inspectedJob)}
            onClose={handleCloseJobDrawer}
            initialJob={inspectedJob}
            queueBackend={inspectedQueueBackend}
            onJobUpdate={handleJobUpdate}
          />
        </Suspense>
      )}
    </div>
  );
}

const DEFAULT_CONNECTION_STATUS = {
  backend: 'checking',
  database: 'checking',
  version: null,
};

// Main App content with routing
function AppContent() {
  const { data: healthStatus } = useHealthStatusQuery();
  const connectionStatus = healthStatus ?? DEFAULT_CONNECTION_STATUS;
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    const saved = localStorage.getItem('sidebarCollapsed');
    return saved ? JSON.parse(saved) : false;
  });
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);

  const openCommandPalette = useCallback(() => setCommandPaletteOpen(true), []);
  const closeCommandPalette = useCallback(() => setCommandPaletteOpen(false), []);

  const handleToggleSidebar = useCallback(() => {
    setSidebarCollapsed(prev => {
      const newValue = !prev;
      localStorage.setItem('sidebarCollapsed', JSON.stringify(newValue));
      return newValue;
    });
  }, []);

  return (
    <>
      <Routes>
        {/* Public Routes */}
        <Route path="/login" element={<Login />} />
        <Route path="/auth/callback" element={<AuthCallback />} />
        
        {/* Protected Routes sharing persistent AuthenticatedLayout */}
        <Route
          element={
            <ProtectedRoute>
              <AuthenticatedLayout
                connectionStatus={connectionStatus}
                sidebarCollapsed={sidebarCollapsed}
                onToggleSidebar={handleToggleSidebar}
                commandPaletteOpen={commandPaletteOpen}
                onOpenCommandPalette={openCommandPalette}
                onCloseCommandPalette={closeCommandPalette}
              />
            </ProtectedRoute>
          }
        >
          <Route path="/" element={<Navigate to="/dashboard" replace />} />
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/devices" element={<Devices />} />
          <Route path="/configurations" element={<Configurations />} />
          <Route path="/configuration-history" element={<ConfigurationHistory />} />
          <Route path="/backups" element={<BackupManagement />} />
          <Route path="/audit-logs" element={<AuditLogs />} />
          <Route
            path="/users"
            element={
              <ProtectedRoute requireAdmin>
                <UserManagement />
              </ProtectedRoute>
            }
          />
        </Route>

        <Route path="*" element={<Suspense fallback={<PageLoader />}><NotFound /></Suspense>} />
      </Routes>
      
      {/* Toast Notifications — High-contrast NOC Slate surface so icons never blend into background */}
      <Toaster
        position="top-right"
        toastOptions={{
          duration: 4000,
          style: {
            background: '#0f172a',
            color: '#f8fafc',
            border: '1px solid #334155',
            borderRadius: '10px',
            padding: '12px 16px',
            fontSize: '14px',
            fontWeight: '500',
            boxShadow: '0 10px 25px rgba(0, 0, 0, 0.25), 0 4px 6px rgba(0, 0, 0, 0.15)',
          },
          success: {
            iconTheme: { primary: '#10b981', secondary: '#0f172a' },
            style: { background: '#0f172a', borderColor: '#059669' },
          },
          error: {
            iconTheme: { primary: '#fb7185', secondary: '#0f172a' },
            style: { background: '#0f172a', borderColor: '#e11d48' },
          },
          loading: {
            iconTheme: { primary: '#60a5fa', secondary: '#0f172a' },
            style: { background: '#0f172a', borderColor: '#2563eb' },
          },
        }}
      />
    </>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <Router>
        <AuthProvider>
          <AppContent />
        </AuthProvider>
      </Router>
    </ErrorBoundary>
  );
}

export default App;
