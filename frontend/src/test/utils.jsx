/**
 * Test utilities and custom render function
 */
import { render } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '../context/ThemeContext';
import { LanguageProvider } from '../context/LanguageContext';
import { AuthProvider } from '../context/AuthContext';
import { createTestQueryClient } from '../lib/queryClient';

/**
 * Custom render function that wraps components with necessary providers
 */
export function renderWithRouter(ui, { route = '/', language = 'en' } = {}) {
  window.history.pushState({}, 'Test page', route);
  const testQueryClient = createTestQueryClient();
  
  const Wrapper = ({ children }) => (
    <QueryClientProvider client={testQueryClient}>
      <LanguageProvider initialLanguage={language}>
        <AuthProvider>
          <ThemeProvider>
            <BrowserRouter>{children}</BrowserRouter>
          </ThemeProvider>
        </AuthProvider>
      </LanguageProvider>
    </QueryClientProvider>
  );
  
  return {
    ...render(ui, { wrapper: Wrapper }),
  };
}

/**
 * Create mock device data
 */
export function createMockDevice(overrides = {}) {
  return {
    _id: 'device-' + Math.random().toString(36).substr(2, 9),
    id: Math.floor(Math.random() * 1000),
    name: 'Test Device',
    type: 'router',
    ip_address: '192.168.1.1',
    ssh_port: 22,
    username: 'admin',
    status: 'active',
    description: 'Test device description',
    location: 'Test Location',
    model: 'CSR1000v',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides
  };
}

/**
 * Create mock backup data
 */
export function createMockBackup(overrides = {}) {
  return {
    _id: 'backup-' + Math.random().toString(36).substr(2, 9),
    id: Math.floor(Math.random() * 1000),
    backup_name: 'Test Backup',
    device_id: 'device-123',
    device_name: 'Test Device',
    backup_type: 'manual',
    config_type: 'running-config',
    file_size: 1024,
    status: 'completed',
    is_restore_point: false,
    tags: [],
    created_at: new Date().toISOString(),
    ...overrides
  };
}

/**
 * Create mock configuration history data
 */
export function createMockConfiguration(overrides = {}) {
  return {
    _id: 'config-' + Math.random().toString(36).substr(2, 9),
    id: Math.floor(Math.random() * 1000),
    device_id: 'device-123',
    device_name: 'Test Device',
    prompt: 'Configure VLAN 10',
    generated_config: 'vlan 10\n  name TEST_VLAN',
    status: 'generated',
    generation_method: 'cli',
    execution_time: 1500,
    created_at: new Date().toISOString(),
    ...overrides
  };
}

/**
 * Wait for async operations
 */
export function waitFor(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Create mock API response
 */
export function createMockApiResponse(data, options = {}) {
  return {
    data,
    status: options.status || 200,
    statusText: options.statusText || 'OK',
    headers: options.headers || {},
    config: options.config || {}
  };
}

export { render };
