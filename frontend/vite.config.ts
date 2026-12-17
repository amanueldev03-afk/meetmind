import { fileURLToPath } from 'node:url';
import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ command, mode }) => {
  const configuredApiUrl = loadEnv(mode, process.cwd(), 'VITE_').VITE_API_URL?.trim();
  if (command === 'build') {
    if (!configuredApiUrl) {
      throw new Error('VITE_API_URL must be set to the HTTPS API origin before building for production.');
    }

    let apiUrl: URL;
    try {
      apiUrl = new URL(configuredApiUrl);
    } catch {
      throw new Error('VITE_API_URL must be a valid absolute HTTPS API origin.');
    }
    if (
      apiUrl.protocol !== 'https:' ||
      apiUrl.username ||
      apiUrl.password ||
      apiUrl.pathname !== '/' ||
      apiUrl.search ||
      apiUrl.hash
    ) {
      throw new Error('VITE_API_URL must contain only an HTTPS API origin in production builds.');
    }
  }

  return {
    plugins: [react(), tailwindcss()],
    server: {
      allowedHosts: ['.ngrok-free.app', '.ngrok-free.dev'],
      proxy: {
        '/api': {
          target: 'http://localhost:4000',
          changeOrigin: true,
        },
      },
    },
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
  };
});
