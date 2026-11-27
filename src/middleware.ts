import { withAuth } from 'next-auth/middleware';
import { NextRequest, NextResponse } from 'next/server';
import {
  getIp,
  checkIpJail,
  recordIpViolation,
  detectBadBot,
  detectExploitProbe,
  getGeoCountry,
  isGeoAllowed,
  rateLimit,
  syncFirewallConfig,
} from '@/lib/rate-limit';

/**
 * Injects hardened OWASP security headers into every response.
 */
function applySecurityHeaders(res: NextResponse): NextResponse {
  res.headers.set('X-Frame-Options', 'SAMEORIGIN');
  res.headers.set('X-Content-Type-Options', 'nosniff');
  res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.headers.set('X-XSS-Protection', '1; mode=block');
  res.headers.set('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=()');
  res.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  res.headers.set('X-DNS-Prefetch-Control', 'on');
  return res;
}

const authMiddleware = withAuth(
  function middleware(req) {
    const token    = req.nextauth.token;
    const pathname = req.nextUrl.pathname;
    const role     = token?.role as string;

    if (pathname === '/profile/setup' || pathname === '/pending-verification') {
      return NextResponse.next();
    }

    // Account active & verification status checks for portal users
    if ((token?.isActive === false || (token as any)?.isSuspended) && role !== 'superadmin') {
      return NextResponse.redirect(new URL('/auth/error?error=account_suspended', req.url));
    }
    if (!token?.profileCompleted && role !== 'superadmin') {
      return NextResponse.redirect(new URL('/profile/setup', req.url));
    }
    if (token?.verificationStatus === 'pending' && role !== 'superadmin') {
      return NextResponse.redirect(new URL('/pending-verification', req.url));
    }
    if (token?.verificationStatus === 'rejected' && role !== 'superadmin') {
      return NextResponse.redirect(new URL('/auth/error?error=account_rejected', req.url));
    }

    // Role-based portal route protection
    const isPseudoadmin = !!token?.isPseudoadmin;

    // Pseudoadmin allowed routes
    if (isPseudoadmin && (
      pathname === '/admin/dashboard' ||
      pathname.startsWith('/admin/verify') ||
      pathname.startsWith('/admin/announcements') ||
      pathname.startsWith('/admin/users') ||
      pathname.startsWith('/admin/subjects') ||
      pathname.startsWith('/admin/logs') ||
      pathname.startsWith('/admin/inbox')
    )) {
      return NextResponse.next();
    }

    // Teachers can view /admin/logs, /admin/verify, /admin/appoint
    if (pathname.startsWith('/admin/logs') && ['student', 'teacher', 'superadmin'].includes(role)) {
      return NextResponse.next();
    }
    if (pathname.startsWith('/admin/verify') && ['teacher', 'superadmin'].includes(role)) {
      return NextResponse.next();
    }
    if (pathname.startsWith('/admin/appoint') && ['teacher', 'superadmin'].includes(role)) {
      return NextResponse.next();
    }
    if (pathname.startsWith('/admin') && role !== 'superadmin') {
      return NextResponse.redirect(new URL('/auth/error?error=forbidden', req.url));
    }
    if (pathname.startsWith('/teacher') && role !== 'teacher' && role !== 'superadmin') {
      return NextResponse.redirect(new URL('/auth/error?error=forbidden', req.url));
    }
    if (pathname.startsWith('/student') && role !== 'student' && role !== 'superadmin') {
      return NextResponse.redirect(new URL('/auth/error?error=forbidden', req.url));
    }

    return NextResponse.next();
  },
  {
    callbacks: {
      authorized: ({ token }) => !!token,
    },
  }
);

