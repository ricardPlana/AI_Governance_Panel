import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * A stand-in for Static Web Apps during `vite dev`.
 *
 * The API enforces authorization itself, so with no principal header every request is a 403 and
 * the dev server shows nothing. In production SWA authenticates the user and forwards
 * `x-ms-client-principal`; the SWA CLI emulates that, but requiring the emulator to see a chart is
 * a poor trade for a two-line proxy header.
 *
 * This only exists inside `server` — the `vite build` output has no proxy and no middleware, so
 * there is no configuration under which this reaches a deployed bundle.
 *
 * Set AIGOV_DEV_ROLE to Panel.Exec to develop against what an executive actually sees, including
 * the 403 on measures that name individuals.
 */
function devPrincipal(role: string): { header: string; principal: Record<string, unknown> } {
  const principal = {
    identityProvider: 'aad',
    userId: 'local-dev',
    userDetails: 'dev@example.invalid',
    userRoles: ['anonymous', 'authenticated', role],
  };
  return { header: Buffer.from(JSON.stringify(principal)).toString('base64'), principal };
}

function swaAuthStub(role: string): Plugin {
  const { principal } = devPrincipal(role);
  return {
    name: 'aigov-swa-auth-stub',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/.auth/me', (_req, res) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ clientPrincipal: principal }));
      });
    },
  };
}

/**
 * Ports default to 5180 and 7080, not Vite's 5173 and Functions' 7071.
 *
 * Those defaults are the first thing every other project on a machine also claims, and a dev
 * server that silently lands on a neighbour's port produces the most confusing possible failure:
 * the app loads and shows somebody else's data. Same reasoning as the SQL container's 1434.
 *
 * Override with AIGOV_WEB_PORT and AIGOV_API_PORT in the repo-root .env.
 */
export default defineConfig(({ mode }) => {
  // Third argument '' disables the VITE_ prefix filter — these are build-time settings, not values
  // being exposed to the browser.
  const env = loadEnv(mode, repoRoot, '');
  const webPort = Number(env['AIGOV_WEB_PORT'] ?? 5180);
  const apiPort = Number(env['AIGOV_API_PORT'] ?? 7080);
  const devRole = env['AIGOV_DEV_ROLE'] ?? 'Panel.Admin';
  const { header } = devPrincipal(devRole);

  return {
    plugins: [react(), swaAuthStub(devRole)],
    server: {
      port: webPort,
      // Fail rather than hunt for the next free port: silently moving makes the printed URL and
      // the one you have open disagree.
      strictPort: true,
      proxy: {
        '/api': {
          target: `http://localhost:${apiPort}`,
          changeOrigin: true,
          headers: { 'x-ms-client-principal': header },
        },
      },
    },
    build: { outDir: 'dist', sourcemap: true },
  };
});
