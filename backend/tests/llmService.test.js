/**
 * LLM Service Unit Tests
 * Tests for the Google Gemini LLM Service (@google/genai Interactions API)
 */
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

const { LLMService } = await import('../services/llmService.js');

describe('LLMService', () => {
  let llmService;

  beforeEach(() => {
    process.env.GEMINI_API_KEY = 'test-api-key';
    process.env.GEMINI_MODEL = 'gemini-4-hydrogen';
    process.env.GEMINI_THINKING_LEVEL = 'low';

    llmService = new LLMService();
    llmService.cache.clear();
    llmService.stats = {
      totalRequests: 0,
      cacheHits: 0,
      cacheMisses: 0,
      errors: 0,
      totalTokens: 0
    };
  });

  afterEach(() => {
    llmService?.shutdown();
    jest.clearAllMocks();
  });

  describe('constructor', () => {
    test('should initialize with Gemini configuration', () => {
      expect(llmService.provider).toBe('gemini');
      expect(llmService.model).toBe('gemini-4-hydrogen');
      expect(llmService.thinkingLevel).toBe('low');
      expect(llmService.timeout).toBe(120000);
      expect(llmService.cacheTTL).toBe(300000);
      expect(llmService.maxCacheSize).toBe(100);
    });

    test('should initialize empty cache', () => {
      expect(llmService.cache.size).toBe(0);
    });

    test('should initialize rate limiter', () => {
      expect(llmService.rateLimiter.maxRequests).toBe(30);
      expect(llmService.rateLimiter.windowMs).toBe(60000);
    });

    test('should initialize stats tracking', () => {
      expect(llmService.stats.totalRequests).toBe(0);
      expect(llmService.stats.cacheHits).toBe(0);
      expect(llmService.stats.errors).toBe(0);
    });
  });

  describe('_callChatCompletion (Gemini Interactions API)', () => {
    test('should pass system_instruction, input, store=false, and generation_config', async () => {
      const mockCreate = jest.fn().mockResolvedValue({
        output_text: 'hostname R1',
        usage: {
          total_input_tokens: 120,
          total_output_tokens: 15,
          total_tokens: 135,
        },
      });
      llmService.ai = { interactions: { create: mockCreate } };

      const result = await llmService._callChatCompletion(
        [
          { role: 'system', content: 'You are a Cisco expert.' },
          { role: 'user', content: 'Set hostname R1' },
        ],
        { max_output_tokens: 1024, thinking_level: 'low' }
      );

      expect(mockCreate).toHaveBeenCalledTimes(1);
      expect(mockCreate).toHaveBeenCalledWith(
        {
          model: 'gemini-4-hydrogen',
          system_instruction: 'You are a Cisco expert.',
          input: 'Set hostname R1',
          store: false,
          generation_config: {
            max_output_tokens: 1024,
            thinking_level: 'low',
          },
        },
        { retries: { strategy: 'none' } }
      );
      expect(result.choices[0].message.content).toBe('hostname R1');
      expect(result.usage.total_tokens).toBe(135);
      expect(result.provider).toBe('gemini');
      expect(result.fallbackUsed).toBe(false);
    });

    test('should automatically fall back to gemini-3.5-flash-lite on 503 high demand', async () => {
      const mockCreate = jest
        .fn()
        .mockRejectedValueOnce({
          status: 503,
          message: '503 gemini-4-hydrogen is currently experiencing high demand',
        })
        .mockResolvedValueOnce({
          output_text: 'hostname R1',
          usage: {
            total_input_tokens: 50,
            total_output_tokens: 10,
            total_tokens: 60,
          },
        });
      llmService.ai = { interactions: { create: mockCreate } };

      const result = await llmService._callChatCompletion([
        { role: 'user', content: 'Set hostname R1' },
      ]);

      expect(mockCreate).toHaveBeenCalledTimes(2);
      expect(mockCreate.mock.calls[0][0].model).toBe('gemini-4-hydrogen');
      expect(mockCreate.mock.calls[1][0].model).toBe('gemini-3.5-flash-lite');
      expect(result.model).toBe('gemini-3.5-flash-lite');
      expect(result.fallbackUsed).toBe(true);
    });

    test('getServiceStatus should return connected when fallback model succeeds', async () => {
      const mockCreate = jest
        .fn()
        .mockRejectedValueOnce({
          status: 503,
          message: 'service_unavailable',
        })
        .mockResolvedValueOnce({
          output_text: 'OK',
          usage: { total_input_tokens: 5, total_output_tokens: 1, total_tokens: 6 },
        });
      llmService.ai = { interactions: { create: mockCreate } };

      const status = await llmService.getServiceStatus();

      expect(status.status).toBe('connected');
      expect(status.primaryModel).toBe('gemini-4-hydrogen');
      expect(status.model).toBe('gemini-3.5-flash-lite');
      expect(status.fallbackUsed).toBe(true);
    });

    test('should throw clear error when API key is missing', async () => {
      llmService.apiKey = '';
      llmService.ai = null;

      await expect(
        llmService._callChatCompletion([{ role: 'user', content: 'test' }])
      ).rejects.toThrow(/GEMINI_API_KEY/);
    });
  });

  describe('_handleApiError', () => {
    test('should map 401/403 to invalid Gemini API key error', () => {
      const err = llmService._handleApiError({ status: 403, message: 'API_KEY_INVALID' });
      expect(err.message).toContain('GEMINI_API_KEY');
    });

    test('should map 429 to Free Tier rate limit error', () => {
      const err = llmService._handleApiError({ status: 429, message: 'RESOURCE_EXHAUSTED' });
      expect(err.message).toContain('rate limit');
    });
  });

  describe('_getCacheKey', () => {
    test('should generate consistent cache keys', () => {
      const key1 = llmService._getCacheKey('test prompt', 'router');
      const key2 = llmService._getCacheKey('test prompt', 'router');
      expect(key1).toBe(key2);
    });

    test('should generate different keys for different prompts', () => {
      const key1 = llmService._getCacheKey('prompt1', 'router');
      const key2 = llmService._getCacheKey('prompt2', 'router');
      expect(key1).not.toBe(key2);
    });

    test('should generate different keys for different device types', () => {
      const key1 = llmService._getCacheKey('test', 'router');
      const key2 = llmService._getCacheKey('test', 'switch');
      expect(key1).not.toBe(key2);
    });
  });

  describe('_setCache', () => {
    test('should store values in cache', () => {
      const key = 'test-key';
      const value = { config: 'test config' };

      llmService._setCache(key, value);

      expect(llmService.cache.size).toBe(1);
      expect(llmService.cache.has(key)).toBe(true);
    });

    test('should respect maxCacheSize limit', () => {
      for (let i = 0; i < llmService.maxCacheSize + 10; i++) {
        llmService._setCache(`key-${i}`, { value: i });
      }

      expect(llmService.cache.size).toBeLessThanOrEqual(llmService.maxCacheSize);
    });
  });

  describe('clearCache', () => {
    test('should clear all cached values', () => {
      llmService._setCache('key1', 'value1');
      llmService._setCache('key2', 'value2');

      expect(llmService.cache.size).toBe(2);

      llmService.clearCache();

      expect(llmService.cache.size).toBe(0);
    });
  });

  describe('getStats', () => {
    test('should return current statistics', () => {
      llmService.stats.totalRequests = 10;
      llmService.stats.cacheHits = 3;
      llmService.stats.cacheMisses = 7;

      const stats = llmService.getStats();

      expect(stats.totalRequests).toBe(10);
      expect(stats.cacheHits).toBe(3);
      expect(stats.cacheMisses).toBe(7);
      expect(stats.cacheHitRate).toContain('30');
    });

    test('should handle zero requests gracefully', () => {
      const stats = llmService.getStats();

      expect(stats.cacheHitRate).toContain('0');
    });
  });

  describe('_buildSystemMessage', () => {
    test('should include Cisco expert context', () => {
      const message = llmService._buildSystemMessage('configure vlan', 'switch');
      expect(message).toContain('Cisco');
    });
  });

  describe('_buildUserMessage', () => {
    test('should include user prompt', () => {
      const message = llmService._buildUserMessage('configure ospf', 'router', {});
      expect(message).toContain('ospf');
    });

    test('should include device type context', () => {
      const message = llmService._buildUserMessage('test', 'switch', {});
      expect(message.toLowerCase()).toContain('switch');
    });
  });

  describe('_cleanConfiguration', () => {
    test('should remove markdown code blocks', () => {
      const input = '```\ninterface Gi0/0\n```';
      const result = llmService._cleanConfiguration(input);
      expect(result).not.toContain('```');
    });

    test('should preserve valid Cisco commands', () => {
      const input = `interface GigabitEthernet0/0
  ip address 192.168.1.1 255.255.255.0
  no shutdown`;

      const result = llmService._cleanConfiguration(input);

      expect(result).toContain('interface GigabitEthernet0/0');
      expect(result).toContain('ip address');
      expect(result).toContain('no shutdown');
    });
  });

  describe('knowledge base', () => {
    test('should have knowledge base initialized', () => {
      expect(llmService.knowledgeBase).toBeDefined();
    });

    test('should have prompt templates defined', () => {
      expect(llmService.promptTemplates).toBeDefined();
      expect(llmService.promptTemplates.cisco_cli).toBeDefined();
    });
  });
});
