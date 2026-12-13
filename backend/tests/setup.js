// Test setup file
import { jest, afterAll, beforeAll } from '@jest/globals';

// Set test environment variables
process.env.NODE_ENV = 'test';
process.env.PORT = '3099';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://test-project.supabase.co';
process.env.SUPABASE_PUBLISHABLE_KEY =
  process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_test_key';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'sb_secret_test_key';
process.env.SUPABASE_JWKS_URL =
  process.env.SUPABASE_JWKS_URL || 'https://test-project.supabase.co/auth/v1/.well-known/jwks.json';
process.env.GEMINI_API_KEY = process.env.GEMINI_API_KEY || 'test-api-key';
process.env.GEMINI_FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.5-flash-lite';
process.env.DEVICE_ENCRYPTION_KEY =
  process.env.DEVICE_ENCRYPTION_KEY ||
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.ALLOWED_DEVICE_CIDRS = '';

// Global test timeout
jest.setTimeout(30000);

beforeAll(async () => {
  // Services will be imported by tests if needed
});

// Cleanup after all tests
afterAll(async () => {
  try {
    const sshModule = await import('../services/sshService.js');
    if (sshModule.default && typeof sshModule.default.shutdown === 'function') {
      sshModule.default.shutdown();
    }
  } catch {
    // Service not used in tests
  }

  try {
    const llmModule = await import('../services/llmService.js');
    if (llmModule.default && typeof llmModule.default.shutdown === 'function') {
      llmModule.default.shutdown();
    }
  } catch {
    // Service not used in tests
  }

  jest.clearAllMocks();
  jest.clearAllTimers();
});
