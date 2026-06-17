import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  typescript: {
    ignoreBuildErrors: true,
  },
  reactStrictMode: false,
  // Allow the Z.ai preview domain to talk to the dev server without
  // triggering cross-origin warnings in development.
  allowedDevOrigins: ["*.space-z.ai"],
};

export default nextConfig;
