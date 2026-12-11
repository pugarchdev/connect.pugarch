/** @type {import('next').NextConfig} */
const backendApiUrl =
  process.env.NEXT_PUBLIC_API_URL ||
  'https://connect-pugarch-backend.vercel.app/api';
const backendOrigin = backendApiUrl.replace(/\/api\/?$/, '').replace(/\/+$/, '');

const nextConfig = {
  output: 'standalone',
  reactStrictMode: true,
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "storage.googleapis.com",
      },
    ],
  },
  async rewrites() {
    return [
      {
        source: '/webhook/voice-hub',
        destination: `${backendOrigin}/webhook/voice-hub`,
      },
      {
        source: '/api/webhook/voice-hub',
        destination: `${backendOrigin}/api/webhook/voice-hub`,
      },
    ];
  },
};

module.exports = nextConfig;
