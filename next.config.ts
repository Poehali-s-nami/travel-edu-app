import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_VIDEO_PILOT:
      process.env.NEXT_PUBLIC_VIDEO_PILOT ??
      (process.env.CF_PAGES === "1" && process.env.CF_PAGES_BRANCH === "main" ? "1" : "0"),
    NEXT_PUBLIC_CRM_BACKGROUND_IMPORT:
      process.env.NEXT_PUBLIC_CRM_BACKGROUND_IMPORT ??
      (process.env.CF_PAGES === "1" && process.env.CF_PAGES_BRANCH === "main" ? "1" : "0")
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()"
          }
        ]
      }
    ];
  },
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "**"
      }
    ]
  }
};

export default nextConfig;
