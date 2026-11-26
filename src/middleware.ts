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

  // 2. Bad Bot & Automated Scraper Defense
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
  const geoCheck = isGeoAllowed(country);
  if (!geoCheck.allowed) {
    const res = new NextResponse(
      JSON.stringify({
        error: 'Access Denied: Geographic Security Policy',
        reason: geoCheck.reason,
      }),
      { status: 403, headers: { 'Content-Type': 'application/json' } }
    );
    return applySecurityHeaders(res);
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
