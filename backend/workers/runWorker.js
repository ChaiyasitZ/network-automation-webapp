import { startAutomationWorker, stopAutomationWorker } from './automationWorker.js';
import { registerScheduledJobs } from '../queues/scheduledJobs.js';
import { closeAutomationQueue } from '../queues/automationQueue.js';
import { closeRedisConnections } from '../lib/redis.js';
import sshService from '../services/sshService.js';

console.log('🚀 Starting standalone Network Automation Worker process...');
startAutomationWorker();
registerScheduledJobs().catch((err) => {
  console.error('❌ Failed to register scheduled jobs:', err.message);
});

async function shutdown(signal) {
  console.log(`🛑 Worker received ${signal}, shutting down gracefully...`);
  try {
    await stopAutomationWorker();
    await closeAutomationQueue();
    await closeRedisConnections();
    sshService.disconnectAll?.();
    sshService.shutdown?.();
    console.log('✅ Worker shutdown complete');
    process.exit(0);
  } catch (err) {
    console.error('❌ Worker shutdown error:', err);
    process.exit(1);
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
