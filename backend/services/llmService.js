import { GoogleGenAI } from '@google/genai';

/**
 * LLM Service for Cisco Configuration Generation
 * Uses Google Gemini API (Free Tier supported) via @google/genai Interactions API.
 *
 * Features:
 * - Response caching for repeated prompts
 * - Rate limiting protection
 * - Comprehensive error handling
 */
export class LLMService {
  constructor() {
    // Configuration
    this.provider = 'gemini';
    this.apiKey = process.env.GEMINI_API_KEY || '';
    this.model = process.env.GEMINI_MODEL || 'gemini-4-hydrogen';
    this.fallbackModel = process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.5-flash-lite';
    this.thinkingLevel = process.env.GEMINI_THINKING_LEVEL || 'low';
    this.timeout = 120000; // 120 seconds
    this.uxDelayMs = Number(process.env.LLM_UX_DELAY_MS ?? 0);

    // Google GenAI client (lazy-created if key is configured later)
    this.ai = this._hasValidApiKey() ? new GoogleGenAI({ apiKey: this.apiKey }) : null;

    // Optimized parameters for Cisco configuration generation
    this.defaultParams = {
      max_output_tokens: 4096,
      thinking_level: this.thinkingLevel,
    };

    // Response cache with TTL (5 minutes default)
    this.cache = new Map();
    this.cacheTTL = 5 * 60 * 1000; // 5 minutes
    this.maxCacheSize = 100;

    // Rate limiting protection
    this.rateLimiter = {
      requests: [],
      maxRequests: 30,      // Max requests per minute
      windowMs: 60 * 1000   // 1 minute window
    };

    // Statistics tracking
    this.stats = {
      totalRequests: 0,
      cacheHits: 0,
      cacheMisses: 0,
      errors: 0,
      totalTokens: 0
    };

    // Knowledge base for enhanced context
    this.knowledgeBase = this._initializeKnowledgeBase();

    // In-memory prompt templates (can be strings or functions)
    this.promptTemplates = {
      cisco_cli: {
        system: (prompt, deviceType) => this._buildSystemMessage(prompt, deviceType),
        user: (prompt, deviceType, deviceContext) => this._buildUserMessage(prompt, deviceType, deviceContext)
      }
    };

    if (!this._hasValidApiKey()) {
      console.warn('âš ï¸ Gemini API key not configured! Please set GEMINI_API_KEY in backend/.env');
    } else {
      console.log(`ðŸ¤– LLM Provider: Google Gemini (${this.model}, thinking: ${this.thinkingLevel})`);
    }

    // Clean up expired cache entries periodically (unref so tests exit cleanly)
    this.cacheCleanupInterval = setInterval(() => this._cleanupCache(), 60000);
    this.cacheCleanupInterval.unref?.();
  }

  _hasValidApiKey() {
    return !!(this.apiKey && this.apiKey !== 'your_gemini_api_key_here');
  }

  _getClient() {
    if (!this._hasValidApiKey()) {
      throw new Error('Gemini API key not configured. Please set GEMINI_API_KEY in backend/.env');
    }
    if (!this.ai) {
      this.ai = new GoogleGenAI({ apiKey: this.apiKey });
    }
    return this.ai;
  }
  
  /**
   * Generate cache key from prompt and parameters
   */
  _getCacheKey(prompt, deviceType, configType = 'cli') {
    return `${configType}:${deviceType}:${prompt.toLowerCase().trim()}`;
  }
  
