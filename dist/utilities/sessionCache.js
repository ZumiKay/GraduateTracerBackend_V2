"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SessionCache = void 0;
class SessionCache {
    cache = new Map();
    TTL = 2 * 60 * 1000; // 2 minutes TTL
    MAX_SIZE = 1000; // Maximum cache size
    /**
     * Get cached session data
     */
    get(sessionId) {
        const cached = this.cache.get(sessionId);
        if (!cached) {
            return null;
        }
        // Check if cache entry is still valid
        const now = Date.now();
        if (now - cached.cachedAt > this.TTL) {
            this.cache.delete(sessionId);
            return null;
        }
        return cached;
    }
    /**
     * Set session data in cache
     */
    set(sessionId, data) {
        if (this.cache.size >= this.MAX_SIZE) {
            // Remove oldest entry
            const firstKey = this.cache.keys().next().value;
            if (firstKey) {
                this.cache.delete(firstKey);
            }
        }
        this.cache.set(sessionId, {
            ...data,
            cachedAt: Date.now(),
        });
    }
    /**
     * Invalidate a specific session
     */
    invalidate(sessionId) {
        this.cache.delete(sessionId);
    }
    /**
     * Invalidate every cached session of one user (after a password change)
     */
    invalidateUser(userId) {
        for (const [sessionId, cached] of this.cache) {
            if (cached.userId === userId)
                this.cache.delete(sessionId);
        }
    }
    /**
     * Clear all cached sessions
     */
    clear() {
        this.cache.clear();
    }
    /**
     * Get cache statistics
     */
    getStats() {
        return {
            size: this.cache.size,
            maxSize: this.MAX_SIZE,
            ttl: this.TTL,
        };
    }
    /**
     * Cleanup expired entries (run periodically)
     */
    cleanup() {
        const now = Date.now();
        let removed = 0;
        for (const [key, value] of this.cache.entries()) {
            if (now - value.cachedAt > this.TTL) {
                this.cache.delete(key);
                removed++;
            }
        }
        return removed;
    }
}
exports.SessionCache = SessionCache;
// Singleton instance
const sessionCache = new SessionCache();
// Run cleanup every 5 minutes
setInterval(() => {
    const removed = sessionCache.cleanup();
    if (removed > 0) {
        console.log(`[SessionCache] Cleaned up ${removed} expired entries`);
    }
}, 5 * 60 * 1000).unref();
exports.default = sessionCache;
