/** @type {import('next').NextConfig} */
const config = {
  experimental: {cpus: 1},
  async rewrites() {
    const api = process.env.API_URL || 'http://localhost:8000';
    return [{source: '/api/:path*', destination: `${api}/api/:path*`}];
  },
};

export default config;
