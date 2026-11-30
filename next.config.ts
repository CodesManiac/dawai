import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Keep Turbopack scoped to this project even when a lockfile exists in a
  // parent directory. Prevents it from walking up to an unrelated workspace.
  turbopack: {
    root: process.cwd(),
  },
  experimental: {
    // Keep development/build reminders on the security policy. This setting
    // only controls upgrade reminders and the default `next upgrade --agent`
    // policy; it does not upgrade the app automatically.
    agentUpgrade: "security",
  },
  logging: {
    // Browser console forwarding wrote full page URLs, including Supabase
    // implicit-flow auth fragments, to `.next/dev/logs`. Keep browser output in
    // the browser and never persist it to a local log file.
    browserToTerminal: false,
    // Server Action arguments can contain passwords and form fields.
    serverFunctions: false,
    // Never include query strings (PKCE codes, signed URLs) in fetch logs.
    fetches: { fullUrl: false },
    // Auth callback URLs carry a one-time PKCE code.
    incomingRequests: { ignore: [/\/auth\/callback/] },
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
