import type { NextConfig } from "next";

const apiOrigin = process.env.TWIGGY_API_URL ?? "http://localhost:4000";

const nextConfig: NextConfig = {
  // Allow quiet intervals between MCP results on hosted databases.
  experimental: { proxyTimeout: 120_000 },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${apiOrigin}/api/:path*` }];
  },
};

export default nextConfig;
