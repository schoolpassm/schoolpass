const pkg = require("./package.json");

// 사이드바 버전 표시용 — Vercel 배포 시 커밋 해시가 자동으로 들어오고, 빌드 시각은 한국시간(KST)으로 고정
const kst = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString();

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  env: {
    NEXT_PUBLIC_APP_VERSION: pkg.version,
    NEXT_PUBLIC_APP_COMMIT: (process.env.VERCEL_GIT_COMMIT_SHA || "").slice(0, 7),
    NEXT_PUBLIC_APP_BUILD_AT: `${kst.slice(0, 10)} ${kst.slice(11, 16)}`,
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "firebasestorage.googleapis.com" },
      { protocol: "https", hostname: "lh3.googleusercontent.com" },
    ],
  },
};

module.exports = nextConfig;
