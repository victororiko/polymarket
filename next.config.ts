import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingExcludes: {
    "*": ["creds.txt", "**/creds.txt", ".env*", "**/.env*"],
  },
  poweredByHeader: false,
};

export default nextConfig;
