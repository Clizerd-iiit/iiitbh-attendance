import { NextRequest } from 'next/server';

// ── In-Memory Security Stores (Sliding Window & IP Jail) ──────────────────────
interface RateRecord {
  count: number;
  resetTime: number;
}

interface JailRecord {
  violations: number;
  lastViolation: number;
  jailedUntil: number;
  reason: string;
}

// Key format: `${category}:${ip}`
const rateLimitCache = new Map<string, RateRecord>();

// IP -> Jail Record
const ipJailMap = new Map<string, JailRecord>();

// Dynamic in-memory IP Blacklist / Whitelist (synced with DB)
let activeBlacklist = new Set<string>();
let activeWhitelist = new Set<string>();
let activeGeoMode: 'ALLOW_ALL' | 'BLOCK_HIGH_RISK' | 'INDIA_ONLY' = 'BLOCK_HIGH_RISK';

// High-Risk Botnet / Scanner Origin Countries
export const HIGH_RISK_COUNTRIES = ['RU', 'CN', 'KP', 'IR', 'BY', 'SC'];

// Known Malicious Vulnerability Scanners & Attack Tools
export const MALICIOUS_SECURITY_TOOLS = [
  'sqlmap', 'nikto', 'dirbuster', 'masscan', 'nmap', 'wprecon', 'havij', 'acunetix',
  'nessus', 'zgrab', 'censys', 'gobuster', 'dirb', 'wfuzz', 'hydra', 'metasploit',
  'burpcollaborator', 'shodan', 'nuclei', 'openvas', 'arachni', 'qualys'
];

// Automated Headless Scrapers & Scripted HTTP Clients
export const HEADLESS_SCRAPERS = [
  'python-requests', 'aiohttp', 'scrapy', 'libwww-perl', 'go-http-client',
  'node-fetch', 'httpclient', 'curl/', 'wget/', 'postmanruntime', 'apache-httpclient'
];

// Malicious URL Probes & Path Traversal Patterns
export const MALICIOUS_URL_PATTERNS = [
  '..', '%2e%2e', '.env', 'wp-config', 'wp-admin', 'wp-login', '/etc/passwd',
  '/proc/', '/.git/', 'phpinfo', '<script', '%3cscript', 'eval(', 'base64_decode',
  '/bin/sh', '/bin/bash', 'shell.php', 'wso.php', 'alfa.php', '.aws/credentials'
];

// Periodic Memory Cleanup (runs every 5 minutes)
if (typeof setInterval !== 'undefined') {
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, val] of rateLimitCache.entries()) {
      if (val.resetTime < now) rateLimitCache.delete(key);
    }
    for (const [ip, val] of ipJailMap.entries()) {
      if (val.jailedUntil > 0 && val.jailedUntil <= now && now - val.lastViolation > 15 * 60 * 1000) {
        ipJailMap.delete(ip);
      }
    }
    if (rateLimitCache.size > 10000) rateLimitCache.clear();
  }, 5 * 60 * 1000);
  if (timer && typeof (timer as any).unref === 'function') {
    (timer as any).unref();
  }
}

/**
 * Extracts the real client IP address from request headers.
 */
export function getIp(req: Request | NextRequest): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const firstIp = forwarded.split(',')[0].trim();
    if (firstIp && firstIp !== 'unknown') return firstIp;
  }
  const realIp = req.headers.get('x-real-ip');
  if (realIp && realIp !== 'unknown') return realIp.trim();

  const cfIp = req.headers.get('cf-connecting-ip');
  if (cfIp && cfIp !== 'unknown') return cfIp.trim();

  const clientIp = req.headers.get('x-client-ip');
  if (clientIp && clientIp !== 'unknown') return clientIp.trim();

  return '127.0.0.1';
}

/**
 * Checks if an IP is currently jailed due to persistent rate/security violations.
 */
export function checkIpJail(ip: string): { isJailed: boolean; remainingSeconds: number; reason: string } {
  // Whitelist bypasses all jails
  if (activeWhitelist.has(ip)) {
    return { isJailed: false, remainingSeconds: 0, reason: '' };
  }

  // Blacklisted IPs are permanently jailed
  if (activeBlacklist.has(ip)) {
    return { isJailed: true, remainingSeconds: 999999, reason: 'Permanently Blacklisted by SuperAdmin' };
  }

  const record = ipJailMap.get(ip);
  if (!record || record.jailedUntil <= Date.now()) {
    return { isJailed: false, remainingSeconds: 0, reason: '' };
  }

  const remainingSeconds = Math.ceil((record.jailedUntil - Date.now()) / 1000);
  return { isJailed: true, remainingSeconds, reason: record.reason };
}

/**
 * Records a rate/security violation for an IP.
 * Jails the IP for 10 minutes if violations >= 3 within 3 minutes.
 */
