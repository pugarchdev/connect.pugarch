import { getRedisClient, isRedisConnected } from '../config/redis';
import { IChatbotFlow } from '../models/ChatbotFlow';
import { logger } from '../config/logger';

const FLOW_CACHE_TTL = 10 * 60; // 10 minutes in seconds
const L1_FLOW_CACHE_TTL_MS = 60 * 1000; // 60 seconds in memory
const L1_FLOW_CACHE_MAX_SIZE = 500;

interface L1FlowEntry {
  flow: IChatbotFlow;
  expiresAt: number;
}

const l1FlowCache = new Map<string, L1FlowEntry>();

function buildFlowKey(companyId: string, trigger: string): string {
  return `${companyId}:${trigger.toLowerCase().trim()}`;
}

function setL1Flow(key: string, flow: IChatbotFlow): void {
  const now = Date.now();
  if (l1FlowCache.size >= L1_FLOW_CACHE_MAX_SIZE && !l1FlowCache.has(key)) {
    // Evict expired entries first, then oldest if still full
    for (const [k, entry] of l1FlowCache.entries()) {
      if (entry.expiresAt <= now) {
        l1FlowCache.delete(k);
      }
    }
    if (l1FlowCache.size >= L1_FLOW_CACHE_MAX_SIZE) {
      const oldestKey = l1FlowCache.keys().next().value;
      if (oldestKey !== undefined) {
        l1FlowCache.delete(oldestKey);
      }
    }
  }
  l1FlowCache.set(key, { flow, expiresAt: now + L1_FLOW_CACHE_TTL_MS });
}

export class FlowCacheService {
  /**
   * Get a flow from L1 memory cache, falling back to Redis cache
   */
  static async getCachedFlow(companyId: string, trigger: string): Promise<IChatbotFlow | null> {
    const key = buildFlowKey(companyId, trigger);
    const l1Entry = l1FlowCache.get(key);
    if (l1Entry) {
      if (l1Entry.expiresAt > Date.now()) {
        return l1Entry.flow;
      }
      l1FlowCache.delete(key);
    }

    const redis = getRedisClient();
    if (!redis || !isRedisConnected()) return null;

    try {
      const cacheKey = `flow_cache:${key}`;
      const cached = await redis.get(cacheKey);
      
      if (cached) {
        const parsed = JSON.parse(cached) as IChatbotFlow;
        setL1Flow(key, parsed);
        return parsed;
      }
    } catch (error) {
      logger.error('❌ Error reading flow from Redis cache:', error);
    }
    return null;
  }

  /**
   * Set a flow in L1 memory cache and Redis cache
   */
  static async cacheFlow(companyId: string, trigger: string, flow: IChatbotFlow): Promise<void> {
    if (!flow) return;
    const key = buildFlowKey(companyId, trigger);
    setL1Flow(key, flow);

    const redis = getRedisClient();
    if (!redis || !isRedisConnected()) return;

    try {
      const cacheKey = `flow_cache:${key}`;
      await redis.setex(cacheKey, FLOW_CACHE_TTL, JSON.stringify(flow));
    } catch (error) {
      logger.error('❌ Error saving flow to Redis cache:', error);
    }
  }

  /**
   * Invalidate flow cache for a company (L1 memory + Redis)
   * Useful when a flow is updated via dashboard
   */
  static async invalidateCompanyCache(companyId: string): Promise<void> {
    const prefix = `${companyId}:`;
    for (const key of l1FlowCache.keys()) {
      if (key.startsWith(prefix)) {
        l1FlowCache.delete(key);
      }
    }

    const redis = getRedisClient();
    if (!redis || !isRedisConnected()) return;

    try {
      const pattern = `flow_cache:${companyId}:*`;
      const keys = await redis.keys(pattern);
      if (keys.length > 0) {
        await redis.del(...keys);
        logger.info(`🧹 Invalidated ${keys.length} cached flows for company ${companyId}`);
      }
    } catch (error) {
      logger.error('❌ Error invalidating flow cache:', error);
    }
  }
}
