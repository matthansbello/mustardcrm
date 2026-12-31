// Bundles the workspace functions with the shared workspace code (../lib/workspace/{shared,core}).
// firebase-admin and firebase-functions stay external: Cloud Functions installs them from
// package.json, so there is one copy of each at runtime.
import { build } from 'esbuild';

await build({
  entryPoints: ['src/index.ts'],
  outfile: 'lib/index.js',
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  sourcemap: true,
  // Genkit loads plugins dynamically, so it is installed from package.json rather than bundled.
  external: ['firebase-admin', 'firebase-admin/*', 'firebase-functions', 'firebase-functions/*', 'genkit', '@genkit-ai/*'],
  logLevel: 'info',
});