export function recordIpViolation(ip: string, reason: string): { isNowJailed: boolean; remainingViolations: number } {
  if (activeWhitelist.has(ip)) return { isNowJailed: false, remainingViolations: 99 };

  const now = Date.now();
  let record = ipJailMap.get(ip);

  if (!record || now - record.lastViolation > 3 * 60 * 1000) {
    record = { violations: 1, lastViolation: now, jailedUntil: 0, reason };
  } else {
    record.violations += 1;
    record.lastViolation = now;
    record.reason = reason;
  }

  const MAX_VIOLATIONS = 3;
  if (record.violations >= MAX_VIOLATIONS) {
    record.jailedUntil = now + 10 * 60 * 1000; // 10 minutes Jail
    ipJailMap.set(ip, record);
    return { isNowJailed: true, remainingViolations: 0 };
  }

  ipJailMap.set(ip, record);
  return { isNowJailed: false, remainingViolations: MAX_VIOLATIONS - record.violations };
}

/**
 * Manually unjails an IP address.
 */
export function unjailIp(ip: string) {
  ipJailMap.delete(ip);
  activeBlacklist.delete(ip);
}

/**
 * Returns all currently jailed IPs for the admin security dashboard.
 */
export function getActiveJailedIps(): { ip: string; remainingSeconds: number; reason: string; violations: number }[] {
  const now = Date.now();
  const list: { ip: string; remainingSeconds: number; reason: string; violations: number }[] = [];

  for (const [ip, rec] of ipJailMap.entries()) {
    if (rec.jailedUntil > now) {
      list.push({
        ip,
        remainingSeconds: Math.ceil((rec.jailedUntil - now) / 1000),
        reason: rec.reason,
        violations: rec.violations,
      });
    }
  }

  for (const ip of activeBlacklist) {
    if (!list.some(item => item.ip === ip)) {
      list.push({
        ip,
        remainingSeconds: 999999,
        reason: 'Permanent Blacklist',
        violations: 99,
      });
    }
  }

  return list;
}

/**
 * Multi-Tier Sliding Window Rate Limiter
 */
export function rateLimit(key: string, limit: number, windowMs: number = 60000): boolean {
  const now = Date.now();
  const record = rateLimitCache.get(key);

  if (!record || record.resetTime < now) {
    rateLimitCache.set(key, { count: 1, resetTime: now + windowMs });
    return true; // allowed
  }

  if (record.count >= limit) {
    return false; // blocked
  }

  record.count += 1;
  return true; // allowed
}

/**
 * Checks for known malicious scanner bots and unauthorized headless scrapers.
 */
export function detectBadBot(userAgent: string, pathname: string): { isBlocked: boolean; reason?: string } {
  if (!userAgent || userAgent.trim().length === 0) {
    // Block completely empty User-Agents on sensitive API & portal routes
    if (pathname.startsWith('/api/') || pathname.startsWith('/student') || pathname.startsWith('/teacher') || pathname.startsWith('/admin')) {
      return { isBlocked: true, reason: 'Empty User-Agent on protected route' };
    }
    return { isBlocked: false };
  }

  const ua = userAgent.toLowerCase();

  // 1. High-Threat Security Scanners (SQLmap, Nikto, Dirbuster, Metasploit, etc.)
  for (const tool of MALICIOUS_SECURITY_TOOLS) {
    if (ua.includes(tool)) {
      return { isBlocked: true, reason: `Known vulnerability scanner detected (${tool})` };
    }
  }

  // 2. Automated Headless Scrapers on Protected Portals & Mutating APIs
  const isProtectedPath =
    pathname.startsWith('/student') ||
    pathname.startsWith('/teacher') ||
    pathname.startsWith('/admin') ||
    pathname.startsWith('/profile') ||
    pathname.startsWith('/api/attendance') ||
    pathname.startsWith('/api/student') ||
    pathname.startsWith('/api/teacher') ||
    pathname.startsWith('/api/admin');

  if (isProtectedPath) {
    for (const scraper of HEADLESS_SCRAPERS) {
      if (ua.includes(scraper)) {
        return { isBlocked: true, reason: `Automated HTTP agent blocked on protected portal (${scraper})` };
      }
    }
  }

  return { isBlocked: false };
}

/**
 * Detects URL exploit patterns, directory traversal, and injection probes.
 */
export function detectExploitProbe(url: string): { isMalicious: boolean; matchedPattern?: string } {
  try {
    const decoded = decodeURIComponent(url).toLowerCase();
    for (const pattern of MALICIOUS_URL_PATTERNS) {
      if (decoded.includes(pattern)) {
        return { isMalicious: true, matchedPattern: pattern };
      }
    }
  } catch {
    return { isMalicious: true, matchedPattern: 'Malformed URL encoding' };
  }
  return { isMalicious: false };
}

export interface FirewallConfig {
  geo_mode: 'ALLOW_ALL' | 'BLOCK_HIGH_RISK' | 'INDIA_ONLY';
  ip_blacklist: string[];
  ip_whitelist: string[];
  bot_shield?: boolean;
  rate_limiting?: boolean;
}

let cachedFirewallConfig: FirewallConfig = {
  geo_mode: 'BLOCK_HIGH_RISK',
  ip_blacklist: [],
  ip_whitelist: [],
  bot_shield: true,
  rate_limiting: true,
};
let lastFirewallSync = 0;
const FIREWALL_SYNC_INTERVAL_MS = 15_000; // 15s cache TTL

