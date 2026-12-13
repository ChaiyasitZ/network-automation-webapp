import { EventEmitter } from 'events';
import { Queue } from 'bullmq';
import { config } from '../config/config.js';
import { isRedisConfigured, createRedisConnection } from '../lib/redis.js';

export const AUTOMATION_QUEUE_NAME = 'network-automation';
const JOB_EVENTS_CHANNEL = `${config.redis?.keyPrefix || 'netauto:'}job-events`;

export const jobEvents = new EventEmitter();
jobEvents.setMaxListeners(200);

let bullQueue = null;
let queueConnection = null;
let pubClient = null;
let subClient = null;
let localJobProcessor = null;

// Track in-memory active jobs for metrics when running in local fallback mode
const localMetrics = {
  waiting: 0,
  active: 0,
  completed: 0,
  failed: 0,
};

function ensurePubSubBridge() {
  if (!isRedisConfigured() || subClient) return;

  pubClient = createRedisConnection({ maxRetriesPerRequest: null });
  subClient = createRedisConnection({ maxRetriesPerRequest: null });
  if (!subClient) return;

  subClient.subscribe(JOB_EVENTS_CHANNEL).catch(() => {
    // Will reconnect automatically if Redis recovers
  });

  subClient.on('message', (channel, rawMessage) => {
    if (channel !== JOB_EVENTS_CHANNEL) return;
    try {
      const parsed = JSON.parse(rawMessage);
      if (parsed?.jobId) {
        jobEvents.emit(`job:${parsed.jobId}`, parsed);
      }
    } catch {
      // Ignore malformed pubsub payload
    }
  });
}

export function getAutomationQueue() {
  if (!isRedisConfigured()) return null;
  if (!bullQueue) {
    queueConnection = createRedisConnection({ maxRetriesPerRequest: null });
    if (!queueConnection) return null;
    bullQueue = new Queue(AUTOMATION_QUEUE_NAME, {
      connection: queueConnection,
      prefix: `${config.redis?.keyPrefix || 'netauto:'}bull`,
      defaultJobOptions: {
        attempts: 1,
        removeOnComplete: { age: 86400, count: 500 },
        removeOnFail: { age: 7 * 86400, count: 500 },
      },
    });
    ensurePubSubBridge();
  }
  return bullQueue;
}

/**
 * Register the processor function used when running locally without Redis.
 */
export function registerLocalJobProcessor(handler) {
  localJobProcessor = handler;
}

/**
 * Emit a real-time job progress event for SSE subscribers (both local and across Redis replicas).
 */
export function publishJobEvent(jobId, eventType, payload) {
  const envelope = {
    jobId,
    eventType,
    timestamp: new Date().toISOString(),
    payload,
  };

  if (isRedisConfigured()) {
    ensurePubSubBridge();
    if (pubClient && pubClient.status === 'ready') {
      pubClient.publish(JOB_EVENTS_CHANNEL, JSON.stringify(envelope)).catch(() => {
        jobEvents.emit(`job:${jobId}`, envelope);
      });
      return;
    }
  }

  jobEvents.emit(`job:${jobId}`, envelope);
}

/**
 * Subscribe to real-time updates for a specific jobId. Returns an unsubscribe function.
 */
export function subscribeToJobEvents(jobId, handler) {
  if (isRedisConfigured()) {
    ensurePubSubBridge();
  }
  const eventKey = `job:${jobId}`;
  jobEvents.on(eventKey, handler);
  return () => {
    jobEvents.off(eventKey, handler);
  };
}

/**
 * Enqueue an automation job onto BullMQ (when REDIS_URL is configured) or run asynchronously
 * via the local in-process fallback worker.
 */
export async function enqueueJob(jobType, data, bullOptions = {}) {
  const queue = getAutomationQueue();
  if (queue) {
    const bullJob = await queue.add(jobType, data, {
      jobId: data.jobId || undefined,
      ...bullOptions,
    });
    return {
      backend: 'bullmq',
      queueJobId: bullJob.id,
    };
  }

  // Local in-memory fallback execution (non-blocking)
  localMetrics.waiting++;
  setImmediate(async () => {
    localMetrics.waiting = Math.max(0, localMetrics.waiting - 1);
    localMetrics.active++;
    try {
      if (typeof localJobProcessor === 'function') {
        await localJobProcessor({ name: jobType, data });
      }
      localMetrics.completed++;
    } catch (err) {
      localMetrics.failed++;
      console.error(`❌ Local fallback job "${jobType}" failed: ${err.message}`);
    } finally {
      localMetrics.active = Math.max(0, localMetrics.active - 1);
    }
  });

  return {
    backend: 'in-memory-fallback',
    queueJobId: data.jobId || `${jobType}-${Date.now()}`,
  };
}

export async function getQueueMetrics() {
  const queue = getAutomationQueue();
  if (queue) {
    try {
      const counts = await queue.getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed');
      return {
        backend: 'bullmq',
        queueName: AUTOMATION_QUEUE_NAME,
        workerConcurrency: config.queue.workerConcurrency,
        ...counts,
      };
    } catch (err) {
      return {
        backend: 'bullmq',
        queueName: AUTOMATION_QUEUE_NAME,
        error: err.message,
      };
    }
  }

  return {
    backend: 'in-memory-fallback',
    queueName: AUTOMATION_QUEUE_NAME,
    workerConcurrency: config.queue.workerConcurrency,
    ...localMetrics,
  };
}

export async function closeAutomationQueue() {
  if (bullQueue) {
    try {
      await bullQueue.close();
    } catch {
      // ignore
    }
    bullQueue = null;
  }
  for (const client of [queueConnection, pubClient, subClient]) {
    if (client) {
      try {
        await client.quit();
      } catch {
        try {
          client.disconnect();
        } catch {
          // ignore
        }
      }
    }
  }
  queueConnection = null;
  pubClient = null;
  subClient = null;
}

export default {
  AUTOMATION_QUEUE_NAME,
  jobEvents,
  getAutomationQueue,
  registerLocalJobProcessor,
  publishJobEvent,
  subscribeToJobEvents,
  enqueueJob,
  getQueueMetrics,
  closeAutomationQueue,
};
