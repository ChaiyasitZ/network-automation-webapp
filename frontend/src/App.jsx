import { HashRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { useState, useEffect, lazy, Suspense } from 'react';
import { Toaster } from 'react-hot-toast';
import axios from 'axios';

// Components
import Sidebar from './components/Sidebar';
import ErrorBoundary from './components/ErrorBoundary';
import ProtectedRoute from './components/ProtectedRoute';
import PageTransition from './components/PageTransition';
import PageLoader from './components/PageLoader';

// Context
import { AuthProvider } from './context/AuthContext';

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
const NotFound = lazy(() => import('./pages/NotFound'));

import './App.css';

// Local backend API URL (works for both vite dev and vite preview)
const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001/api';

axios.defaults.baseURL = API_BASE_URL;

// Layout component for authenticated pages
function AuthenticatedLayout({ children, connectionStatus, sidebarCollapsed, onToggleSidebar }) {
  return (
    <div className="flex min-h-screen bg-gray-50 dark:bg-gray-950 w-full transition-colors duration-300">
      <Sidebar 
        connectionStatus={connectionStatus} 
        isCollapsed={sidebarCollapsed}
        onToggleCollapse={onToggleSidebar}
      />
      
      {/* Main content area */}
      <div className="flex-1 lg:ml-0 min-w-0">
        <main className="pt-20 lg:pt-6 pb-8 px-4 sm:px-6 lg:px-8 overflow-x-hidden">
          <div className="max-w-7xl mx-auto w-full">
            <PageTransition>
              {children}
            </PageTransition>
          </div>
        </main>
      </div>
    </div>
  );
}

// Main App content with routing
function AppContent() {
  const [connectionStatus, setConnectionStatus] = useState({
    backend: 'checking',
    database: 'checking',
    version: null
  });
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    const saved = localStorage.getItem('sidebarCollapsed');
    return saved ? JSON.parse(saved) : false;
  });

  const handleToggleSidebar = () => {
    setSidebarCollapsed(prev => {
      const newValue = !prev;
      localStorage.setItem('sidebarCollapsed', JSON.stringify(newValue));
      return newValue;
    });
  };

  useEffect(() => {
    const checkConnectionStatus = async () => {
      try {
        const response = await axios.get('/health');
        if (response.data.success) {
          setConnectionStatus({
            backend: 'connected',
            database: 'connected',
            version: response.data.version || '2.0.0'
          });
        } else {
          setConnectionStatus({
            backend: 'connected',
            database: 'error',
            version: response.data.version || '2.0.0'
          });
        }
      } catch (error) {
        console.error('Server health check failed:', error.message);
        setConnectionStatus({
          backend: 'error',
          database: 'error',
          version: null
        });
      }
    };

    checkConnectionStatus();
    const interval = setInterval(checkConnectionStatus, 30000);
    return () => clearInterval(interval);
  }, []);

  return (
    <>
      <Suspense fallback={<PageLoader />}>
      <Routes>
        {/* Public Routes */}
        <Route path="/login" element={<Login />} />
        <Route path="/auth/callback" element={<AuthCallback />} />
        
        {/* Protected Routes */}
        <Route path="/" element={
          <ProtectedRoute>
            <Navigate to="/dashboard" replace />
          </ProtectedRoute>
        } />
        <Route path="/dashboard" element={
          <ProtectedRoute>
            <AuthenticatedLayout 
              connectionStatus={connectionStatus} 
              sidebarCollapsed={sidebarCollapsed} 
              onToggleSidebar={handleToggleSidebar}
            >
              <Dashboard />
            </AuthenticatedLayout>
          </ProtectedRoute>
        } />
        <Route path="/devices" element={
          <ProtectedRoute>
            <AuthenticatedLayout 
              connectionStatus={connectionStatus} 
              sidebarCollapsed={sidebarCollapsed} 
              onToggleSidebar={handleToggleSidebar}
            >
              <Devices />
            </AuthenticatedLayout>
          </ProtectedRoute>
        } />
        <Route path="/configurations" element={
          <ProtectedRoute>
            <AuthenticatedLayout 
              connectionStatus={connectionStatus} 
              sidebarCollapsed={sidebarCollapsed} 
              onToggleSidebar={handleToggleSidebar}
            >
              <Configurations />
            </AuthenticatedLayout>
          </ProtectedRoute>
        } />
        <Route path="/configuration-history" element={
          <ProtectedRoute>
            <AuthenticatedLayout 
              connectionStatus={connectionStatus} 
              sidebarCollapsed={sidebarCollapsed} 
              onToggleSidebar={handleToggleSidebar}
            >
              <ConfigurationHistory />
            </AuthenticatedLayout>
          </ProtectedRoute>
        } />
        <Route path="/backups" element={
          <ProtectedRoute>
            <AuthenticatedLayout 
              connectionStatus={connectionStatus} 
              sidebarCollapsed={sidebarCollapsed} 
              onToggleSidebar={handleToggleSidebar}
            >
              <BackupManagement />
            </AuthenticatedLayout>
          </ProtectedRoute>
        } />
        <Route path="/audit-logs" element={
          <ProtectedRoute>
            <AuthenticatedLayout 
              connectionStatus={connectionStatus} 
              sidebarCollapsed={sidebarCollapsed} 
              onToggleSidebar={handleToggleSidebar}
            >
              <AuditLogs />
            </AuthenticatedLayout>
          </ProtectedRoute>
        } />
        <Route path="*" element={<NotFound />} />
      </Routes>
      </Suspense>
      
      {/* Toast Notifications */}
      <Toaster
        position="top-right"
        toastOptions={{
          duration: 4000,
          style: {
            background: '#363636',
            color: '#fff',
            borderRadius: '8px',
            padding: '12px 16px',
            fontSize: '14px',
            fontWeight: '500',
            boxShadow: '0 10px 25px rgba(0, 0, 0, 0.1), 0 4px 6px rgba(0, 0, 0, 0.05)',
          },
          success: {
            iconTheme: { primary: '#10b981', secondary: '#fff' },
            style: { background: '#059669' },
          },
          error: {
            iconTheme: { primary: '#ef4444', secondary: '#fff' },
            style: { background: '#dc2626' },
          },
          loading: {
            iconTheme: { primary: '#3b82f6', secondary: '#fff' },
            style: { background: '#2563eb' },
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