/**
 * Extracts normalized ISO 2-letter country code from cloud edge headers or NextRequest geo.
 */
export function getGeoCountry(req: Request | NextRequest): string {
  const nextReq = req as NextRequest;
  if ((nextReq as any)?.geo?.country && typeof (nextReq as any).geo.country === 'string' && (nextReq as any).geo.country.length === 2) {
    return (nextReq as any).geo.country.toUpperCase();
  }

  const vercelCountry = req.headers.get('x-vercel-ip-country');
  if (vercelCountry && vercelCountry.length === 2) return vercelCountry.toUpperCase();

  const cfCountry = req.headers.get('cf-ipcountry');
  if (cfCountry && cfCountry.length === 2) return cfCountry.toUpperCase();

  const geoCountry = req.headers.get('x-country') || req.headers.get('x-geo-country') || req.headers.get('x-real-ip-country');
  if (geoCountry && geoCountry.length === 2) return geoCountry.toUpperCase();

  return 'UNKNOWN';
}

/**
 * Evaluates whether an incoming request country is allowed based on active Geo mode.
 */
export function isGeoAllowed(country: string, mode: 'ALLOW_ALL' | 'BLOCK_HIGH_RISK' | 'INDIA_ONLY' = activeGeoMode): { allowed: boolean; reason?: string } {
  if (mode === 'ALLOW_ALL') return { allowed: true };

  // Local development / private intranet
  if (country === 'LOCAL') return { allowed: true };

  if (mode === 'INDIA_ONLY') {
    if (country === 'IN') return { allowed: true };
    // Allow local development on localhost
    if ((country === 'UNKNOWN' || country === 'XX') && process.env.NODE_ENV !== 'production') {
      return { allowed: true };
    }
    return { allowed: false, reason: `Access restricted: Campus portal is in India-Only mode (Origin: ${country})` };
  }

  if (mode === 'BLOCK_HIGH_RISK') {
    if (HIGH_RISK_COUNTRIES.includes(country)) {
      return { allowed: false, reason: `Access restricted from high-risk exploit origin (${country})` };
    }
  }

  return { allowed: true };
}

/**
 * Updates dynamic firewall configuration from Supabase system_settings.
 */
export function updateFirewallConfig(config: {
  geo_mode?: 'ALLOW_ALL' | 'BLOCK_HIGH_RISK' | 'INDIA_ONLY';
  ip_blacklist?: string[];
  ip_whitelist?: string[];
}) {
  if (config.geo_mode) activeGeoMode = config.geo_mode;
  if (Array.isArray(config.ip_blacklist)) activeBlacklist = new Set(config.ip_blacklist);
  if (Array.isArray(config.ip_whitelist)) activeWhitelist = new Set(config.ip_whitelist);
  cachedFirewallConfig = {
    ...cachedFirewallConfig,
    geo_mode: config.geo_mode || cachedFirewallConfig.geo_mode,
    ip_blacklist: Array.isArray(config.ip_blacklist) ? config.ip_blacklist : cachedFirewallConfig.ip_blacklist,
    ip_whitelist: Array.isArray(config.ip_whitelist) ? config.ip_whitelist : cachedFirewallConfig.ip_whitelist,
  };
  lastFirewallSync = Date.now();
}

/**
 * Synchronizes firewall configuration from Supabase REST directly into Edge Middleware.
 * Caches in memory for 15 seconds to ensure zero latency impact on requests.
 */
export async function syncFirewallConfig(): Promise<FirewallConfig> {
  const now = Date.now();
  if (now - lastFirewallSync < FIREWALL_SYNC_INTERVAL_MS && cachedFirewallConfig.geo_mode) {
    return cachedFirewallConfig;
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) {
    return cachedFirewallConfig;
  }

  try {
    const res = await fetch(`${supabaseUrl}/rest/v1/system_settings?key=eq.proxyshield_config&select=value`, {
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
      },
      signal: AbortSignal.timeout(1200),
      cache: 'no-store',
    });

    if (res.ok) {
      const rows = await res.json();
      if (Array.isArray(rows) && rows[0]?.value) {
        const parsed = typeof rows[0].value === 'string' ? JSON.parse(rows[0].value) : rows[0].value;
        if (parsed.geo_mode) activeGeoMode = parsed.geo_mode;
        if (Array.isArray(parsed.ip_blacklist)) activeBlacklist = new Set(parsed.ip_blacklist);
        if (Array.isArray(parsed.ip_whitelist)) activeWhitelist = new Set(parsed.ip_whitelist);

        cachedFirewallConfig = {
          geo_mode: parsed.geo_mode || 'BLOCK_HIGH_RISK',
          ip_blacklist: Array.isArray(parsed.ip_blacklist) ? parsed.ip_blacklist : [],
          ip_whitelist: Array.isArray(parsed.ip_whitelist) ? parsed.ip_whitelist : [],
          bot_shield: parsed.bot_shield !== false,
          rate_limiting: parsed.rate_limiting !== false,
        };
        lastFirewallSync = now;
      }
    }
  } catch {
    // Non-blocking fallback to cached config
  }

  return cachedFirewallConfig;
}
