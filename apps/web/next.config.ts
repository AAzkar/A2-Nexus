import type { NextConfig } from "next";

// allowedDevOrigins lets `next dev -H 0.0.0.0` (see package.json's `dev:lan`
// script) accept requests from other devices on the LAN during a demo —
// Next.js otherwise blocks cross-origin dev requests by default.
const nextConfig: NextConfig = {
  allowedDevOrigins: process.env.NEXT_DEV_LAN_ORIGIN
    ? [process.env.NEXT_DEV_LAN_ORIGIN]
    : [],
};

export default nextConfig;
