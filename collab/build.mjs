// Bundles the collab server with the shared workspace code (../lib/workspace/{shared,core}).
// Runtime packages stay external so there is exactly one copy of yjs (Hocuspocus and the
// shared code must use the same instance) and firebase-admin loads its own credentials.
import { build } from 'esbuild';

await build({
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index.js',
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  sourcemap: true,
  external: ['@hocuspocus/server', 'yjs', 'y-protocols', 'lib0', 'firebase-admin', 'firebase-admin/*'],
  logLevel: 'info',
});
