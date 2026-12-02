import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../browser-extension');
const outdir = path.join(root, 'dist');

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });

await build({
  entryPoints: ['popup', 'prompt', 'background', 'capture'].map((name) =>
    path.join(root, `src/${name}.ts`),
  ),
  outdir,
  bundle: true,
  format: 'iife',
  target: 'chrome121',
  logLevel: 'info',
});

for (const file of [
  'manifest.json',
  'popup.html',
  'popup.css',
  'prompt.html',
  'prompt.css',
  '_locales',
])
  await cp(path.join(root, file), path.join(outdir, file), { recursive: true });

console.log(
  `Browser extension ready to load unpacked from ${path.relative(process.cwd(), outdir)}`,
);
