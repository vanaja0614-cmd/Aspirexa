'use strict';

// Small dependency-free fixed-window rate limiter.
//
// IMPORTANT LIMITATION: buckets live in process memory. A deployment with more
// than one backend instance, or a process restart, starts with empty counters.
// This is documented in DEPLOYMENT.md; it is not distributed protection.

class RateLimiter {
  constructor(options) {
    const opts = options || {};
    this.name = String(opts.name || 'limiter');
    this.limit = Math.max(1, Math.floor(Number(opts.limit) || 10));
    this.windowMs = Math.max(1000, Math.floor(Number(opts.windowMs) || 60 * 1000));
    this.maxKeys = Math.max(100, Math.floor(Number(opts.maxKeys) || 10000));
    this.buckets = new Map();
  }

  prune(now) {
    if (this.buckets.size <= this.maxKeys) return;
    for (const [key, entry] of this.buckets) {
      if (now - entry.startedAt >= this.windowMs) this.buckets.delete(key);
    }
    // Still too large: drop the oldest entries to bound memory under abuse.
    if (this.buckets.size > this.maxKeys) {
      const overflow = this.buckets.size - this.maxKeys;
      let removed = 0;
      for (const key of this.buckets.keys()) {
        this.buckets.delete(key);
        if (++removed >= overflow) break;
      }
    }
  }

  entry(key, now) {
    const current = this.buckets.get(key);
    if (!current) return null;
    if (now - current.startedAt >= this.windowMs) {
      this.buckets.delete(key);
      return null;
    }
    return current;
  }

  /** Inspect a bucket without incrementing it. */
  peek(key) {
    const now = Date.now();
    const current = this.entry(String(key || ''), now);
    const count = current ? current.count : 0;
    return {
      name: this.name,
      limited: count >= this.limit,
      count,
      limit: this.limit,
      remaining: Math.max(0, this.limit - count),
      retryAfterMs: current ? Math.max(0, current.startedAt + this.windowMs - now) : 0
    };
  }

  /** Record one attempt and return the resulting state. */
  hit(key) {
    const now = Date.now();
    const normalized = String(key || '');
    let current = this.entry(normalized, now);
    if (!current) {
      current = { startedAt: now, count: 0 };
      this.buckets.set(normalized, current);
    }
    current.count += 1;
    this.prune(now);
    return {
      name: this.name,
      limited: current.count > this.limit,
      count: current.count,
      limit: this.limit,
      remaining: Math.max(0, this.limit - current.count),
      retryAfterMs: Math.max(0, current.startedAt + this.windowMs - now)
    };
  }

  reset(key) {
    this.buckets.delete(String(key || ''));
  }

  clear() {
    this.buckets.clear();
  }
}

function envInt(env, name, fallback) {
  const value = Number((env || {})[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function createLimiters(env) {
  const windowMs = envInt(env, 'RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000);
  const adminWindowMs = envInt(env, 'RATE_LIMIT_ADMIN_WINDOW_MS', 60 * 1000);
  return {
    loginIp: new RateLimiter({ name: 'login-ip', limit: envInt(env, 'RATE_LIMIT_LOGIN_IP', 20), windowMs }),
    loginAccount: new RateLimiter({ name: 'login-account', limit: envInt(env, 'RATE_LIMIT_LOGIN_ACCOUNT', 8), windowMs }),
    registerIp: new RateLimiter({ name: 'register-ip', limit: envInt(env, 'RATE_LIMIT_REGISTER_IP', 10), windowMs }),
    registerAccount: new RateLimiter({ name: 'register-account', limit: envInt(env, 'RATE_LIMIT_REGISTER_ACCOUNT', 5), windowMs }),
    adminIp: new RateLimiter({ name: 'admin-login-ip', limit: envInt(env, 'RATE_LIMIT_ADMIN_IP', 10), windowMs: adminWindowMs }),
    forgotIp: new RateLimiter({ name: 'forgot-ip', limit: envInt(env, 'RATE_LIMIT_FORGOT_IP', 5), windowMs }),
    forgotAccount: new RateLimiter({ name: 'forgot-account', limit: envInt(env, 'RATE_LIMIT_FORGOT_ACCOUNT', 3), windowMs }),
    resetIp: new RateLimiter({ name: 'reset-ip', limit: envInt(env, 'RATE_LIMIT_RESET_IP', 10), windowMs }),
    resetToken: new RateLimiter({ name: 'reset-token', limit: envInt(env, 'RATE_LIMIT_RESET_TOKEN', 5), windowMs })
  };
}

module.exports = { RateLimiter, createLimiters };
