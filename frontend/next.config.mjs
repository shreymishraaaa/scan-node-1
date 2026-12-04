/** @type {import('next').NextConfig} */

// In production the browser calls this site's own /api path and Next.js forwards it to the
// backend (BACKEND_URL). The login cookie then belongs to the frontend's domain, which Safari /
// iOS accept; a cookie set directly by a different *.onrender.com domain would be blocked.
const backendUrl = process.env.BACKEND_URL?.replace(/\/+$/, '');

const nextConfig = {
  reactStrictMode: true,
  async rewrites() {
    return backendUrl ? [{ source: '/api/:path*', destination: `${backendUrl}/api/:path*` }] : [];
  },
};

export default nextConfig;
