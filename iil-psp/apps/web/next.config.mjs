/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: false, // avoids double socket connections in dev
  eslint: { ignoreDuringBuilds: true },
  typescript: { ignoreBuildErrors: false },
};
export default nextConfig;
