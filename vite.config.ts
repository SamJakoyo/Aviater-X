import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

const cleanBuildEnv = (val?: string): string => {
  if (!val) return '';
  let s = val.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  return s.replace(/[\r\n]+/g, '');
};

const extractSupabaseUrlFromJwt = (jwt?: string): string => {
  const token = cleanBuildEnv(jwt);
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return '';
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    const payload = JSON.parse(json) as { ref?: unknown; iss?: unknown };
    const ref = typeof payload.ref === 'string' ? payload.ref.trim().toLowerCase() : '';
    if (/^[a-z0-9-]{8,40}$/.test(ref)) {
      return `https://${ref}.supabase.co`;
    }
  } catch {
    // Non-JWT publishable key (e.g. sb_publishable_...)
  }
  return '';
};

const normalizeSupabaseUrl = (raw?: string): string => {
  const cleaned = cleanBuildEnv(raw).replace(/\/+$/, '');
  if (!cleaned) return '';
  const dashMatch = cleaned.match(/supabase\.com\/dashboard\/project\/([a-z0-9-]{8,40})/i);
  if (dashMatch?.[1]) {
    return `https://${dashMatch[1].toLowerCase()}.supabase.co`;
  }
  if (/^[a-z0-9-]{12,32}$/i.test(cleaned)) {
    return `https://${cleaned.toLowerCase()}.supabase.co`;
  }
  if (!cleaned.startsWith('http://') && !cleaned.startsWith('https://') && cleaned.includes('.supabase.co')) {
    return `https://${cleaned}`;
  }
  return cleaned;
};

export default defineConfig(() => {
  const publicSupabaseAnonKey = cleanBuildEnv(
    process.env.VITE_SUPABASE_ANON_KEY ||
      process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
      process.env.VITE_SUPABASE_PUBLISHABLE_DEFAULT_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY ||
      process.env.PUBLIC_SUPABASE_ANON_KEY ||
      process.env.SUPABASE_ANON_KEY ||
      process.env.SUPABASE_PUBLISHABLE_KEY ||
      process.env.SUPABASE_PUBLISHABLE_DEFAULT_KEY ||
      '',
  );

  const explicitUrl = normalizeSupabaseUrl(
    process.env.VITE_SUPABASE_URL ||
      process.env.NEXT_PUBLIC_SUPABASE_URL ||
      process.env.PUBLIC_SUPABASE_URL ||
      process.env.SUPABASE_URL ||
      process.env.SUPABASE_PROJECT_URL ||
      process.env.SUPABASE_API_URL ||
      process.env.SUPABASE_URI ||
      process.env.VITE_SUPABASE_PROJECT_URL ||
      process.env.NEXT_PUBLIC_SUPABASE_PROJECT_URL ||
      process.env.SUPABASE_PROJECT_REF ||
      process.env.SUPABASE_PROJECT_ID ||
      '',
  );

  const publicSupabaseUrl =
    explicitUrl.startsWith('https://')
      ? explicitUrl
      : extractSupabaseUrlFromJwt(publicSupabaseAnonKey) ||
        extractSupabaseUrlFromJwt(
          process.env.SUPABASE_SERVICE_ROLE_KEY ||
            process.env.SUPABASE_SERVICE_KEY ||
            process.env.SUPABASE_SECRET_KEY,
        );

  return {
    envPrefix: ['VITE_', 'NEXT_PUBLIC_', 'PUBLIC_'],
    define: {
      __SUPABASE_PUBLIC_URL__: JSON.stringify(publicSupabaseUrl),
      __SUPABASE_PUBLIC_ANON_KEY__: JSON.stringify(publicSupabaseAnonKey),
    },
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'vendor-react',
                test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
                priority: 30,
              },
              {
                name: 'vendor-firebase',
                test: /node_modules[\\/](@?firebase)[\\/]/,
                priority: 25,
              },
              {
                name: 'vendor-supabase',
                test: /node_modules[\\/]@supabase[\\/]/,
                priority: 25,
              },
              {
                name: 'vendor-charts',
                test: /node_modules[\\/](recharts|d3-[^\\/]+|victory-vendor)[\\/]/,
                priority: 25,
              },
              {
                name: 'vendor-motion',
                test: /node_modules[\\/](framer-motion|motion-dom|motion-utils)[\\/]/,
                priority: 25,
              },
              {
                name: 'vendor-icons',
                test: /node_modules[\\/]lucide-react[\\/]/,
                priority: 20,
              },
            ],
          },
        },
      },
    },
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
