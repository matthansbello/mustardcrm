/**
 * Security headers for every response (CRM, workspace, public share pages and API routes).
 * Deliberately conservative: anti-framing, MIME sniffing, referrer leakage and HSTS. A full
 * script/connect CSP is left for a separate change: Firebase Auth popups, Google APIs, the
 * collab WebSocket and editor embeds all need entries, and it needs browser testing.
 */
const securityHeaders = [
  // Nobody may frame the app (clickjacking on Share, Publish, Delete forever, Team…).
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'" },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // Page URLs carry page ids and share tokens: don't send them to other sites.
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
  // Browsers ignore HSTS over plain http, so this is harmless in local development.
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ['gsap'],
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      // The workspace service worker (PWA): always revalidated, so a fix reaches people on
      // their next visit instead of after the HTTP cache expires.
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Content-Type', value: 'application/javascript; charset=utf-8' },
        ],
      },
    ];
  },
};

export default nextConfig;
