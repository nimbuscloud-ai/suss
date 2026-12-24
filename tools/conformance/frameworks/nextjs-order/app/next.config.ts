import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async rewrites() {
    return [
      {
        source: "/api/legacy-items/:id",
        destination: "/api/items/:id",
      },
    ];
  },
  async redirects() {
    return [
      {
        source: "/api/old-docs",
        destination: "/api/docs/latest",
        permanent: false,
      },
      {
        source: "/api/moved-docs",
        destination: "/api/docs/latest",
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
