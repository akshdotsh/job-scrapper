import { existsSync } from 'node:fs';
import path from 'node:path';
import type { NextConfig } from 'next';

// Next only reads .env files from apps/web. The repo keeps one .env at the root (shared with
// the worker), so load it here. Variables already set in the process environment win.
const rootEnv = path.resolve(process.cwd(), '../../.env');
if (existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
}

const nextConfig: NextConfig = {
  // Workspace packages export raw TypeScript.
  transpilePackages: [
    '@branchroles/adapters',
    '@branchroles/agent',
    '@branchroles/crawler',
    '@branchroles/db',
    '@branchroles/normalizer',
  ],
  serverExternalPackages: ['postgres', 'playwright'],
  poweredByHeader: false,
  experimental: {
    // The resume upload on /profile accepts PDFs up to 5 MB.
    serverActions: { bodySizeLimit: '6mb' },
  },
};

export default nextConfig;
