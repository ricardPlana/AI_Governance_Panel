/**
 * Bundle a Functions app into a folder that deploys without an install step.
 *
 *   npm run build:api        → apps/api/deploy/             (SWA managed functions)
 *   npm run build:collector  → apps/collector-host/deploy/  (the timer Function App)
 *
 * Both apps get the same treatment for the same reason: each imports workspace packages that only
 * exist inside this repository. What follows is written about the API, where the problem first
 * appeared; the collector host is a Flex Consumption app deployed from a zip, which likewise must
 * not depend on resolving @aigov/* at install time.
 *
 * SWA builds the API folder in isolation and runs `npm install` there. `@aigov/core` exists only as
 * a workspace package inside this repository, so that install cannot resolve it. The fix is to
 * hand SWA a folder that needs no install at all: one bundled file holding the API, core and every
 * dependency, plus `host.json` and a `package.json` with nothing to install. The deploy workflow
 * then passes `skip_api_build: true`.
 *
 * Two choices worth knowing:
 *
 * - **Core is bundled from source, not from `dist/`.** A script resolving core from a stale `dist`
 *   once NULLed a column on hundreds of rows (docs/operations.md, rule 4). Aliasing to `src` means the
 *   deployed API cannot ship core code older than the commit it was built from.
 * - **`@azure/functions-core` stays external.** The Functions host injects it at runtime; a bundled
 *   copy would register the functions with a module the host never reads, and the app would start
 *   with no functions at all.
 */
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const APPS = ['api', 'collector-host'] as const;
const name = process.argv[2] ?? 'api';
if (!(APPS as readonly string[]).includes(name)) {
  throw new Error(`Unknown app "${name}". Expected one of: ${APPS.join(', ')}`);
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = join(root, 'apps', name);
const out = join(app, 'deploy');

// Bundled CommonJS dependencies (mssql, tedious) call `require` for Node built-ins, which does not
// exist in an ES module. The banner recreates it at the top of the bundle.
//
// Only `require`. Shimming `__dirname` too collides with the `open` package (pulled in by
// @azure/identity), which declares its own at module scope — and the bundle then refuses to load
// at all ("Identifier '__dirname' has already been declared"). No bundled CommonJS code reads a
// free `__dirname`; re-check with a grep of the bundle if a new dependency fails at runtime.
const COMMONJS_SHIM = [
  "import { createRequire as __aigovCreateRequire } from 'node:module';",
  'const require = __aigovCreateRequire(import.meta.url);',
].join('\n');

await rm(out, { recursive: true, force: true });
await mkdir(join(out, 'dist'), { recursive: true });

const result = await build({
  entryPoints: [join(app, 'src', 'functions.ts')],
  outfile: join(out, 'dist', 'functions.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // Workspace packages from source, for the reason given at the top of this file.
  alias: {
    '@aigov/core': join(root, 'packages', 'core', 'src', 'index.ts'),
    '@aigov/collectors': join(root, 'packages', 'collectors', 'src', 'index.ts'),
  },
  external: ['@azure/functions-core'],
  banner: { js: COMMONJS_SHIM },
  sourcemap: 'linked',
  sourcesContent: false,
  legalComments: 'linked',
  metafile: true,
  logLevel: 'warning',
});

await cp(join(app, 'host.json'), join(out, 'host.json'));

// `main` is how the Functions host finds the registered functions in the v4 model. No dependencies:
// everything is in the bundle, which is the point.
await writeFile(
  join(out, 'package.json'),
  `${JSON.stringify(
    {
      name: `@aigov/${name}-deploy`,
      private: true,
      type: 'module',
      main: 'dist/functions.js',
    },
    null,
    2,
  )}\n`,
);

const bytes = Object.values(result.metafile.outputs).reduce((sum, o) => sum + o.bytes, 0);
console.warn(`${name} bundled to ${out} (${(bytes / 1024 / 1024).toFixed(1)} MB with source map)`);
