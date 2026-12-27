import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { createClientHintRules, createUaRules } from '../src/shared/dnr-rules.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
const packageVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const manifestVersion = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')).version;

if (packageVersion !== manifestVersion) {
  throw new Error(
    `Version mismatch: package.json ${packageVersion} != manifest.json ${manifestVersion}`
  );
}

const ENTRY_BUILDS = [
  {
    name: 'background',
    source: 'src/background/service-worker.ts',
    output: 'background.js',
    format: 'es'
  },
  {
    name: 'user-agent',
    source: 'src/content/user-agent-override.ts',
    output: 'content/user-agent-override.js',
    format: 'iife'
  },
  {
    name: 'quest-home',
    source: 'src/content/quest-home.ts',
    output: 'content/quest-home.js',
    format: 'iife'
  },
  {
    name: 'quest-code',
    source: 'src/page/quest-engine.ts',
    output: 'page/quest-code.js',
    format: 'iife'
  },
  {
    name: 'claim-check',
    source: 'src/page/claim-check.ts',
    output: 'page/claim-check.js',
    format: 'iife'
  },
  {
    name: 'options',
    source: 'src/options/options.ts',
    output: 'options.js',
    format: 'iife'
  }
];

const requestedNames = process.argv.slice(2);
const selected =
  requestedNames.length === 0
    ? ENTRY_BUILDS
    : ENTRY_BUILDS.filter((entry) => requestedNames.includes(entry.name));

if (requestedNames.length > 0 && selected.length !== requestedNames.length) {
  const known = ENTRY_BUILDS.map((entry) => entry.name).join(', ');
  throw new Error(`Unknown build entry. Available: ${known}`);
}

for (const entry of selected) {
  const sourcePath = join(root, entry.source);
  if (!existsSync(sourcePath)) {
    throw new Error(`Missing build entry: ${entry.source}`);
  }
}

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

for (const entry of selected) {
  await build({
    configFile: false,
    publicDir: false,
    logLevel: 'warn',
    build: {
      outDir: dist,
      emptyOutDir: false,
      target: 'chrome111',
      sourcemap: false,
      modulePreload: false,
      rolldownOptions: {
        input: join(root, entry.source),
        output: {
          format: entry.format,
          entryFileNames: entry.output
        }
      }
    }
  });
}

await cp(join(root, 'manifest.json'), join(dist, 'manifest.json'));
await cp(join(root, '_locales'), join(dist, '_locales'), { recursive: true });
await cp(join(root, 'assets'), join(dist, 'assets'), { recursive: true });
await cp(join(root, 'src/options/options.html'), join(dist, 'options.html'));
await cp(join(root, 'src/options/options.css'), join(dist, 'options.css'));
await writeFile(join(dist, 'rules.json'), `${JSON.stringify(createUaRules(), null, 2)}\n`);
await writeFile(join(dist, 'rules-ch.json'), `${JSON.stringify(createClientHintRules(), null, 2)}\n`);

const outputs = selected.map((entry) => entry.output).join(', ');
console.log(`Built ${outputs} -> ${relative(root, dist)}`);
