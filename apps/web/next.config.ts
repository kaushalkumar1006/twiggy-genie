import type { NextConfig } from "next";

const apiOrigin = new URL(process.env.TWIGGY_API_URL ?? "http://localhost:4000");
if (apiOrigin.username || apiOrigin.password || (process.env.VERCEL && apiOrigin.protocol !== "https:")) {
  throw new Error("Set TWIGGY_API_URL to the public HTTPS API origin on Vercel");
}

const nextConfig: NextConfig = {
  // Allow quiet intervals between MCP results on hosted databases.
  experimental: { proxyTimeout: 120_000 },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${apiOrigin.origin}/api/:path*` }];
  },
};

export default nextConfig;
