import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async headers() {
    return ['/preview/:path*', '/invite/:path*', '/guest/:path*', '/extension/:path*', '/api/extension/:path*', '/oauth/:path*', '/api/mcp'].map(source => ({
      source,
      headers: [
        { key: 'Referrer-Policy', value: 'no-referrer' },
        { key: 'Cache-Control', value: 'private, no-store' },
      ],
    }));
  },
};

export default nextConfig;