export default async function middleware(req: NextRequest) {
  const pathname = req.nextUrl.pathname;
  const clientIp = getIp(req);

  // Sync dynamic firewall & geo-defense config from Supabase (cached for 15s)
  const firewallCfg = await syncFirewallConfig();
  const isWhitelisted = firewallCfg.ip_whitelist.includes(clientIp);

  if (!isWhitelisted) {
    // 0. Explicit IP Blacklist
    if (firewallCfg.ip_blacklist.includes(clientIp)) {
      const res = new NextResponse(
        JSON.stringify({ error: 'Access Denied: IP address blacklisted by administrator' }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
      return applySecurityHeaders(res);
    }

    // 1. IP Jail Check (Blocks persistent flooders, attackers, and manually blacklisted IPs)
    const jail = checkIpJail(clientIp);
    if (jail.isJailed) {
      const res = new NextResponse(
        JSON.stringify({
          error: 'Too Many Requests: IP Restricted by ProxyShield',
          message: `Your IP has been restricted (${jail.reason}). Please try again in ${jail.remainingSeconds}s.`,
        }),
        {
          status: 429,
          headers: {
            'Content-Type': 'application/json',
            'Retry-After': String(jail.remainingSeconds),
          },
        }
      );
      return applySecurityHeaders(res);
    }

    // 2. Bad Bot & Automated Scraper Defense (if enabled)
    if (firewallCfg.bot_shield !== false) {
      const userAgent = req.headers.get('user-agent') || '';
      const botCheck = detectBadBot(userAgent, pathname);
      if (botCheck.isBlocked) {
        recordIpViolation(clientIp, botCheck.reason || 'Bad Bot / Vulnerability Scanner');
        const res = new NextResponse(
          JSON.stringify({
            error: 'Access Denied: Automated Scanner or Bot Detected',
            reason: botCheck.reason,
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        );
        return applySecurityHeaders(res);
      }
    }

    // 3. Path Traversal & Exploit Probe Blocker
    const probeCheck = detectExploitProbe(req.url);
    if (probeCheck.isMalicious) {
      recordIpViolation(clientIp, `Exploit Probe: ${probeCheck.matchedPattern}`);
      const res = new NextResponse(
        JSON.stringify({
          error: 'Access Denied: Malicious Request Pattern Detected',
          pattern: probeCheck.matchedPattern,
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
      return applySecurityHeaders(res);
    }

    // 4. Geo-Defense & Country Origin Shield
    const country = getGeoCountry(req);
    const geoCheck = isGeoAllowed(country, firewallCfg.geo_mode);
    if (!geoCheck.allowed) {
      const isHtml = req.headers.get('accept')?.includes('text/html') && !pathname.startsWith('/api/');
      if (isHtml) {
        const countryFlag = country === 'JP' ? '🇯🇵' : country === 'US' ? '🇺🇸' : '🌐';
        const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Access Restricted — IIIT Bhagalpur AMS</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0f172a; color: #f8fafc; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 20px; box-sizing: border-box; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 16px; padding: 36px 32px; max-width: 480px; width: 100%; text-align: center; box-shadow: 0 25px 50px -12px rgba(0,0,0,0.5); }
    .icon { font-size: 48px; margin-bottom: 16px; }
    h1 { font-size: 20px; margin: 0 0 8px 0; color: #ef4444; font-weight: 700; }
    p { font-size: 14px; color: #94a3b8; line-height: 1.6; margin: 0 0 20px 0; }
    .badge { display: inline-block; background: #334155; color: #cbd5e1; padding: 6px 14px; border-radius: 9999px; font-size: 12px; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-weight: 600; margin-bottom: 24px; border: 1px solid #475569; }
    .footer { font-size: 11px; color: #64748b; border-top: 1px solid #334155; padding-top: 16px; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">🌍🔒</div>
    <h1>Geographic Access Restricted</h1>
    <p>This campus portal is currently operating in <strong>India-Only Security Mode</strong>. Access from international networks (${country}) is restricted under campus cybersecurity policy.</p>
    <div class="badge">Detected Origin: ${country} ${countryFlag} • ProxyShield Protected</div>
    <div class="footer">IIIT Bhagalpur Attendance Management System • Security Perimeter</div>
  </div>
</body>
</html>`;
        const res = new NextResponse(html, {
          status: 403,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
        return applySecurityHeaders(res);
      }

      const res = new NextResponse(
        JSON.stringify({
          error: 'Access Denied: Geographic Security Policy',
          reason: geoCheck.reason,
          country,
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
      return applySecurityHeaders(res);
    }
  }

  // 5. Multi-Tiered DDoS & Brute-Force Rate Limiting
  let limit = 180; // default global requests/min
  let category = 'GLOBAL';

  if (pathname.startsWith('/api/attendance/mark')) {
    limit = 15;
    category = 'ATTENDANCE_MARK';
  } else if (pathname.startsWith('/api/auth')) {
    limit = 20;
    category = 'AUTH';
  } else if (pathname.startsWith('/api/student/face') || pathname.startsWith('/api/teacher/students/face')) {
    limit = 15;
    category = 'FACE_SYNC';
  } else if (pathname.startsWith('/api/')) {
    limit = 60;
    category = 'API_GENERAL';
  }

  const isAllowed = rateLimit(`${category}:${clientIp}`, limit, 60000);
  if (!isAllowed) {
    const v = recordIpViolation(clientIp, `Rate Limit Exceeded on ${category}`);
    const res = new NextResponse(
      JSON.stringify({
        error: 'Rate Limit Exceeded',
        message: v.isNowJailed
          ? 'Too many rapid requests. Your IP has been temporarily restricted for 10 minutes.'
          : 'High request rate detected. Please wait a moment before trying again.',
      }),
      {
        status: 429,
        headers: {
          'Content-Type': 'application/json',
          'Retry-After': '60',
        },
      }
    );
    return applySecurityHeaders(res);
  }

  // 6. Cross-Origin Request Forgery (CSRF) Guard on Mutating API Requests
  if (
    pathname.startsWith('/api/') &&
    !pathname.startsWith('/api/auth') &&
    ['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method)
  ) {
    const origin = req.headers.get('origin');
    if (origin) {
      try {
        const originHost = new URL(origin).host;
        const requestHost = req.headers.get('host') || req.nextUrl.host;
        if (originHost !== requestHost) {
          const res = new NextResponse(
            JSON.stringify({ error: 'CSRF Protection: Cross-origin request rejected' }),
            { status: 403, headers: { 'Content-Type': 'application/json' } }
          );
          return applySecurityHeaders(res);
        }
      } catch {
        const res = new NextResponse('Invalid Origin Header', { status: 400 });
        return applySecurityHeaders(res);
      }
    }
  }

  // 7. Portal routes require NextAuth session authentication
  const isProtectedPortal = [
    '/student', '/teacher', '/admin', '/profile', '/pending-verification', '/directory'
  ].some(prefix => pathname.startsWith(prefix));

  if (isProtectedPortal) {
    const authRes = await (authMiddleware as any)(req);
    return applySecurityHeaders(authRes || NextResponse.next());
  }

  // 8. Public routes, homepage, API handlers, and unmatched routes
  return applySecurityHeaders(NextResponse.next());
}

export const config = {
  matcher: [
    /*
     * Match all request paths except static files, images, sounds, models, service workers:
     */
    '/((?!_next/static|_next/image|favicon.ico|manifest.json|robots.txt|sitemap.xml|models/|sw.js|workbox-.*\\.js|.*\\.(?:svg|png|jpg|jpeg|webp|ico|woff|woff2)$).*)',
  ],
};
