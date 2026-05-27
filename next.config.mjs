/** @type {import('next').NextConfig} */
const nextConfig = {
  serverExternalPackages: ['googleapis', '@slack/web-api', '@notionhq/client'],
}

export default nextConfig