  /**
   * Get cached response if available and not expired
   */
  _getFromCache(cacheKey) {
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < this.cacheTTL) {
      this.stats.cacheHits++;
      console.log(`ðŸ“¦ Cache hit for: ${cacheKey.substring(0, 50)}...`);
      return cached.data;
    }
    if (cached) {
      this.cache.delete(cacheKey);
    }
    this.stats.cacheMisses++;
    return null;
  }
  
  /**
   * Store response in cache
   */
  _setCache(cacheKey, data) {
    // Limit cache size
    if (this.cache.size >= this.maxCacheSize) {
      const oldestKey = this.cache.keys().next().value;
      this.cache.delete(oldestKey);
    }
    this.cache.set(cacheKey, { data, timestamp: Date.now() });
  }
  
  /**
   * Clean up expired cache entries
   */
  _cleanupCache() {
    const now = Date.now();
    for (const [key, value] of this.cache.entries()) {
      if (now - value.timestamp > this.cacheTTL) {
        this.cache.delete(key);
      }
    }
  }
  
  /**
   * Check rate limit before making API request
   */
  _checkRateLimit() {
    const now = Date.now();
    // Remove requests outside the window
    this.rateLimiter.requests = this.rateLimiter.requests.filter(
      time => now - time < this.rateLimiter.windowMs
    );
    
    if (this.rateLimiter.requests.length >= this.rateLimiter.maxRequests) {
      const oldestRequest = this.rateLimiter.requests[0];
      const waitTime = Math.ceil((this.rateLimiter.windowMs - (now - oldestRequest)) / 1000);
      throw new Error(`Rate limit exceeded. Please wait ${waitTime} seconds before trying again.`);
    }
    
    this.rateLimiter.requests.push(now);
  }
  
  /**
   * Get service statistics
   */
  getStats() {
    return {
      ...this.stats,
      cacheSize: this.cache.size,
      cacheHitRate: this.stats.totalRequests > 0 
        ? ((this.stats.cacheHits / this.stats.totalRequests) * 100).toFixed(1) + '%'
        : '0%'
    };
  }
  
  /**
   * Clear all cached responses
   */
  clearCache() {
    this.cache.clear();
    console.log('ðŸ—‘ï¸ LLM response cache cleared');
  }

  /**
   * Get the effective model name for Gemini
   */
  getActiveModel() {
    return this.model;
  }

  /**
   * Detect transient model overload / 503 / Node 22 undici retry errors.
   */
  _isTransientUnavailableError(error) {
    const status = error?.status ?? error?.statusCode ?? error?.response?.status;
    if (status === 500 || status === 502 || status === 503) {
      return true;
    }
    const msg = error?.message || '';
    return /high demand|service_unavailable|unavailable|overloaded|unusable/i.test(msg);
  }

  _normalizeInteractionResponse(interaction, model, fallbackUsed = false) {
    const content = interaction?.output_text ?? '';
    const usage = {
      prompt_tokens: interaction?.usage?.total_input_tokens ?? 0,
      completion_tokens: interaction?.usage?.total_output_tokens ?? 0,
      total_tokens: interaction?.usage?.total_tokens ?? 0,
    };

    return {
      choices: [{ message: { content } }],
      usage,
      model,
      provider: 'gemini',
      fallbackUsed,
    };
  }

  /**
   * Unified Gemini Interactions API call.
   * Disables SDK internal retries to avoid Node 22 undici Request-body reuse crashes,
   * and falls back to GEMINI_FALLBACK_MODEL on transient 503 / high-demand errors.
   *
   * @param {Array<{role:string,content:string}>} messages - Chat messages
   * @param {Object} params - max_output_tokens, thinking_level, model, allowFallback, etc.
   * @returns {Object} Normalized response: { choices, usage, model, provider, fallbackUsed }
   */
  async _callChatCompletion(messages, params = {}) {
    const ai = this._getClient();
    const systemMsg = messages.find(m => m.role === 'system')?.content;
    const userText = messages
      .filter(m => m.role !== 'system')
      .map(m => m.content)
      .join('\n\n');

    const model = params.model || this.model;
    const request = {
      model,
      input: userText,
      store: false,
      generation_config: {
        max_output_tokens: params.max_output_tokens || params.max_tokens || this.defaultParams.max_output_tokens,
        thinking_level: params.thinking_level || this.defaultParams.thinking_level || 'low',
      },
    };
    if (systemMsg) {
      request.system_instruction = systemMsg;
    }

    const requestOptions = { retries: { strategy: 'none' } };

    try {
      const interaction = await ai.interactions.create(request, requestOptions);
      return this._normalizeInteractionResponse(interaction, model, false);
    } catch (error) {
      const canFallback =
        params.allowFallback !== false &&
        this.fallbackModel &&
        this.fallbackModel !== model &&
        this._isTransientUnavailableError(error);

      if (!canFallback) {
        throw error;
      }

      console.warn(
        `Gemini primary model "${model}" temporarily unavailable (${error.message}); falling back to "${this.fallbackModel}"`
      );
      const fallbackRequest = { ...request, model: this.fallbackModel };
      const fallbackInteraction = await ai.interactions.create(fallbackRequest, requestOptions);
      return this._normalizeInteractionResponse(fallbackInteraction, this.fallbackModel, true);
    }
  }

  /**
   * Generate a raw text completion from a simple prompt.
   * Used for translation and other simple text generation tasks.
   */
  async generateRawCompletion(prompt) {
    try {
      this._getClient();
      this._checkRateLimit();

      const messages = [{ role: 'user', content: prompt }];
      const params = { max_output_tokens: 2048, thinking_level: 'low' };

      const llmResponse = await this._callChatCompletion(messages, params);
      const result = llmResponse?.choices?.[0]?.message?.content?.trim();

      if (!result) {
        throw new Error('Empty response from Gemini');
      }

      return result;
    } catch (error) {
      console.error('Raw completion error:', error.message);
      throw this._handleApiError(error);
    }
  }

  /**
   * Generate backup name and description using Gemini based on deployed configuration.
   */
  async generateBackupMetadata(deployedConfig, deviceName, deviceType, originalPrompt = '') {
    try {
      if (!this._hasValidApiKey()) {
        console.warn('âš ï¸ Gemini API key not configured, using fallback backup metadata');
        return this._generateFallbackBackupMetadata(deviceName, originalPrompt);
      }

      this._checkRateLimit();

      const systemPrompt = `You are a network automation assistant. Analyze the deployed configuration and generate a concise backup name and description.

Rules:
1. backup_name: Maximum 50 characters, format: "Post-Deploy: [brief change summary]"
2. description: Maximum 200 characters, summarize what was configured
3. Be specific about the configuration changes (interfaces, VLANs, routing, ACLs, etc.)
4. Use technical but readable language
5. Return ONLY valid JSON, no markdown or extra text

Example output:
{"backup_name": "Post-Deploy: VLAN 100 & Trunk Config", "description": "Configured VLAN 100 for Sales department and trunk port on Gi0/1 with allowed VLANs 100,200"}`;

      const userPrompt = `Device: ${deviceName} (${deviceType})
${originalPrompt ? `Original Request: ${originalPrompt}\n` : ''}
Deployed Configuration:
${deployedConfig.substring(0, 1500)}${deployedConfig.length > 1500 ? '\n... (truncated)' : ''}

Generate backup_name and description as JSON:`;

      const messages = [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ];
      const params = { max_output_tokens: 2048, thinking_level: 'low' };

      const llmResponse = await this._callChatCompletion(messages, params);
      const result = llmResponse?.choices?.[0]?.message?.content?.trim();

      if (!result) {
        console.warn('âš ï¸ Empty Gemini response, using fallback backup metadata');
        return this._generateFallbackBackupMetadata(deviceName, originalPrompt);
      }

      try {
        let cleanResult = result;
        if (result.includes('```')) {
          cleanResult = result.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
        }

        const parsed = JSON.parse(cleanResult);
        const backup_name = (parsed.backup_name || '').substring(0, 100) ||
          `Post-Deploy: ${deviceName} - ${new Date().toISOString().split('T')[0]}`;
        const description = (parsed.description || '').substring(0, 500) ||
          'Auto-generated backup after configuration deployment';

        console.log(`âœ… Gemini generated backup metadata: ${backup_name}`);
        return { backup_name, description };
      } catch (parseError) {
        console.warn(`âš ï¸ Failed to parse Gemini response: ${parseError.message}`);
        console.warn(`Raw response: ${result.substring(0, 200)}`);
        return this._generateFallbackBackupMetadata(deviceName, originalPrompt);
      }
    } catch (error) {
      console.error('âŒ Error generating backup metadata:', error.message);
      return this._generateFallbackBackupMetadata(deviceName, originalPrompt);
    }
  }

  /**
   * Fallback backup metadata when LLM is not available
   */
  _generateFallbackBackupMetadata(deviceName, originalPrompt = '') {
    const timestamp = new Date().toISOString().split('T')[0];
    const shortPrompt = originalPrompt ? originalPrompt.substring(0, 30) : 'Config Change';
    
    return {
      backup_name: `Post-Deploy: ${deviceName} - ${timestamp}`,
      description: originalPrompt 
        ? `Auto backup after deployment: ${originalPrompt.substring(0, 150)}${originalPrompt.length > 150 ? '...' : ''}`
        : `Auto backup after configuration deployment on ${deviceName}`
    };
  }

  /**
   * Generate Cisco IOS configuration using Google Gemini.
   */
  async generateConfiguration(prompt, deviceType, deviceContext = {}, templateName = 'cisco_cli', useCache = true) {
    const startTime = Date.now();
    this.stats.totalRequests++;

    try {
      console.log(`ðŸš€ Generating config for ${deviceType}: "${prompt}"`);

      this._getClient();

      if (useCache) {
        const cacheKey = this._getCacheKey(prompt, deviceType, 'cli');
        const cachedResult = this._getFromCache(cacheKey);
        if (cachedResult) {
          return {
            ...cachedResult,
            fromCache: true,
            executionTime: Date.now() - startTime
          };
        }
      }

      this._checkRateLimit();

      let systemMessage;
      let userMessage;
      const built = this.buildFromTemplate(templateName, prompt, deviceType, deviceContext);
      if (built.success) {
        systemMessage = built.system;
        userMessage = built.user;
        console.log(`ðŸ§© Using prompt template: ${templateName}`);
      } else {
        systemMessage = this._buildSystemMessage(prompt, deviceType);
        userMessage = this._buildUserMessage(prompt, deviceType, deviceContext);
      }

      console.log(`ðŸ“ System message length: ${systemMessage.length} characters`);
      console.log(`ðŸ“ User message length: ${userMessage.length} characters`);
      console.log(`ðŸŽ¯ Using model: ${this.getActiveModel()} (${this.provider})`);

      const messages = [
        { role: 'system', content: systemMessage },
        { role: 'user', content: userMessage }
      ];

      let llmResponse;
      let retryCount = 0;
      const maxRetries = 2;

      while (retryCount <= maxRetries) {
        try {
          llmResponse = await this._callChatCompletion(messages, this.defaultParams);
          break;
        } catch (apiError) {
          const status = apiError?.status ?? apiError?.statusCode ?? apiError?.response?.status;
          if (status === 400 || status === 401 || status === 403) {
            throw this._handleApiError(apiError);
          }
          retryCount++;
          if (retryCount > maxRetries) {
            throw this._handleApiError(apiError);
          }
          console.log(`âš ï¸ Retry ${retryCount}/${maxRetries} after error: ${apiError.message}`);
          await new Promise(resolve => setTimeout(resolve, 1000 * retryCount));
        }
      }

      const rawConfig = llmResponse?.choices?.[0]?.message?.content?.trim();

      if (!rawConfig) {
        console.error(`âŒ Empty response from ${this.provider}`);
        throw new Error(`Empty response from ${this.getActiveModel()} - API may have issues`);
      }

      console.log(`ðŸ“¦ Raw response: ${rawConfig.length} chars`);
      console.log(`ðŸ“„ Raw output preview:\n${rawConfig.substring(0, 200)}...`);

      const cleanConfig = this._cleanConfiguration(rawConfig);

      if (!cleanConfig || cleanConfig.length < 5) {
        console.error(`âŒ Configuration too short after cleaning: ${cleanConfig.length} chars`);
        throw new Error('Generated configuration is too short or empty');
      }

      const ensuredConfig = this._ensureTrunkAllowed(cleanConfig, prompt);
      const deploymentConfig = this._createDeploymentVersion(ensuredConfig);
      const validation = this._validateConfiguration(ensuredConfig, deviceType);

      const executionTime = Date.now() - startTime;
      const tokensUsed = llmResponse?.usage?.total_tokens || 0;

      console.log(`âœ… Generated successfully (${executionTime}ms, ${tokensUsed} tokens)`);
      console.log(`âœ… Validation score: ${validation.score}/100`);

      const activeModel = llmResponse?.model || this.getActiveModel();
      const result = {
        success: true,
        configuration: deploymentConfig,
        displayConfig: ensuredConfig,
        deploymentConfig,
        model: activeModel,
        provider: this.provider,
        deviceType,
        method: 'gemini_interactions',
        executionTime,
        tokensUsed,
        validation,
        confidenceScore: validation.score,
        recommendations: validation.warnings.length > 0 ? validation.warnings : ['Configuration looks good'],
        fromCache: false
      };

      if (useCache) {
        const cacheKey = this._getCacheKey(prompt, deviceType, 'cli');
        this._setCache(cacheKey, result);
      }

      this.stats.totalTokens += tokensUsed;

      if (this.uxDelayMs > 0) {
        await new Promise(resolve => setTimeout(resolve, this.uxDelayMs));
      }

      return result;

    } catch (error) {
      const executionTime = Date.now() - startTime;
      this.stats.errors++;
      console.error('âŒ Generation failed:', error.message);

      const formatted = this._handleApiError(error);

      return {
        success: false,
        error: `Generation failed: ${formatted.message}`,
        configuration: null,
        executionTime,
        suggestions: [
          'Verify GEMINI_API_KEY in backend/.env is valid',
          'Free tier rate limits apply â€” wait a moment and try again if rate limited',
          'Simplify your prompt if it is too complex'
        ]
      };
    }
  }

  /**
   * Generate coordinated CLI configurations for multiple devices in a single Gemini call.
   */
  async generateMultiDeviceConfiguration(prompt, devices) {
    const startTime = Date.now();
    this.stats.totalRequests++;

    try {
      console.log(`ðŸš€ Multi-device generation for ${devices.length} devices: "${prompt}"`);

      this._getClient();
      this._checkRateLimit();

      // Build device list for the prompt
      const deviceList = devices.map((d, i) => {
        const model = d.model || 'Generic Cisco';
        return `${i + 1}. ${d.name} (${d.type} - ${model})`;
      }).join('\n');
      const deviceNames = devices.map(d => d.name);

      const relevantKnowledge = this._getRelevantKnowledge(prompt);

      // Pre-process prompt
      let processedPrompt = this._preprocessCIDR(prompt);
      processedPrompt = this._standardizeInterfaceNames(processedPrompt);

      const systemMessage = `You are a Cisco IOS command generator expert. Your job is to generate coordinated CLI configurations for MULTIPLE devices that work together as a network.

RELEVANT KNOWLEDGE:
${relevantKnowledge}

CRITICAL PROTOCOL-SPECIFIC RULES:
1. OSPF: Does NOT support "no auto-summary" command (OSPF is classless by default)
2. EIGRP: MUST include "no auto-summary" for modern VLSM networks
3. RIP: Use "version 2" with "no auto-summary" for classless operation
4. BGP: Does not use auto-summary command

MULTI-DEVICE COORDINATION RULES:
1. Each device MUST get its own UNIQUE configuration appropriate for its role
2. IP ADDRESSING â€” CRITICAL:
   - For /30 subnets: The .0 is the NETWORK address and .3 is BROADCAST â€” NEVER use them as host IPs. Use .1 and .2 only.
   - For /31 subnets (point-to-point RFC 3021): Use .1 and .0 â€” assign .1 to the FIRST device and .0 to the SECOND device.
   - For /24 subnets: .0 is NETWORK, .255 is BROADCAST â€” start host IPs from .1
   - NEVER assign a network address (.0 for /24, /30) or broadcast address as a host IP
   - Example: For 192.168.1.0/30, valid host IPs are 192.168.1.1 and 192.168.1.2
   - Example: For 10.0.0.0/31, valid host IPs are 10.0.0.0 and 10.0.0.1 (both usable per RFC 3021, but prefer .1 for first device)
3. Ensure routing neighbor relationships match (OSPF areas, EIGRP AS, BGP neighbors)
4. Interface descriptions MUST reference the peer device name (e.g., "Link to R2")
5. All devices must have consistent and compatible settings

OUTPUT FORMAT:
- Separate each device's config with a line: === DEVICE: <device_name> ===
- Generate ONLY configuration commands (no "configure terminal", no "end", no "exit")
- Use proper indentation (single space before sub-commands)
- NO explanations, NO comments, NO markdown, NO code blocks
- Each device section starts with === DEVICE: <name> === on its own line

EXAMPLE for 2 routers connecting via GigabitEthernet0/0 on 10.0.0.0/30:

=== DEVICE: R1 ===
interface GigabitEthernet0/0
 ip address 10.0.0.1 255.255.255.252
 description Link to R2
 no shutdown
=== DEVICE: R2 ===
interface GigabitEthernet0/0
 ip address 10.0.0.2 255.255.255.252
 description Link to R1
 no shutdown`;

      const userMessage = `Devices in this network:
${deviceList}

Configuration Request: ${processedPrompt}

Generate coordinated Cisco IOS commands for ALL ${devices.length} devices. Use === DEVICE: <name> === to separate each device's config:`;

      console.log(`ðŸ“ Multi-device system message: ${systemMessage.length} chars`);
      console.log(`ðŸ“ Multi-device user message: ${userMessage.length} chars`);

      const messages = [
        { role: 'system', content: systemMessage },
        { role: 'user', content: userMessage }
      ];

      // Call Gemini with retry
      let llmResponse;
      let retryCount = 0;
      const maxRetries = 2;

      while (retryCount <= maxRetries) {
        try {
          llmResponse = await this._callChatCompletion(messages, {
            ...this.defaultParams,
            max_output_tokens: Math.min(4096 * devices.length, 16384),
            thinking_level: this.thinkingLevel,
          });
          break;
        } catch (apiError) {
          const status = apiError?.status ?? apiError?.statusCode ?? apiError?.response?.status;
          if (status === 400 || status === 401 || status === 403) {
            throw this._handleApiError(apiError);
          }
          retryCount++;
          if (retryCount > maxRetries) throw this._handleApiError(apiError);
          console.log(`âš ï¸ Retry ${retryCount}/${maxRetries}: ${apiError.message}`);
          await new Promise(resolve => setTimeout(resolve, 1000 * retryCount));
        }
      }

      const rawResponse = llmResponse?.choices?.[0]?.message?.content?.trim();
      if (!rawResponse) throw new Error('Empty response from Gemini');

      console.log(`ðŸ“¦ Multi-device raw response: ${rawResponse.length} chars`);
      console.log(`ðŸ“„ Preview:\n${rawResponse.substring(0, 400)}...`);

      // Parse per-device configs from the response
      const configs = this._parseMultiDeviceResponse(rawResponse, deviceNames);

      const executionTime = Date.now() - startTime;
      const tokensUsed = llmResponse?.usage?.total_tokens || 0;
      this.stats.totalTokens += tokensUsed;

      console.log(`âœ… Multi-device generation complete (${executionTime}ms, ${tokensUsed} tokens)`);

      // Process each device's config (clean, validate, create deployment version)
      const processedConfigs = {};
      for (const device of devices) {
        const rawConfig = configs[device.name];
        if (!rawConfig) {
          processedConfigs[device.name] = {
            success: false,
            error: `No configuration found for ${device.name} in LLM response`
          };
          continue;
        }

        const cleanConfig = this._cleanConfiguration(rawConfig);
        if (!cleanConfig || cleanConfig.length < 5) {
          processedConfigs[device.name] = {
            success: false,
            error: `Configuration too short for ${device.name}`
          };
          continue;
        }

        const ensuredConfig = this._ensureTrunkAllowed(cleanConfig, prompt);
        const deploymentConfig = this._createDeploymentVersion(ensuredConfig);
        const validation = this._validateConfiguration(ensuredConfig, device.type);

        processedConfigs[device.name] = {
          success: true,
          configuration: deploymentConfig,
          displayConfig: ensuredConfig,
          deploymentConfig,
          model: llmResponse?.model || this.getActiveModel(),
          provider: this.provider,
          deviceType: device.type,
          executionTime,
          tokensUsed: Math.round(tokensUsed / devices.length),
          validation,
          confidenceScore: validation.score,
          recommendations: validation.warnings.length > 0 ? validation.warnings : ['Configuration looks good'],
          fromCache: false
        };
      }

      if (this.uxDelayMs > 0) {
        await new Promise(resolve => setTimeout(resolve, this.uxDelayMs));
      }

      return { success: true, configs: processedConfigs };

    } catch (error) {
      this.stats.errors++;
      console.error('âŒ Multi-device generation failed:', error.message);

      const formatted = this._handleApiError(error);

      return {
        success: false,
        error: `Multi-device generation failed: ${formatted.message}`,
        configs: {}
      };
    }
  }

  /**
   * Parse a multi-device LLM response into per-device config strings.
   * Supports delimiter: === DEVICE: <name> ===
   */
  _parseMultiDeviceResponse(rawResponse, deviceNames) {
    const configs = {};

    // 1. Clean markdown code blocks if the LLM wrapped the whole response
    let cleanResponse = rawResponse.replace(/^```.*?[\r\n]/gm, '').replace(/```[\r\n]*$/gm, '');

    const assignConfigs = (p) => {
      if (p.length >= 3) {
        for (let i = 1; i < p.length; i += 2) {
          const name = p[i].trim();
          const config = (p[i + 1] || '').trim();
          
          // Match to known device name (case-insensitive)
          const matchedDevice = deviceNames.find(d => d.toLowerCase() === name.toLowerCase());
          if (matchedDevice && !configs[matchedDevice]) {
            configs[matchedDevice] = config;
          } else {
            // Try partial match
            const partial = deviceNames.find(d => name.toLowerCase().includes(d.toLowerCase()) || d.toLowerCase().includes(name.toLowerCase()));
            if (partial && !configs[partial]) {
              configs[partial] = config;
            }
          }
        }
      }
    };

    // 2. Try the primary delimiter === DEVICE: <name> ===
    const primaryDelimiter = /^={3,}\s*DEVICE:\s*(.+?)\s*={3,}\s*$/gmi;
    assignConfigs(cleanResponse.split(primaryDelimiter));

    // 3. Fallback: try --- DEVICE: name --- or similar patterns
    if (Object.keys(configs).length < deviceNames.length) {
      const altDelimiter = /^-{3,}\s*DEVICE:\s*(.+?)\s*-{3,}\s*$/gmi;
      assignConfigs(cleanResponse.split(altDelimiter));
    }

    // 4. Last fallback: try to find device names as headers in the text
    if (Object.keys(configs).length < deviceNames.length) {
      const markers = [];
      const escapes = deviceNames.map(d => d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      const deviceNamesRegex = escapes.join('|');
      
      const anyDevicePattern = new RegExp(`(?:^!\\s*(${deviceNamesRegex})\\s*$|^!\\s*---\\s*(${deviceNamesRegex})\\s*---\\s*$|^hostname\\s+(${deviceNamesRegex})\\s*$)`, 'gmi');
      
      let match;
      while ((match = anyDevicePattern.exec(cleanResponse)) !== null) {
        const name = match[1] || match[2] || match[3];
        if (name) {
          markers.push({ name: name, startIdx: match.index + match[0].length, fullMatchIndex: match.index });
        }
      }

      if (markers.length > 0) {
        for (let i = 0; i < markers.length; i++) {
          const current = markers[i];
          const next = markers[i + 1];
          const endIdx = next ? next.fullMatchIndex : cleanResponse.length;
          const configBody = cleanResponse.substring(current.startIdx, endIdx).trim();

          const matchedDevice = deviceNames.find(d => d.toLowerCase() === current.name.toLowerCase());
          if (matchedDevice && !configs[matchedDevice]) {
            configs[matchedDevice] = configBody;
          }
        }
      }
    }

    console.log(`ðŸ“Š Parsed configs for ${Object.keys(configs).length}/${deviceNames.length} devices: [${Object.keys(configs).join(', ')}]`);
    return configs;
  }
  
  /**
   * Handle Gemini API errors with clear user-facing messages
   */
  _handleApiError(error) {
    const status = error?.status ?? error?.statusCode ?? error?.response?.status;
    const msg = error?.message || '';

    if (status === 401 || status === 403 || msg.includes('API_KEY_INVALID') || msg.includes('API key not valid')) {
      return new Error('Invalid Gemini API key. Please verify GEMINI_API_KEY in backend/.env');
    } else if (status === 429 || msg.includes('RESOURCE_EXHAUSTED')) {
      return new Error('Gemini API rate limit reached (Free Tier). Please wait a moment and try again.');
    } else if (this._isTransientUnavailableError(error)) {
      return new Error('Gemini API service temporarily unavailable. Please try again later.');
    } else if (status === 400) {
      return new Error(`Invalid request to Gemini API: ${msg || 'Check prompt or model name'}`);
    } else if (error?.code === 'ECONNREFUSED' || error?.code === 'ENOTFOUND' || msg.includes('fetch failed')) {
      return new Error('Cannot connect to Gemini API. Check your internet connection.');
    } else if (error?.code === 'ETIMEDOUT' || msg.toLowerCase().includes('timeout')) {
      return new Error('Request timed out. The Gemini model may be busy.');
    }

    return error instanceof Error ? error : new Error(String(error));
  }

  /**
   * Initialize comprehensive Cisco knowledge base
   */
  _initializeKnowledgeBase() {
    return {
      routing: {
        ospf: {
          context: "OSPF (Open Shortest Path First) is a hierarchical link-state routing protocol that uses areas to scale large networks efficiently",
          syntax: [
            "router ospf [process-id]",
            "network [ip-address] [wildcard-mask] area [area-id]",
            "area [area-id] authentication [message-digest]",
            "area [area-id] stub [no-summary]",
            "area [area-id] nssa [default-information-originate]",
            "area [area-id] virtual-link [router-id]",
            "default-information originate [always] [metric [value]]",
            "redistribute [protocol] [metric [value]] [subnets]",
            "passive-interface [interface]",
            "auto-cost reference-bandwidth [value]",
            "router-id [ip-address]",
            "area [area-id] range [ip-address] [mask] [advertise|not-advertise]"
          ],
          examples: [
            "router ospf 1",
            "router-id 1.1.1.1",
            "network 192.168.1.0 0.0.0.255 area 0",
            "network 10.0.0.0 0.255.255.255 area 1",
            "area 1 stub no-summary",
            "area 2 nssa default-information-originate",
            "area 0 authentication message-digest",
            "default-information originate always metric 100",
            "redistribute static subnets",
            "passive-interface loopback0",
            "auto-cost reference-bandwidth 10000"
          ],
          bestPractices: [
            "Always configure router-id manually for stability",
            "Use area 0 as backbone - all areas must connect to area 0",
            "Always use wildcard masks, not subnet masks",
            "Enable authentication (preferably MD5) for security",
            "Use stub areas to reduce LSA flooding",
            "Configure passive-interface on LAN segments",
            "Adjust reference bandwidth for modern interfaces",
            "Use area summarization to reduce routing table size",
            "Place ABRs and ASBRs in area 0 when possible"
          ],
          areaTypes: [
            "Backbone Area (Area 0): Core area, all other areas connect here",
            "Standard Area: Normal OSPF area with all LSA types",
            "Stub Area: Blocks external LSAs (Type 5), reduces memory usage",
            "Totally Stub Area: Blocks external and summary LSAs (Type 3,4,5)",
            "NSSA: Not-So-Stubby Area, allows limited external route injection",
            "Totally NSSA: Combines NSSA with totally stub characteristics"
          ],
          lsaTypes: [
            "Type 1 (Router LSA): Describes router's links within area",
            "Type 2 (Network LSA): Generated by DR for multi-access networks",
            "Type 3 (Summary LSA): Inter-area routes from ABR",
            "Type 4 (ASBR Summary): Location of ASBR in other areas",
            "Type 5 (External LSA): External routes from ASBR",
            "Type 7 (NSSA External): External routes within NSSA area"
          ]
        },
        eigrp: {
          context: "EIGRP (Enhanced Interior Gateway Routing Protocol) is Cisco's advanced distance vector protocol using DUAL algorithm for loop-free topology",
          syntax: [
            "router eigrp [autonomous-system]",
            "network [ip-address] [wildcard-mask]",
            "no auto-summary",
            "eigrp router-id [ip-address]",
            "eigrp stub [connected] [summary] [redistributed] [receive-only]",
            "metric weights [tos] [k1] [k2] [k3] [k4] [k5]",
            "variance [multiplier]",
            "maximum-paths [paths]",
            "redistribute [protocol] [metric [bandwidth] [delay] [reliability] [load] [mtu]]",
            "passive-interface [interface]",
            "bandwidth [kbps]",
            "delay [tens-of-microseconds]",
            "ip hello-interval eigrp [as] [seconds]",
            "ip hold-time eigrp [as] [seconds]",
            "ip summary-address eigrp [as] [network] [mask]"
          ],
          examples: [
            "router eigrp 100",
            "eigrp router-id 2.2.2.2",
            "network 10.0.0.0 0.255.255.255",
            "network 192.168.1.0 0.0.0.255",
            "no auto-summary",
            "eigrp stub connected summary",
            "variance 2",
            "maximum-paths 4",
            "redistribute static metric 1544 2000 255 1 1500",
            "passive-interface gi0/0",
            "ip summary-address eigrp 100 192.168.0.0 255.255.0.0"
          ],
          bestPractices: [
            "Always disable auto-summary for VLSM networks",
            "Use consistent AS numbers across the network",
            "Configure router-id manually for stability",
            "Use EIGRP stub on spoke routers to reduce queries",
            "Implement manual summarization at network boundaries",
            "Tune hello/hold timers for fast convergence",
            "Use variance for unequal-cost load balancing",
            "Configure passive-interface on LAN segments",
            "Use authentication for security in production"
          ],
          metrics: [
            "Bandwidth: Interface bandwidth in Kbps (K1 weight)",
            "Delay: Interface delay in tens of microseconds (K3 weight)",
            "Reliability: Interface reliability 0-255 (K5 weight)",
            "Load: Interface load 0-255 (K4 weight)",
            "MTU: Maximum Transmission Unit (not used in metric by default)"
          ],
          stubTypes: [
            "Connected: Advertise connected routes only",
            "Summary: Advertise summary routes only", 
            "Redistributed: Advertise redistributed routes only",
            "Receive-only: Don't advertise any routes, only receive"
          ]
        },
        bgp: {
          context: "BGP (Border Gateway Protocol) is the path vector exterior gateway protocol for inter-AS routing, using path attributes for policy-based routing decisions",
          syntax: [
            "router bgp [as-number]",
            "bgp router-id [ip-address]",
            "neighbor [ip-address] remote-as [as-number]",
            "neighbor [ip-address] update-source [interface]",
            "neighbor [ip-address] next-hop-self",
            "neighbor [ip-address] route-reflector-client",
            "neighbor [ip-address] send-community [both|extended|standard]",
            "neighbor [ip-address] soft-reconfiguration inbound",
            "neighbor [ip-address] prefix-list [name] [in|out]",
            "neighbor [ip-address] route-map [name] [in|out]",
            "network [network] mask [subnet-mask]",
            "aggregate-address [network] [mask] [summary-only]",
            "redistribute [protocol] [route-map [name]]",
            "bgp log-neighbor-changes",
            "bgp confederation identifier [as-number]",
            "bgp confederation peers [as-number-list]"
          ],
          examples: [
            "router bgp 65001",
            "bgp router-id 3.3.3.3",
            "bgp log-neighbor-changes",
            "neighbor 10.1.1.2 remote-as 65002",
            "neighbor 10.1.1.2 update-source loopback0",
            "neighbor 192.168.1.1 remote-as 65001",
            "neighbor 192.168.1.1 next-hop-self",
            "neighbor 192.168.1.1 route-reflector-client",
            "network 172.16.0.0 mask 255.255.0.0",
            "aggregate-address 10.0.0.0 255.0.0.0 summary-only",
            "redistribute ospf 1 route-map OSPF-TO-BGP"
          ],
          bestPractices: [
            "Always configure router-id manually",
            "Use loopback interfaces for iBGP peering",
            "Configure next-hop-self for iBGP peers",
            "Use route reflectors to reduce iBGP mesh",
            "Implement prefix-lists and route-maps for filtering",
            "Enable soft reconfiguration for policy changes",
            "Use communities for traffic engineering",
            "Configure authentication for security",
            "Monitor BGP table size and memory usage"
          ],
          pathAttributes: [
            "AS_PATH: List of AS numbers the route has traversed",
            "NEXT_HOP: IP address of next hop router",
            "LOCAL_PREF: Local preference for iBGP (higher preferred)",
            "MED: Multi-Exit Discriminator for inbound traffic control",
            "ORIGIN: How route was injected (IGP, EGP, Incomplete)",
            "COMMUNITY: Optional transitive attribute for policy",
            "WEIGHT: Cisco proprietary, highest weight preferred"
          ],
          peerTypes: [
            "eBGP: External BGP between different autonomous systems",
            "iBGP: Internal BGP within same autonomous system",
            "Route Reflector: Reduces iBGP full mesh requirement",
            "Confederation: Divides AS into sub-AS for scalability"
          ]
        },
        rip: {
          context: "RIP (Routing Information Protocol) is a simple distance vector protocol with 15-hop limit, suitable for small networks",
          syntax: [
            "router rip",
            "version 2",
            "network [network-address]",
            "no auto-summary",
            "passive-interface [interface]",
            "redistribute [protocol] [metric [hops]]",
            "default-information originate",
            "maximum-paths [paths]",
            "timers basic [update] [invalid] [holddown] [flush]",
            "distance [distance] [source-network] [wildcard]"
          ],
          examples: [
            "router rip",
            "version 2",
            "network 192.168.1.0",
            "network 10.0.0.0",
            "no auto-summary",
            "passive-interface gi0/0",
            "redistribute static metric 5",
            "default-information originate",
            "timers basic 30 180 180 240"
          ],
          bestPractices: [
            "Always use RIP version 2 for VLSM support",
            "Disable auto-summary for modern networks",
            "Use passive-interface on LAN segments",
            "Limit to small networks (max 15 hops)",
            "Consider OSPF or EIGRP for larger networks",
            "Use authentication where supported"
          ],
          limitations: [
            "Maximum hop count of 15 (16 is unreachable)",
            "Slow convergence compared to modern protocols",
            "No support for VLSM in version 1",
            "Periodic updates every 30 seconds",
            "Count-to-infinity problem"
          ]
        },
        isis: {
          context: "ISIS (Intermediate System to Intermediate System) is a link-state routing protocol similar to OSPF but with different addressing scheme",
          syntax: [
            "router isis [tag]",
            "net [network-entity-title]",
            "is-type [level-1|level-1-2|level-2-only]",
            "area-password [password]",
            "domain-password [password]",
            "redistribute [protocol] [level-1|level-2] [metric [value]]",
            "summary-address [address] [mask] [level-1|level-2]",
            "ip router isis [tag]",
            "isis circuit-type [level-1|level-1-2|level-2-only]",
            "isis metric [metric] [level-1|level-2]",
            "isis hello-interval [seconds] [level-1|level-2]",
            "isis hello-multiplier [multiplier] [level-1|level-2]"
          ],
          examples: [
            "router isis CORE",
            "net 49.0001.1921.6800.1001.00",
            "is-type level-2-only",
            "area-password cisco123",
            "redistribute ospf 1 level-2 metric 20",
            "summary-address 192.168.0.0 255.255.0.0 level-2",
            "interface gi0/1",
            "ip router isis CORE",
            "isis circuit-type level-2-only",
            "isis metric 10"
          ],
          bestPractices: [
            "Use meaningful process tags",
            "Configure NET address carefully (Area.SystemID.SEL)",
            "Use level-2-only for backbone routers",
            "Use level-1 for stub areas",
            "Configure authentication for security",
            "Use summary addresses to reduce LSP flooding",
            "Tune hello intervals for fast convergence"
          ],
          levels: [
            "Level-1: Routing within area (like OSPF intra-area)",
            "Level-2: Routing between areas (like OSPF inter-area)",
            "Level-1-2: Router participates in both levels"
          ],
          addressing: [
            "NET Format: AFI.Area-ID.System-ID.SEL",
            "AFI: Authority and Format Identifier (49 for private)",
            "Area-ID: Variable length area identifier",
            "System-ID: 6-byte unique system identifier",
            "SEL: Selector byte (always 00 for router)"
          ]
        },
        static: {
          context: "Static routing provides manual route configuration with full administrative control",
          syntax: [
            "ip route [destination] [mask] [next-hop|interface] [distance]",
            "ip route [destination] [mask] [interface] [next-hop] [distance]",
            "ip route [destination] [mask] null0 [distance]",
            "ip route 0.0.0.0 0.0.0.0 [next-hop|interface] [distance]",
            "ipv6 route [destination/prefix-length] [next-hop|interface] [distance]",
            "ip route [destination] [mask] [next-hop] track [object-number]"
          ],
          examples: [
            "ip route 192.168.2.0 255.255.255.0 10.1.1.2",
            "ip route 172.16.0.0 255.255.0.0 gi0/1 10.1.1.2",
            "ip route 10.10.10.0 255.255.255.0 null0 200",
            "ip route 0.0.0.0 0.0.0.0 192.168.1.1 1",
            "ip route 203.0.113.0 255.255.255.0 10.1.1.2 track 1",
            "ipv6 route 2001:db8:2::/64 2001:db8:1::2"
          ],
          bestPractices: [
            "Use administrative distance to control route preference",
            "Configure default routes for internet connectivity",
            "Use null routes for blackhole routing",
            "Implement route tracking for redundancy",
            "Document all static routes for maintenance",
            "Use floating static routes as backup"
          ],
          routeTypes: [
            "Standard Static: Basic static route to destination",
            "Default Route: 0.0.0.0/0 for internet access",
            "Host Route: /32 route to specific host",
            "Null Route: Route to null0 for blackholing",
            "Floating Static: High AD backup route",
            "Recursive Route: Next-hop resolved through routing table"
          ]
        }
      },
      switching: {
        vlan: {
          context: "VLANs (Virtual LANs) logically segment broadcast domains within a physical switch infrastructure, providing network isolation and improved security",
          syntax: [
            "vlan [vlan-id]",
            "name [vlan-name]",
            "switchport mode access",
            "switchport access vlan [vlan-id]",
            "switchport mode trunk",
            "switchport trunk allowed vlan [vlan-list]",
            "switchport trunk native vlan [vlan-id]",
            "switchport trunk encapsulation [dot1q|isl]",
            "switchport nonegotiate",
            "vlan database",
            "vtp mode [server|client|transparent|off]",
            "vtp domain [domain-name]",
            "vtp password [password]"
          ],
          examples: [
            "vlan 10",
            "name SALES_DEPT",
            "state active",
            "vlan 20",
            "name ENGINEERING",
            "interface gi0/1",
            "switchport mode access",
            "switchport access vlan 10",
            "interface gi0/24",
            "switchport mode trunk",
            "switchport trunk allowed vlan 10,20,30",
            "switchport trunk native vlan 99",
            "switchport nonegotiate"
          ],
          bestPractices: [
            "Use meaningful VLAN names for easy identification",
            "Change native VLAN from default (VLAN 1) for security",
            "Use VLAN 1 only for management if necessary",
            "Document VLAN assignments and purposes",
            "Use trunk ports only between switches",
            "Prune unused VLANs from trunk links",
            "Use VTP transparent mode or disable VTP",
            "Assign unused ports to unused VLAN",
            "Use consistent VLAN numbering scheme"
          ],
          trunkingProtocols: [
            "802.1Q: Industry standard VLAN tagging protocol",
            "ISL: Cisco proprietary trunking (legacy)",
            "DTP: Dynamic Trunking Protocol for auto-negotiation"
          ],
          vtpModes: [
            "Server: Creates, modifies, deletes VLANs and propagates changes",
            "Client: Receives VLAN information, cannot modify VLANs",
            "Transparent: Forwards VTP advertisements but maintains own database",
            "Off: Disables VTP completely (recommended for modern networks)"
          ],
          securityBestPractices: [
            "Change native VLAN to unused VLAN (not VLAN 1)",
            "Disable unused ports and assign to unused VLAN",
            "Use VLAN ACLs (VACLs) for intra-VLAN filtering",
            "Implement private VLANs for additional isolation",
            "Enable BPDU Guard on access ports",
            "Disable CDP/LLDP on edge ports if not needed"
          ]
        },
        interVlanRouting: {
          context: "Inter-VLAN routing enables communication between different VLANs using Layer 3 routing functionality",
          syntax: [
            "interface vlan [vlan-id]",
            "ip address [ip-address] [subnet-mask]",
            "no shutdown",
            "ip routing",
            "interface [interface].[subinterface]",
            "encapsulation dot1Q [vlan-id] [native]",
            "ip helper-address [ip-address]",
            "standby [group] ip [virtual-ip]",
            "standby [group] priority [priority]",
            "standby [group] preempt"
          ],
          examples: [
            "ip routing",
            "interface vlan 10",
            "ip address 192.168.10.1 255.255.255.0",
            "description SALES_GATEWAY",
            "no shutdown",
            "interface vlan 20", 
            "ip address 192.168.20.1 255.255.255.0",
            "description ENGINEERING_GATEWAY",
            "no shutdown",
            "interface gi0/1.10",
            "encapsulation dot1Q 10",
            "ip address 192.168.10.1 255.255.255.0"
          ],
          methods: [
            "SVI (Switched Virtual Interface): Layer 3 interface on switch",
            "Router-on-a-Stick: External router with subinterfaces",
            "Layer 3 Switch: Dedicated Layer 3 switching hardware",
            "Routed Ports: Physical ports configured as Layer 3"
          ],
          bestPractices: [
            "Use Layer 3 switches for better performance",
            "Configure HSRP/VRRP for gateway redundancy",
            "Implement proper IP addressing scheme",
            "Use DHCP relay agents for centralized DHCP",
            "Apply ACLs between VLANs for security",
            "Monitor inter-VLAN traffic patterns"
          ]
        },
        stp: {
          context: "STP (Spanning Tree Protocol) prevents loops in switched networks",
          syntax: [
            "spanning-tree mode rapid-pvst",
            "spanning-tree vlan [vlan-id] priority [priority]",
            "spanning-tree portfast",
            "spanning-tree bpduguard enable"
          ],
          examples: [
            "spanning-tree mode rapid-pvst",
            "spanning-tree vlan 1 priority 4096",
            "spanning-tree portfast"
          ]
        },
        etherchannel: {
          context: "EtherChannel bundles multiple physical links into one logical link",
          syntax: [
            "channel-group [number] mode active",
            "channel-group [number] mode passive",
            "interface port-channel [number]",
            "switchport mode trunk"
          ],
          examples: [
            "channel-group 1 mode active",
            "interface port-channel 1",
            "switchport mode trunk"
          ]
        }
      },
      interfaces: {
        naming: {
          context: "Cisco interface naming conventions use both full names and standardized short names for efficient configuration",
          shortNames: {
            "Ethernet": ["Eth", "E"],
            "FastEthernet": ["Fa", "FastEth"],
            "GigabitEthernet": ["Gi", "GigE", "Gig"],
            "TenGigabitEthernet": ["Te", "TenGig", "TG"],
            "TwentyFiveGigabitEthernet": ["TF", "TwentyFiveGig"],
            "FortyGigabitEthernet": ["Fo", "FortyGig"],
            "FiftyGigabitEthernet": ["Fi", "FiftyGig"],
            "HundredGigabitEthernet": ["Hu", "HundredGig"],
            "TwoHundredGigabitEthernet": ["TH", "TwoHundredGig"],
            "FourHundredGigabitEthernet": ["F", "FourHundredGig"],
            "Serial": ["Se", "Ser"],
            "Loopback": ["Lo", "Loop"],
            "Null": ["Nu", "Null0"],
            "Management": ["Mg", "Mgmt"],
            "Port-channel": ["Po", "PC"],
            "Bundle-Ether": ["BE"],
            "Bundle-POS": ["BP"],
            "Tunnel": ["Tu", "Tun"],
            "BRI": ["BRI"],
            "Vlan": ["Vl"]
          },
          syntax: [
            "interface [type][slot/port]",
            "interface [type][slot/port/subport]",
            "interface [type][number]",
            "interface [short-name][slot/port]"
          ],
          examples: [
            "interface GigabitEthernet0/1 (same as: interface Gi0/1)",
            "interface FastEthernet0/24 (same as: interface Fa0/24)",
            "interface TenGigabitEthernet1/0/1 (same as: interface Te1/0/1)",
            "interface Serial0/0/0 (same as: interface Se0/0/0)",
            "interface Loopback0 (same as: interface Lo0)",
            "interface Port-channel1 (same as: interface Po1)"
          ],
          bestPractices: [
            "Use short names for faster configuration",
            "Consistent naming across network devices",
            "Use descriptive descriptions for interfaces",
            "Follow slot/port numbering conventions",
            "Use logical interface numbering for virtual interfaces"
          ]
        },
        ethernet: {
          context: "Ethernet interfaces are physical network connections with various speeds and capabilities",
          types: {
            "Ethernet": "10 Mbps legacy Ethernet (rarely used)",
            "FastEthernet": "100 Mbps Ethernet for access ports",
            "GigabitEthernet": "1 Gbps Ethernet, most common interface type",
            "TenGigabitEthernet": "10 Gbps Ethernet for high-speed connections",
            "TwentyFiveGigabitEthernet": "25 Gbps Ethernet for modern data centers",
            "FortyGigabitEthernet": "40 Gbps Ethernet for backbone connections",
            "FiftyGigabitEthernet": "50 Gbps Ethernet for high-density applications",
            "HundredGigabitEthernet": "100 Gbps Ethernet for core networks",
            "TwoHundredGigabitEthernet": "200 Gbps Ethernet for ultra-high-speed",
            "FourHundredGigabitEthernet": "400 Gbps Ethernet for next-gen networks"
          },
          syntax: [
            "interface [ethernet-type][slot/port]",
            "ip address [ip] [mask]",
            "no shutdown",
            "description [text]",
            "duplex [auto|full|half]",
            "speed [auto|10|100|1000|10000]",
            "switchport mode [access|trunk]",
            "switchport access vlan [vlan-id]",
            "channel-group [number] mode [active|passive|on]"
          ],
          examples: [
            "interface Gi0/1",
            "description CONNECTION_TO_SERVER",
            "ip address 192.168.1.1 255.255.255.0",
            "duplex full",
            "speed 1000",
            "no shutdown",
            "interface Fa0/24",
            "switchport mode access",
            "switchport access vlan 10"
          ],
          bestPractices: [
            "Always use 'no shutdown' to enable interfaces",
            "Set meaningful descriptions for all interfaces",
            "Use auto-negotiation when possible",
            "Configure speed/duplex manually only when needed",
            "Use appropriate interface type for bandwidth requirements"
          ]
        },
        virtual: {
          context: "Virtual interfaces provide logical connectivity and special functions",
          types: {
            "Loopback": "Virtual interface that never goes down, used for management",
            "Null": "Bit bucket interface for discarding traffic",
            "Tunnel": "Virtual interface for VPN and overlay networks",
            "Port-channel": "Logical interface for EtherChannel/Link Aggregation",
            "Vlan": "Switched Virtual Interface (SVI) for inter-VLAN routing",
            "Management": "Dedicated out-of-band management interface"
          },
          syntax: [
            "interface loopback [number]",
            "interface null [number]",
            "interface tunnel [number]",
            "interface port-channel [number]",
            "interface vlan [vlan-id]",
            "interface management [slot/port]"
          ],
          examples: [
            "interface Lo0",
            "ip address 1.1.1.1 255.255.255.255",
            "description ROUTER_ID",
            "interface Po1",
            "switchport mode trunk",
            "interface Vlan10",
            "ip address 192.168.10.1 255.255.255.0",
            "interface Tu0",
            "tunnel source gi0/1",
            "tunnel destination 203.0.113.1"
          ],
          bestPractices: [
            "Use loopback0 for router ID and management",
            "Use /32 mask for loopback interfaces",
            "Configure port-channels before adding member interfaces",
            "Use meaningful tunnel interface numbers",
            "Enable SVIs only when needed for routing"
          ]
        },
        serial: {
          context: "Serial interfaces provide WAN connectivity using various encapsulation methods",
          types: {
            "Serial": "Traditional serial WAN interface",
            "BRI": "Basic Rate Interface for ISDN connections",
            "POS": "Packet over SONET/SDH for high-speed WAN"
          },
          syntax: [
            "interface serial [slot/port]",
            "ip address [ip] [mask]",
            "encapsulation [ppp|hdlc|frame-relay]",
            "clock rate [rate]",
            "bandwidth [kbps]",
            "keepalive [seconds]",
            "no shutdown"
          ],
          examples: [
            "interface Se0/0/0",
            "ip address 10.1.1.1 255.255.255.252",
            "encapsulation ppp",
            "clock rate 1544000",
            "bandwidth 1544",
            "no shutdown"
          ],
          bestPractices: [
            "Set clock rate on DCE side of serial connection",
            "Use PPP encapsulation for authentication",
            "Configure bandwidth for routing protocol metrics",
            "Use point-to-point IP addressing (/30 or /31)",
            "Enable keepalives for link monitoring"
          ]
        }
      },
      security: {
        acl: {
          context: "Access Control Lists filter traffic based on various criteria",
          syntax: [
            "access-list [number] permit/deny [protocol] [source] [destination]",
            "ip access-group [acl-name] in/out",
            "ip access-list extended [name]"
          ],
          examples: [
            "access-list 100 permit tcp 192.168.1.0 0.0.0.255 any eq 80",
            "ip access-group 100 in"
          ]
        }
      },
      general: {
        basic: {
          context: "Essential device configuration commands for initial setup and basic operation",
          syntax: [
            "hostname [name]",
            "enable secret [password]",
            "enable password [password]",
            "service password-encryption",
            "no ip domain-lookup",
            "ip domain-name [domain]",
            "banner motd # [message] #",
            "banner login # [message] #",
            "clock timezone [zone] [offset]",
            "clock set [time] [date]"
          ],
          examples: [
            "hostname CORE-ROUTER-01",
            "enable secret Cisco123!",
            "service password-encryption",
            "no ip domain-lookup",
            "ip domain-name company.com",
            "banner motd # Authorized Access Only #",
            "clock timezone EST -5"
          ],
          bestPractices: [
            "Use descriptive hostnames with location/function",
            "Use strong enable passwords with encryption",
            "Disable DNS lookup to prevent command delays",
            "Set appropriate time zone and NTP",
            "Use warning banners for security",
            "Enable password encryption service"
          ]
        },
        ipConfiguration: {
          context: "IP address configuration on interfaces for network connectivity",
          syntax: [
            "interface [type][number]",
            "ip address [ip] [mask]",
            "ip address [ip] [mask] secondary",
            "ip address dhcp",
            "no shutdown",
            "description [text]",
            "ip default-gateway [gateway-ip]",
            "ip route [destination] [mask] [next-hop]",
            "ip name-server [dns-server]"
          ],
          examples: [
            "interface gi0/0",
            "ip address 192.168.1.1 255.255.255.0",
            "description LAN_INTERFACE",
            "no shutdown",
            "interface gi0/1",
            "ip address dhcp",
            "no shutdown",
            "ip default-gateway 192.168.1.1",
            "ip route 0.0.0.0 0.0.0.0 192.168.1.1",
            "ip name-server 8.8.8.8"
          ],
          bestPractices: [
            "Always use 'no shutdown' to enable interfaces",
            "Add meaningful descriptions to all interfaces",
            "Use consistent IP addressing schemes",
            "Configure default gateway on switches",
            "Set DNS servers for name resolution",
            "Use secondary addresses when needed"
          ],
          addressingTypes: [
            "Static: Manual IP address assignment",
            "DHCP: Dynamic IP from DHCP server",
            "Secondary: Additional IP on same interface",
            "Unnumbered: Borrow IP from another interface"
          ]
        },
        userManagement: {
          context: "User account management and authentication configuration",
          syntax: [
            "username [name] secret [password]",
            "username [name] privilege [level]",
            "username [name] password [password]",
            "enable secret [password]",
            "enable password [password]",
            "service password-encryption",
            "security passwords min-length [length]",
            "login block-for [seconds] attempts [number] within [seconds]"
          ],
          examples: [
            "username admin secret Admin123!",
            "username admin privilege 15",
            "username operator secret Oper456!",
            "username operator privilege 1",
            "enable secret Enable789!",
            "service password-encryption",
            "security passwords min-length 8",
            "login block-for 300 attempts 3 within 60"
          ],
          bestPractices: [
            "Use strong passwords with mixed characters",
            "Set appropriate privilege levels (1-15)",
            "Enable password encryption service",
            "Implement login attempt limits",
            "Use secret instead of password commands",
            "Regular password rotation policy"
          ],
          privilegeLevels: [
            "Level 0: User EXEC commands (limited)",
            "Level 1: User EXEC mode (default user)",
            "Level 15: Privileged EXEC mode (full access)",
            "Levels 2-14: Custom privilege levels"
          ]
        },
        lineConfiguration: {
          context: "Console and VTY line configuration for device access",
          syntax: [
            "line console 0",
            "line vty 0 4",
            "line vty 0 15",
            "password [password]",
            "login",
            "login local",
            "transport input [protocol]",
            "transport output [protocol]",
            "exec-timeout [minutes] [seconds]",
            "logging synchronous",
            "history size [number]"
          ],
          examples: [
            "line console 0",
            "password Console123!",
            "login",
            "logging synchronous",
            "exec-timeout 5 0",
            "line vty 0 15",
            "login local",
            "transport input ssh",
            "exec-timeout 10 0",
            "history size 50"
          ],
          bestPractices: [
            "Secure console access with passwords",
            "Use 'login local' for username authentication",
            "Restrict VTY to SSH only for security",
            "Set reasonable exec timeouts",
            "Enable logging synchronous on console",
            "Configure sufficient VTY lines (0-15)"
          ],
          lineTypes: [
            "Console: Physical console port access",
            "VTY: Virtual terminal (Telnet/SSH) access",
            "AUX: Auxiliary port (modem) access",
            "TTY: Asynchronous terminal lines"
          ]
        },
        sshConfiguration: {
          context: "SSH configuration for secure remote access",
          syntax: [
            "ip domain-name [domain]",
            "crypto key generate rsa [modulus [size]]",
            "ip ssh version 2",
            "ip ssh time-out [seconds]",
            "ip ssh authentication-retries [number]",
            "ip ssh source-interface [interface]",
            "ip ssh logging events",
            "line vty 0 15",
            "transport input ssh",
            "login local"
          ],
          examples: [
            "ip domain-name company.com",
            "crypto key generate rsa modulus 2048",
            "ip ssh version 2",
            "ip ssh time-out 60",
            "ip ssh authentication-retries 3",
            "ip ssh logging events",
            "line vty 0 15",
            "login local",
            "transport input ssh"
          ],
          bestPractices: [
            "Use RSA keys 2048 bits or larger",
            "Configure domain name before generating keys",
            "Use SSH version 2 only",
            "Set reasonable timeout values",
            "Limit authentication retries",
            "Enable SSH event logging",
            "Disable Telnet access"
          ],
          requirements: [
            "Domain name must be configured",
            "RSA keys must be generated",
            "Username database required",
            "VTY lines configured for SSH"
          ]
        },
        configurationManagement: {
          context: "Configuration saving, backup, and management commands",
          syntax: [
            "copy running-config startup-config",
            "write memory",
            "write",
            "copy startup-config running-config",
            "copy running-config tftp:",
            "copy tftp: startup-config",
            "erase startup-config",
            "reload",
            "show running-config",
            "show startup-config",
            "configure terminal",
            "end",
            "exit"
          ],
          examples: [
            "copy running-config startup-config",
            "write memory",
            "copy running-config tftp://192.168.1.100/router-config.txt",
            "copy tftp://192.168.1.100/backup-config.txt startup-config",
            "show running-config | include hostname",
            "configure terminal",
            "end"
          ],
          bestPractices: [
            "Always save configuration after changes",
            "Regular backups to TFTP/FTP servers",
            "Document configuration changes",
            "Test configurations before saving",
            "Keep multiple backup versions",
            "Use configuration archiving"
          ],
          configTypes: [
            "Running-config: Active configuration in RAM",
            "Startup-config: Boot configuration in NVRAM", 
            "TFTP backup: External server backup",
            "Archive: Automated configuration history"
          ]
        }
      }
    };
  }

  /**
   * Build system message with role definition and rules
   */
  _buildSystemMessage(prompt, deviceType) {
    const relevantKnowledge = this._getRelevantKnowledge(prompt);
    
    return `You are a Cisco IOS command generator expert. Your job is to generate ONLY raw Cisco IOS configuration commands.

RELEVANT KNOWLEDGE:
${relevantKnowledge}

CRITICAL PROTOCOL-SPECIFIC RULES:
1. OSPF: Does NOT support "no auto-summary" command (OSPF is classless by default)
2. EIGRP: MUST include "no auto-summary" for modern VLSM networks
3. RIP: Use "version 2" with "no auto-summary" for classless operation
4. BGP: Does not use auto-summary command

STRICT OUTPUT RULES:
1. Generate ONLY configuration commands (no "configure terminal", no "end", no "exit")
2. Use proper indentation (single space before sub-commands)
3. Use wildcard masks for OSPF network commands, NOT subnet masks
4. Accept both full and short interface names (Gi, Fa, Te, etc.)
5. Follow Cisco best practices
6. NO explanations, NO comments, NO markdown, NO code blocks
7. Start directly with the first command
8. DO NOT include commands that are invalid for the protocol being configured

EXAMPLE OUTPUT FORMAT:
interface GigabitEthernet0/1
 ip address 192.168.1.1 255.255.255.0
 description Connection to Core Switch
 no shutdown

Remember: Output ONLY the commands, nothing else.`;
  }

  /**
   * Build user message with specific request
   */
  _buildUserMessage(prompt, deviceType, deviceContext) {
    const deviceName = deviceContext.name || 'Device';
    const deviceModel = deviceContext.model || 'Generic Cisco';
    
    // Pre-process the prompt
    let processedPrompt = this._preprocessCIDR(prompt);
    processedPrompt = this._standardizeInterfaceNames(processedPrompt);
    
    return `Device: ${deviceName} (${deviceType} - ${deviceModel})

Configuration Request: ${processedPrompt}

Generate the Cisco IOS commands now:`;
  }



  /**
   * Get relevant knowledge based on prompt content
   */
  _getRelevantKnowledge(prompt) {
    const lowerPrompt = prompt.toLowerCase();
    let knowledge = [];
    
    // Check for routing protocols
    if (lowerPrompt.includes('ospf') || lowerPrompt.includes('area')) {
      const ospf = this.knowledgeBase.routing.ospf;
      knowledge.push(`OSPF: ${ospf.context}`);
      knowledge.push(`Syntax: ${ospf.syntax.slice(0, 6).join(', ')}`);
      knowledge.push(`Best Practices: ${ospf.bestPractices.slice(0, 4).join(', ')}`);
      if (lowerPrompt.includes('area') || lowerPrompt.includes('stub') || lowerPrompt.includes('nssa')) {
        knowledge.push(`Area Types: ${ospf.areaTypes.slice(0, 3).join(', ')}`);
      }
    }
    
    if (lowerPrompt.includes('eigrp')) {
      const eigrp = this.knowledgeBase.routing.eigrp;
      knowledge.push(`EIGRP: ${eigrp.context}`);
      knowledge.push(`Syntax: ${eigrp.syntax.slice(0, 6).join(', ')}`);
      knowledge.push(`Best Practices: ${eigrp.bestPractices.slice(0, 4).join(', ')}`);
      if (lowerPrompt.includes('stub') || lowerPrompt.includes('metric') || lowerPrompt.includes('variance')) {
        knowledge.push(`Metrics: ${eigrp.metrics.slice(0, 3).join(', ')}`);
      }
    }
    
    if (lowerPrompt.includes('bgp')) {
      const bgp = this.knowledgeBase.routing.bgp;
      knowledge.push(`BGP: ${bgp.context}`);
      knowledge.push(`Syntax: ${bgp.syntax.slice(0, 6).join(', ')}`);
      knowledge.push(`Best Practices: ${bgp.bestPractices.slice(0, 4).join(', ')}`);
      if (lowerPrompt.includes('neighbor') || lowerPrompt.includes('peer')) {
        knowledge.push(`Peer Types: ${bgp.peerTypes.join(', ')}`);
      }
    }
    
    if (lowerPrompt.includes('rip')) {
      const rip = this.knowledgeBase.routing.rip;
      knowledge.push(`RIP: ${rip.context}`);
      knowledge.push(`Syntax: ${rip.syntax.slice(0, 5).join(', ')}`);
      knowledge.push(`Best Practices: ${rip.bestPractices.slice(0, 3).join(', ')}`);
    }
    
    if (lowerPrompt.includes('isis')) {
      const isis = this.knowledgeBase.routing.isis;
      knowledge.push(`ISIS: ${isis.context}`);
      knowledge.push(`Syntax: ${isis.syntax.slice(0, 5).join(', ')}`);
      knowledge.push(`Best Practices: ${isis.bestPractices.slice(0, 4).join(', ')}`);
    }
    
    if (lowerPrompt.includes('static') || lowerPrompt.includes('ip route')) {
      const staticRouting = this.knowledgeBase.routing.static;
      knowledge.push(`Static Routing: ${staticRouting.context}`);
      knowledge.push(`Syntax: ${staticRouting.syntax.slice(0, 4).join(', ')}`);
      knowledge.push(`Best Practices: ${staticRouting.bestPractices.slice(0, 3).join(', ')}`);
    }
    
    // Check for switching
    if (lowerPrompt.includes('vlan') || lowerPrompt.includes('switchport')) {
      const vlan = this.knowledgeBase.switching.vlan;
      knowledge.push(`VLAN: ${vlan.context}`);
      knowledge.push(`Syntax: ${vlan.syntax.slice(0, 6).join(', ')}`);
      knowledge.push(`Best Practices: ${vlan.bestPractices.slice(0, 4).join(', ')}`);
      if (lowerPrompt.includes('trunk') || lowerPrompt.includes('native')) {
        knowledge.push(`Trunking: ${vlan.trunkingProtocols.join(', ')}`);
      }
      if (lowerPrompt.includes('vtp')) {
        knowledge.push(`VTP Modes: ${vlan.vtpModes.join(', ')}`);
      }
    }
    
    if (lowerPrompt.includes('inter-vlan') || lowerPrompt.includes('svi') || lowerPrompt.includes('router-on-stick')) {
      const interVlan = this.knowledgeBase.switching.interVlanRouting;
      knowledge.push(`Inter-VLAN Routing: ${interVlan.context}`);
      knowledge.push(`Syntax: ${interVlan.syntax.slice(0, 5).join(', ')}`);
      knowledge.push(`Methods: ${interVlan.methods.join(', ')}`);
      knowledge.push(`Best Practices: ${interVlan.bestPractices.slice(0, 3).join(', ')}`);
    }
    
    if (lowerPrompt.includes('spanning-tree') || lowerPrompt.includes('stp')) {
      const stp = this.knowledgeBase.switching.stp;
      knowledge.push(`STP: ${stp.context}`);
      knowledge.push(`Syntax: ${stp.syntax.join(', ')}`);
    }
    
    if (lowerPrompt.includes('etherchannel') || lowerPrompt.includes('port-channel')) {
      const etherchannel = this.knowledgeBase.switching.etherchannel;
      knowledge.push(`EtherChannel: ${etherchannel.context}`);
      knowledge.push(`Syntax: ${etherchannel.syntax.join(', ')}`);
    }
    
    // Check for interface naming
    if (lowerPrompt.includes('interface') || this._containsInterfaceShortName(lowerPrompt)) {
      const naming = this.knowledgeBase.interfaces.naming;
      knowledge.push(`Interface Naming: ${naming.context}`);
      knowledge.push(`Short Names: Gi (GigabitEthernet), Fa (FastEthernet), Te (TenGigabitEthernet), Se (Serial), Lo (Loopback), Po (Port-channel)`);
      knowledge.push(`Best Practices: ${naming.bestPractices.slice(0, 3).join(', ')}`);
    }
    
    // Check for Ethernet interfaces
    if (lowerPrompt.includes('ethernet') || lowerPrompt.includes('gi') || lowerPrompt.includes('fa') || lowerPrompt.includes('te')) {
      const ethernet = this.knowledgeBase.interfaces.ethernet;
      knowledge.push(`Ethernet Interfaces: ${ethernet.context}`);
      knowledge.push(`Syntax: ${ethernet.syntax.slice(0, 5).join(', ')}`);
      knowledge.push(`Best Practices: ${ethernet.bestPractices.slice(0, 3).join(', ')}`);
    }
    
    // Check for virtual interfaces
    if (lowerPrompt.includes('loopback') || lowerPrompt.includes('lo') || lowerPrompt.includes('port-channel') || lowerPrompt.includes('po') || lowerPrompt.includes('tunnel')) {
      const virtual = this.knowledgeBase.interfaces.virtual;
      knowledge.push(`Virtual Interfaces: ${virtual.context}`);
      knowledge.push(`Types: ${Object.keys(virtual.types).slice(0, 4).join(', ')}`);
      knowledge.push(`Best Practices: ${virtual.bestPractices.slice(0, 3).join(', ')}`);
    }
    
    // Check for serial interfaces
    if (lowerPrompt.includes('serial') || lowerPrompt.includes('se') || lowerPrompt.includes('wan')) {
      const serial = this.knowledgeBase.interfaces.serial;
      knowledge.push(`Serial Interfaces: ${serial.context}`);
      knowledge.push(`Syntax: ${serial.syntax.slice(0, 4).join(', ')}`);
      knowledge.push(`Best Practices: ${serial.bestPractices.slice(0, 3).join(', ')}`);
    }
    
    // Check for security
    if (lowerPrompt.includes('access-list') || lowerPrompt.includes('acl')) {
      const acl = this.knowledgeBase.security.acl;
      knowledge.push(`ACL: ${acl.context}`);
      knowledge.push(`Syntax: ${acl.syntax.join(', ')}`);
    }
    
    // Check for basic configuration
    if (lowerPrompt.includes('hostname') || lowerPrompt.includes('enable secret') || lowerPrompt.includes('banner')) {
      const basic = this.knowledgeBase.general.basic;
      knowledge.push(`Basic Configuration: ${basic.context}`);
      knowledge.push(`Syntax: ${basic.syntax.slice(0, 5).join(', ')}`);
      knowledge.push(`Best Practices: ${basic.bestPractices.slice(0, 3).join(', ')}`);
    }
    
    // Check for IP configuration
    if (lowerPrompt.includes('ip address') || lowerPrompt.includes('ip route') || lowerPrompt.includes('default-gateway')) {
      const ipConfig = this.knowledgeBase.general.ipConfiguration;
      knowledge.push(`IP Configuration: ${ipConfig.context}`);
      knowledge.push(`Syntax: ${ipConfig.syntax.slice(0, 5).join(', ')}`);
      knowledge.push(`Best Practices: ${ipConfig.bestPractices.slice(0, 3).join(', ')}`);
      knowledge.push(`Types: ${ipConfig.addressingTypes.slice(0, 3).join(', ')}`);
    }
    
    // Check for user management
    if (lowerPrompt.includes('username') || lowerPrompt.includes('privilege') || lowerPrompt.includes('enable secret')) {
      const userMgmt = this.knowledgeBase.general.userManagement;
      knowledge.push(`User Management: ${userMgmt.context}`);
      knowledge.push(`Syntax: ${userMgmt.syntax.slice(0, 4).join(', ')}`);
      knowledge.push(`Best Practices: ${userMgmt.bestPractices.slice(0, 3).join(', ')}`);
      knowledge.push(`Privilege Levels: ${userMgmt.privilegeLevels.slice(0, 3).join(', ')}`);
    }
    
    // Check for line configuration
    if (lowerPrompt.includes('line console') || lowerPrompt.includes('line vty') || lowerPrompt.includes('transport input')) {
      const lineConfig = this.knowledgeBase.general.lineConfiguration;
      knowledge.push(`Line Configuration: ${lineConfig.context}`);
      knowledge.push(`Syntax: ${lineConfig.syntax.slice(0, 5).join(', ')}`);
      knowledge.push(`Best Practices: ${lineConfig.bestPractices.slice(0, 3).join(', ')}`);
      knowledge.push(`Line Types: ${lineConfig.lineTypes.slice(0, 3).join(', ')}`);
    }
    
    // Check for SSH configuration
    if (lowerPrompt.includes('ssh') || lowerPrompt.includes('crypto key') || lowerPrompt.includes('domain-name')) {
      const sshConfig = this.knowledgeBase.general.sshConfiguration;
      knowledge.push(`SSH Configuration: ${sshConfig.context}`);
      knowledge.push(`Syntax: ${sshConfig.syntax.slice(0, 5).join(', ')}`);
      knowledge.push(`Best Practices: ${sshConfig.bestPractices.slice(0, 3).join(', ')}`);
      knowledge.push(`Requirements: ${sshConfig.requirements.join(', ')}`);
    }
    
    // Check for configuration management
    if (lowerPrompt.includes('copy') || lowerPrompt.includes('write') || lowerPrompt.includes('save') || lowerPrompt.includes('backup')) {
      const configMgmt = this.knowledgeBase.general.configurationManagement;
      knowledge.push(`Configuration Management: ${configMgmt.context}`);
      knowledge.push(`Syntax: ${configMgmt.syntax.slice(0, 4).join(', ')}`);
      knowledge.push(`Best Practices: ${configMgmt.bestPractices.slice(0, 3).join(', ')}`);
      knowledge.push(`Config Types: ${configMgmt.configTypes.slice(0, 3).join(', ')}`);
    }
    
    // If no specific knowledge found, add general context
    if (knowledge.length === 0) {
      const basic = this.knowledgeBase.general.basic;
      knowledge.push(`Basic Config: ${basic.context}`);
      knowledge.push(`Common Commands: ${basic.syntax.slice(0, 3).join(', ')}`);
    }
    
    return knowledge.join('\n');
  }

  /**
   * Check if prompt contains interface short names
   */
  _containsInterfaceShortName(prompt) {
    const lowerPrompt = prompt.toLowerCase();
    const shortNames = ['gi', 'fa', 'te', 'se', 'lo', 'po', 'tu', 'hu', 'fo', 'fi', 'tf', 'th', 'f', 'mg', 'vl'];
    
    // Check for short names followed by numbers/slots
    return shortNames.some(shortName => {
      const pattern = new RegExp(`\\b${shortName}\\d+(?:\\/\\d+(?:\\/\\d+)?)?\\b`, 'i');
      return pattern.test(lowerPrompt);
    });
  }



  /**
   * Pre-process CIDR notation to include wildcard mask hints
   */
  _preprocessCIDR(prompt) {
    // CIDR to SUBNET mask conversion (for ip address commands)
    // NOTE: Wildcard masks are only for OSPF network commands
    const cidrToSubnet = {
      '/8': '255.0.0.0',
      '/9': '255.128.0.0',
      '/10': '255.192.0.0',
      '/11': '255.224.0.0',
      '/12': '255.240.0.0',
      '/13': '255.248.0.0',
      '/14': '255.252.0.0',
      '/15': '255.254.0.0',
      '/16': '255.255.0.0', 
      '/17': '255.255.128.0',
      '/18': '255.255.192.0',
      '/19': '255.255.224.0',
      '/20': '255.255.240.0',
      '/21': '255.255.248.0',
      '/22': '255.255.252.0',
      '/23': '255.255.254.0',
      '/24': '255.255.255.0',
      '/25': '255.255.255.128',
      '/26': '255.255.255.192',
      '/27': '255.255.255.224',
      '/28': '255.255.255.240',
      '/29': '255.255.255.248',
      '/30': '255.255.255.252',
      '/31': '255.255.255.254',
      '/32': '255.255.255.255',
    };
    
    let processed = prompt;
    
    // Replace CIDR notation with IP and SUBNET mask (not wildcard)
    for (const [cidr, subnet] of Object.entries(cidrToSubnet)) {
      const cidrPattern = new RegExp(`(\\d+\\.\\d+\\.\\d+\\.\\d+)${cidr.replace('/', '\\/')}`, 'g');
      processed = processed.replace(cidrPattern, `$1 ${subnet}`);
    }
    
    return processed;
  }

  /**
   * Standardize interface names to proper Cisco format
   */
  _standardizeInterfaceNames(prompt) {
    if (!prompt) return prompt;
    
    let standardized = prompt;
    const interfaceMap = this.knowledgeBase.interfaces.naming.shortNames;
    
    // Create reverse mapping for short names to full names
    const shortToFull = {};
    for (const [fullName, shortNames] of Object.entries(interfaceMap)) {
      shortNames.forEach(shortName => {
        shortToFull[shortName.toLowerCase()] = fullName;
      });
    }
    
    // Replace short names with full names in the prompt
    for (const [shortName, fullName] of Object.entries(shortToFull)) {
      // Match interface short names followed by numbers/slots
      const pattern = new RegExp(`\\b${shortName}(\\d+(?:\\/\\d+(?:\\/\\d+)?)?)\\b`, 'gi');
      standardized = standardized.replace(pattern, `${fullName}$1`);
    }
    
    return standardized;
  }

  /**
   * Clean configuration output for raw device commands
   */
  _cleanConfiguration(rawConfig) {
    if (!rawConfig) return '';
    
    let cleaned = rawConfig;
    
    // Remove code blocks and markdown
    cleaned = cleaned
      .replace(/```cisco/gi, '')
      .replace(/```ios/gi, '')
      .replace(/```/g, '')
      .trim();
    
    // Remove explanatory text
    const unwantedPhrases = [
      /^Here's.*$/gmi,
      /^Here are.*$/gmi,
      /^This.*$/gmi,
      /^Sure.*$/gmi,
      /^Commands:.*$/gmi,
      /^Note:.*$/gmi,
      /^The following.*$/gmi,
      /^These commands.*$/gmi,
      /^Configuration:.*$/gmi,
      /^Output:.*$/gmi,
      /^---+$/gm,
      /^===+$/gm,
      /^#{1,6}\s.*$/gm, // Remove markdown headers
    ];
    
    unwantedPhrases.forEach(pattern => {
      cleaned = cleaned.replace(pattern, '');
    });

    // CRITICAL: Remove ALL control characters and special characters except newlines
    // This fixes the "^% Invalid input" error caused by invisible characters
    cleaned = cleaned.replace(/[\x00-\x08\x0B-\x0C\x0E-\x1F\x7F-\x9F]/g, '');
    
    // Split into lines and filter
    const lines = cleaned.split('\n')
      .map(line => {
        // Remove ALL leading/trailing whitespace INCLUDING special unicode spaces
        let cleanLine = line.replace(/^\s+|\s+$/g, '');
        
        // If line has indentation (starts with space), preserve SINGLE space
        if (line.match(/^\s+\S/)) {
          cleanLine = ' ' + line.trim(); // Single space prefix for sub-commands
        }
        
        return cleanLine;
      })
      .filter(line => {
        const trimmed = line.trim();
        // Filter out unwanted lines
        return trimmed && 
               trimmed !== 'configure terminal' && 
               trimmed !== 'end' && 
               trimmed !== 'exit' &&
               trimmed !== 'write memory' &&
               trimmed !== 'copy running-config startup-config' &&
               !trimmed.match(/^(Here|This|Sure|Commands?:|Note:|Output:)/i) &&
               !trimmed.match(/^[^\w\s!-]/); // Remove lines starting with weird characters
      });
    
    // Format with proper indentation for device commands
    const formattedLines = [];
    let inConfigMode = false;
    let currentIndentLevel = 0;
    let currentProtocol = null; // Track current routing protocol
    
    for (let line of lines) {
      const trimmed = line.trim();
      
      // Skip empty lines
      if (!trimmed) continue;
      
      // CRITICAL: Validate line contains only valid Cisco IOS characters
      // Allow: alphanumeric, spaces, hyphens, underscores, dots, slashes, colons, !, =, and parentheses
      if (!trimmed.match(/^[a-zA-Z0-9\s\-_./:!=()\[\]]+$/)) {
        console.log(`âš ï¸ Skipping line with invalid characters: "${trimmed}"`);
        continue; // Skip lines with invalid characters
      }
      
      // Detect routing protocol context
      if (trimmed.startsWith('router ospf')) {
        currentProtocol = 'ospf';
        formattedLines.push(trimmed);
        inConfigMode = true;
        currentIndentLevel = 0;
        continue;
      } else if (trimmed.startsWith('router eigrp')) {
        currentProtocol = 'eigrp';
        formattedLines.push(trimmed);
        inConfigMode = true;
        currentIndentLevel = 0;
        continue;
      } else if (trimmed.startsWith('router bgp')) {
        currentProtocol = 'bgp';
        formattedLines.push(trimmed);
        inConfigMode = true;
        currentIndentLevel = 0;
        continue;
      } else if (trimmed.startsWith('router rip')) {
        currentProtocol = 'rip';
        formattedLines.push(trimmed);
        inConfigMode = true;
        currentIndentLevel = 0;
        continue;
      }
      
      // PROTOCOL-SPECIFIC VALIDATION: Filter out invalid commands
      if (currentProtocol === 'ospf') {
        // OSPF does NOT support "no auto-summary" - skip this line
        if (trimmed === 'no auto-summary') {
          console.log(`âš ï¸ Removing invalid command for OSPF: "${trimmed}"`);
          continue;
        }
      } else if (currentProtocol === 'bgp') {
        // BGP does NOT support "no auto-summary" - skip this line
        if (trimmed === 'no auto-summary') {
          console.log(`âš ï¸ Removing invalid command for BGP: "${trimmed}"`);
          continue;
        }
      }
      
      // Check if entering a config mode (main command)
      if (trimmed.startsWith('router ') || 
          trimmed.startsWith('interface ') || 
          trimmed.startsWith('vlan ') || 
          trimmed.startsWith('line ') ||
          trimmed.startsWith('ip access-list ') ||
          trimmed.startsWith('access-list ')) {
        formattedLines.push(trimmed);
        inConfigMode = true;
        currentIndentLevel = 0;
      } 
      // Check for exit/end commands within config mode
      else if (trimmed === '!' || trimmed.startsWith('exit') || trimmed.startsWith('end')) {
        inConfigMode = false;
        currentIndentLevel = 0;
        currentProtocol = null; // Reset protocol context
        // Add blank line for readability between sections
        if (formattedLines.length > 0) {
          formattedLines.push('');
        }
      }
      // Sub-commands get indented with single space
      else if (inConfigMode) {
        // If line already has indentation, preserve it; otherwise add one space
        if (line.startsWith(' ')) {
          formattedLines.push(line);
        } else {
          formattedLines.push(' ' + trimmed);
        }
      }
      // Global commands (no indentation needed)
      else {
        formattedLines.push(trimmed);
        inConfigMode = false;
        currentIndentLevel = 0;
      }
    }
    
    // Remove consecutive blank lines and trim
    const result = formattedLines
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    
    // FINAL VALIDATION: Ensure no control characters remain
    const finalClean = result.replace(/[\x00-\x08\x0B-\x0C\x0E-\x1F\x7F-\x9F]/g, '');
    
    console.log(`âœ… Configuration cleaned: ${finalClean.length} chars, ${finalClean.split('\n').length} lines`);
    
    return finalClean;
  }

  /**
   * Create deployment version (no comments)
   */
  _createDeploymentVersion(configuration) {
    if (!configuration) return '';
    
    const deploymentLines = configuration
      .split('\n')
      .filter(line => {
        const trimmed = line.trim();
        return trimmed.length > 0 && !trimmed.startsWith('!');
      });
    
    return deploymentLines.join('\n');
  }

  /**
   * Basic validation for raw device commands
   */
  _validateConfiguration(configuration, deviceType) {
    const validation = {
      isValid: true,
      score: 100,
      errors: [],
      warnings: [],
      explanation: []
    };

    if (!configuration || configuration.length < 5) {
      validation.isValid = false;
      validation.score = 0;
      validation.errors.push('Configuration too short');
      return validation;
    }

    // Check for valid Cisco commands
    const lines = configuration.split('\n');
    let hasValidCommands = false;
    
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith('router ') || trimmed.startsWith('interface ') ||
          trimmed.startsWith('vlan ') || trimmed.startsWith('ip ') ||
          trimmed.startsWith('network ') || trimmed.startsWith('switchport ')) {
        hasValidCommands = true;
        break;
      }
    }
    
    if (!hasValidCommands) {
      validation.warnings.push('No recognizable Cisco commands found');
      validation.score -= 20;
    }

    validation.explanation.push('âœ“ Raw device commands generated');
    return validation;
  }

  /**
   * Parse VLAN tokens from a prompt string. Returns a comma-separated list like '10,20,30'
   */
  _parseVlanList(prompt) {
    if (!prompt || typeof prompt !== 'string') return null;

    // First, try to find an explicit VLAN list following the word 'vlan' or 'vlans'
    // Examples it will catch: 'vlan 10,20,30', 'vlans 10-20,30', 'allow VLANs 10,20'
    const explicitPattern = /vlan(?:s)?\s*(?:allow(?:ed|ing)?\s*)?:?\s*([\d\s,\-]+)/i;
    const explicitMatch = prompt.match(explicitPattern);
    if (explicitMatch && explicitMatch[1]) {
      const raw = explicitMatch[1];
      // Split on commas/spaces and normalize ranges
      const parts = raw.split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
      const tokens = [];
      const seen = new Set();
      for (let p of parts) {
        p = p.replace(/\s*-\s*/g, '-'); // normalize ranges like '10 - 20' -> '10-20'
        if (/^\d+$/.test(p) || /^\d+-\d+$/.test(p)) {
          if (!seen.has(p)) { seen.add(p); tokens.push(p); }
        }
      }
      if (tokens.length > 0) return tokens.join(',');
    }

    // Fallback: look for numbers near keywords 'allow' or 'allowed'
    const allowPattern = /allow(?:ing)?\s*(?:vlan(?:s)?\s*)?:?\s*([\d\s,\-]+)/i;
    const allowMatch = prompt.match(allowPattern);
    if (allowMatch && allowMatch[1]) {
      const raw = allowMatch[1];
      const parts = raw.split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
      const tokens = [];
      const seen = new Set();
      for (let p of parts) {
        p = p.replace(/\s*-\s*/g, '-');
        if (/^\d+$/.test(p) || /^\d+-\d+$/.test(p)) {
          if (!seen.has(p)) { seen.add(p); tokens.push(p); }
        }
      }
      if (tokens.length > 0) return tokens.join(',');
    }

    // Last resort: extract numeric tokens but avoid numbers that are part of interface identifiers
    const regex = /(\d+(?:-\d+)?)/g;
    const tokens = [];
    const seen = new Set();
    let m;
    while ((m = regex.exec(prompt)) !== null) {
      const token = m[1];
      const idx = m.index;
      const before = prompt[idx - 1] || '';
      const after = prompt[idx + token.length] || '';
      // Skip numbers that are adjacent to a slash (part of interface like 1/0/1)
      if (before === '/' || after === '/') continue;
      // Skip if token is part of a larger alphanumeric token (e.g., 'Gi1')
      if (/[A-Za-z]/.test(before) || /[A-Za-z]/.test(after)) continue;
      if (!seen.has(token)) { seen.add(token); tokens.push(token); }
    }
    return tokens.length ? tokens.join(',') : null;
  }

  /**
   * Ensure that when the prompt requests a trunk allowing specific VLANs,
   * the generated configuration contains 'switchport trunk allowed vlan <list>'.
   * This inserts the command after 'switchport mode trunk' or creates a trunk block
   * under the first interface found if needed.
   */
  _ensureTrunkAllowed(configuration, prompt) {
    try {
      if (!configuration || !prompt) return configuration;

      const lower = prompt.toLowerCase();
      // Only act when prompt mentions trunk and vlan(s)
      if (!/trunk/i.test(lower) || !/(vlan|vlans)/i.test(lower)) {
        return configuration;
      }

      const vlanList = this._parseVlanList(prompt);
      if (!vlanList) return configuration;

      // If already present, nothing to do
      if (/switchport trunk allowed vlan/i.test(configuration)) return configuration;

      const lines = configuration.split('\n');

      // Try to insert after the first 'switchport mode trunk' occurrence
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].trim().toLowerCase() === 'switchport mode trunk') {
          // Insert a single-space indented allowed vlan line
          const insertLine = ' switchport trunk allowed vlan ' + vlanList;
          lines.splice(i + 1, 0, insertLine);
          console.log(`â„¹ï¸ Inserted 'switchport trunk allowed vlan ${vlanList}' after switchport mode trunk`);
          return lines.join('\n');
        }
      }

      // If no 'switchport mode trunk' found, attempt to add trunk commands under the first interface
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].trim().toLowerCase().startsWith('interface ')) {
          const insertLines = [
            ' switchport mode trunk',
            ` switchport trunk allowed vlan ${vlanList}`,
            ' no shutdown'
          ];
          lines.splice(i + 1, 0, ...insertLines);
          console.log(`â„¹ï¸ Added trunk block with allowed VLANs ${vlanList} under ${lines[i].trim()}`);
          return lines.join('\n');
        }
      }

      return configuration;
    } catch (err) {
      console.error('âš ï¸ _ensureTrunkAllowed error:', err.message);
      return configuration;
    }
  }

  /**
   * Get service status
   */
  async getServiceStatus() {
    try {
      if (!this._hasValidApiKey()) {
        return {
          status: 'not_configured',
          service: 'Google Gemini API',
          provider: this.provider,
          model: this.model,
          thinkingLevel: this.thinkingLevel,
          error: 'API key not configured',
          setup: [
            '1. Get a free API key at https://aistudio.google.com/apikey',
            '2. Add GEMINI_API_KEY to backend/.env',
            '3. Restart the backend server'
          ]
        };
      }

      const response = await this._callChatCompletion(
        [{ role: 'user', content: 'Reply with OK' }],
        { max_output_tokens: 256, thinking_level: 'low' }
      );

      const content = response?.choices?.[0]?.message?.content;
      const isWorking = !!(content && content.trim());

      return {
        status: isWorking ? 'connected' : 'error',
        service: 'Google Gemini API - Knowledge-Enhanced Generation',
        provider: this.provider,
        model: response?.model || this.model,
        primaryModel: this.model,
        fallbackModel: this.fallbackModel,
        fallbackUsed: Boolean(response?.fallbackUsed),
        thinkingLevel: this.thinkingLevel,
        modelAvailable: isWorking,
        knowledgeBase: {
          categories: Object.keys(this.knowledgeBase),
          totalProtocols: Object.keys(this.knowledgeBase.routing).length,
          totalFeatures: Object.keys(this.knowledgeBase.switching).length +
                        Object.keys(this.knowledgeBase.interfaces).length +
                        Object.keys(this.knowledgeBase.security).length
        },
        features: [
          'âœ¨ Google Gemini API (Free Tier supported)',
          'ðŸ§  Comprehensive Cisco knowledge base',
          'ðŸŽ¯ Context-aware configuration generation',
          'ðŸ“š Protocol-specific best practices',
          'ðŸ”§ Syntax validation and examples',
          'ðŸ§¹ Clean output formatting',
          'âœ… CIDR to wildcard conversion'
        ],
        availableModels: [
          'gemini-4-hydrogen (Recommended)',
          'gemini-3.5-flash-lite',
          'gemini-4-argon'
        ]
      };
    } catch (error) {
      const formatted = this._handleApiError(error);
      const statusCode = error?.status ?? error?.statusCode ?? error?.response?.status;
      let status = 'error';

      if (statusCode === 401 || statusCode === 403 || formatted.message.includes('API key')) {
        status = 'unauthorized';
      } else if (statusCode === 429) {
        status = 'rate_limited';
      }

      return {
        status,
        service: 'Google Gemini API',
        provider: this.provider,
        model: this.model,
        modelAvailable: false,
        error: formatted.message,
        troubleshooting: [
          'Check your GEMINI_API_KEY in backend/.env',
          'Verify your key at https://aistudio.google.com/apikey',
          'Wait briefly if you hit Free Tier rate limits',
          'Try gemini-3.5-flash-lite if the current model is busy'
        ]
      };
    }
  }

  /**
   * Add custom knowledge to the knowledge base
   */
  addKnowledge(category, subcategory, knowledgeData) {
    try {
      if (!this.knowledgeBase[category]) {
        this.knowledgeBase[category] = {};
      }
      
      this.knowledgeBase[category][subcategory] = {
        context: knowledgeData.context || '',
        syntax: knowledgeData.syntax || [],
        examples: knowledgeData.examples || [],
        bestPractices: knowledgeData.bestPractices || []
      };
      
      console.log(`ðŸ“š Knowledge added: ${category}.${subcategory}`);
      
      return {
        success: true,
        message: `Knowledge added to ${category}.${subcategory}`,
        knowledgeBase: this.getKnowledgeBaseSummary()
      };
    } catch (error) {
      return {
        success: false,
        error: `Failed to add knowledge: ${error.message}`
      };
    }
  }

  /**
   * Get knowledge base summary
   */
  getKnowledgeBaseSummary() {
    const summary = {};
    
    for (const [category, subcategories] of Object.entries(this.knowledgeBase)) {
      summary[category] = {
        subcategories: Object.keys(subcategories),
        count: Object.keys(subcategories).length
      };
    }
    
    return summary;
  }

  /**
   * Get specific knowledge entry
   */
  getKnowledge(category, subcategory) {
    try {
      if (this.knowledgeBase[category] && this.knowledgeBase[category][subcategory]) {
        return {
          success: true,
          knowledge: this.knowledgeBase[category][subcategory]
        };
      } else {
        return {
          success: false,
          error: `Knowledge not found: ${category}.${subcategory}`
        };
      }
    } catch (error) {
      return {
        success: false,
        error: `Failed to retrieve knowledge: ${error.message}`
      };
    }
  }

  /**
   * Prompt template helpers
   * Templates may be functions (prompt, deviceType, deviceContext) => string
   * or string templates using {{prompt}}, {{deviceType}} and {{deviceName}} placeholders.
   */
  listPromptTemplates() {
    return Object.keys(this.promptTemplates || {});
  }

  getPromptTemplate(name) {
    const tpl = (this.promptTemplates || {})[name];
    if (!tpl) return { success: false, error: 'Template not found' };
    // Provide previews by invoking functions with placeholders
    const previewSystem = typeof tpl.system === 'function' ? tpl.system('{{prompt}}', '{{deviceType}}', { name: '{{deviceName}}' }) : tpl.system;
    const previewUser = typeof tpl.user === 'function' ? tpl.user('{{prompt}}', '{{deviceType}}', { name: '{{deviceName}}' }) : tpl.user;
    return { success: true, templateName: name, hasSystem: !!tpl.system, hasUser: !!tpl.user, previewSystem, previewUser };
  }

  setPromptTemplate(name, { system, user } = {}) {
    if (!this.promptTemplates) this.promptTemplates = {};

    const makeFn = (val, type) => {
      if (!val) return undefined;
      if (typeof val === 'function') return val;
      if (typeof val === 'string') {
        // Return a function that substitutes placeholders
        return (prompt, deviceType, deviceContext) => {
          const ctx = deviceContext || {};
          return val
            .replace(/\{\{prompt\}\}/g, prompt || '')
            .replace(/\{\{deviceType\}\}/g, deviceType || '')
            .replace(/\{\{deviceName\}\}/g, ctx.name || '');
        };
      }
      throw new Error(`${type} must be a string or function`);
    };

    this.promptTemplates[name] = {
      system: makeFn(system, 'system'),
      user: makeFn(user, 'user')
    };

    return { success: true, message: `Template ${name} set`, template: name };
  }

  /**
   * Runtime setters for API key, model and default params
   */
  setApiKey(key) {
    this.apiKey = key || '';
    this.ai = this._hasValidApiKey() ? new GoogleGenAI({ apiKey: this.apiKey }) : null;
    return { success: true, apiKeySet: !!key };
  }

  setModel(model) {
    this.model = model;
    return { success: true, model: this.model };
  }

  updateDefaultParams(params = {}) {
    this.defaultParams = { ...this.defaultParams, ...params };
    return { success: true, defaultParams: this.defaultParams };
  }

  /**
   * Build system + user messages from a named template
   */
  buildFromTemplate(name, prompt, deviceType, deviceContext = {}) {
    const tpl = (this.promptTemplates || {})[name];
    if (!tpl) return { success: false, error: 'Template not found' };
    const system = tpl.system ? tpl.system(prompt, deviceType, deviceContext) : this._buildSystemMessage(prompt, deviceType);
    const user = tpl.user ? tpl.user(prompt, deviceType, deviceContext) : this._buildUserMessage(prompt, deviceType, deviceContext);
    return { success: true, system, user };
  }







  /**
   * Generate human-readable explanation of configuration
   */
  async generateExplanation(configuration, deviceType, originalPrompt = '') {
    const startTime = Date.now();

    try {
      console.log(`ðŸ“– Generating explanation for ${deviceType} config`);

      this._getClient();

      // Detect if the original prompt is in Thai
      const isThaiPrompt = /[\u0E00-\u0E7F]/.test(originalPrompt);
      const language = isThaiPrompt ? 'Thai' : 'English';

      console.log(`ðŸŒ Detected language: ${language}`);

      const systemMessage = isThaiPrompt
        ? `คุณเป็นผู้เชี่ยวชาญด้านเครือข่าย อธิบาย configuration ด้วยภาษาไทยที่เข้าใจง่าย

คำอธิบายของคุณต้อง:
- สั้นและกระชับ (3-5 ประโยคเท่านั้น)
- ใช้ภาษาง่ายๆ ที่คนทั่วไปเข้าใจได้
- เน้นว่ามันทำอะไร ไม่ต้องลงรายละเอียดทางเทคนิค
- หลีกเลี่ยงศัพท์เทคนิคที่ยากเกินไป
- ทำให้คนที่ไม่มีความรู้พื้นฐานก็เข้าใจได้
- ห้ามใช้ hashtag (#) หรือ markdown
- เขียนเป็นประโยคธรรมดาๆ เท่านั้น

ตัวอย่างคำอธิบายที่ดี: "การตั้งค่านี้จะเปิดใช้งานพอร์ต GigabitEthernet0/1 และกำหนด IP address เป็น 192.168.1.1 เพื่อเชื่อมต่อกับเครือข่าย LAN ภายในองค์กร"`
        : `You are a network expert. Explain configurations in simple, easy-to-understand language.

Keep your explanation:
- Short and concise (3-5 sentences maximum)
- Use simple, everyday language
- Focus on WHAT it does, not technical details
- Avoid jargon and technical terms when possible
- Make it understandable for beginners
- NO hashtags (#), NO markdown, NO special formatting
- Just plain text sentences

Example good explanation: "This sets up a network connection on port GigabitEthernet0/1 with IP address 192.168.1.1. It enables the port and adds a description to identify it as the LAN connection."`;

      const userMessage = isThaiPrompt
        ? `อธิบาย configuration ของ ${deviceType} นี้ด้วยภาษาไทยง่ายๆ:

Configuration:
${configuration}

อธิบายสั้นๆ ให้เข้าใจง่าย (ห้ามใช้ hashtag หรือ markdown ใช้ประโยคธรรมดาเท่านั้น):`
        : `Explain this ${deviceType} configuration in simple terms:

Configuration:
${configuration}

Give a brief, easy-to-understand explanation in plain text (NO hashtags, NO markdown, just simple sentences):`;

      console.log(`ðŸŽ¯ Calling explanation model: ${this.getActiveModel()}`);

      const messages = [
        { role: 'system', content: systemMessage },
        { role: 'user', content: userMessage }
      ];
      const params = { max_output_tokens: 2048, thinking_level: 'low' };

      const llmResponse = await this._callChatCompletion(messages, params);
      const explanation = llmResponse.choices[0]?.message?.content?.trim();

      if (!explanation) {
        throw new Error('No explanation generated');
      }

      const cleanExplanation = explanation
        .replace(/^#+\s*/gm, '')
        .replace(/\*\*/g, '')
        .replace(/\*/g, '')
        .replace(/`/g, '')
        .trim();

      const executionTime = Date.now() - startTime;
      const tokensUsed = llmResponse.usage?.total_tokens || 0;

      console.log(`âœ… Explanation generated (${executionTime}ms, ${tokensUsed} tokens)`);

      return {
        success: true,
        explanation: cleanExplanation,
        executionTime,
        tokensUsed,
        model: this.getActiveModel()
      };

    } catch (error) {
      console.error('âŒ Explanation generation failed:', error.message);

      return {
        success: false,
        error: `Explanation generation failed: ${error.message}`,
        explanation: 'Unable to generate explanation at this time.',
        executionTime: Date.now() - startTime
      };
    }
  }


  // Graceful shutdown - clear intervals and cache
  shutdown() {
    console.log('ðŸ¤– LLM Service shutting down...');
    
    // Clear cache cleanup interval
    if (this.cacheCleanupInterval) {
      clearInterval(this.cacheCleanupInterval);
    }
    
    // Clear cache
    this.cache.clear();
    
    // Reset stats
    this.stats = {
      totalRequests: 0,
      cacheHits: 0,
      cacheMisses: 0,
      errors: 0,
      totalTokens: 0
    };
    
    console.log('âœ… LLM Service shutdown complete');
  }
}

export default new LLMService();
