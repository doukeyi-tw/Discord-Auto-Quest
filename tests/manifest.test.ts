import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { DISCORD_MATCH_PATTERNS } from '../src/shared/discord-hosts.ts';

interface ContentScript {
  matches: string[];
  js: string[];
  run_at: string;
  world?: string;
  all_frames?: boolean;
}

interface RuleResource {
  id: string;
  enabled: boolean;
  path: string;
}

interface Manifest {
  manifest_version: number;
  minimum_chrome_version: string;
  version: string;
  default_locale: string;
  permissions: string[];
  host_permissions: string[];
  background: { service_worker: string; type?: string };
  action: { default_title: string };
  options_ui: { page: string; open_in_tab: boolean };
  content_scripts: ContentScript[];
  web_accessible_resources: Array<{ resources: string[]; matches: string[] }>;
  declarative_net_request: { rule_resources: RuleResource[] };
  icons: Record<string, string>;
}

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(here, '..');
const manifestPath = join(projectRoot, 'manifest.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;

test('manifest is MV3 with the approved minimal permissions and hosts', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.minimum_chrome_version, '111');
  assert.equal(manifest.version, '1.0.0');
  assert.equal(manifest.default_locale, 'en');
  assert.deepEqual([...manifest.permissions].sort(), [
    'declarativeNetRequestWithHostAccess',
    'scripting',
    'storage'
  ]);
  assert.deepEqual(manifest.host_permissions, [...DISCORD_MATCH_PATTERNS]);
  assert.equal(manifest.host_permissions.includes('<all_urls>'), false);
  assert.equal(manifest.permissions.includes('tabs'), false);
  assert.equal(manifest.permissions.includes('webNavigation'), false);
  assert.equal(manifest.permissions.includes('alarms'), false);
  assert.equal(manifest.permissions.includes('cookies'), false);
  assert.equal(manifest.permissions.includes('webRequest'), false);
});

test('manifest scopes content scripts to the tiny document_start UA override', () => {
  assert.equal(manifest.content_scripts.length, 1);
  const [contentScript] = manifest.content_scripts;
  assert.ok(contentScript);
  assert.deepEqual(contentScript.matches, [...DISCORD_MATCH_PATTERNS]);
  assert.deepEqual(contentScript.js, ['content/user-agent-override.js']);
  assert.equal(contentScript.run_at, 'document_start');
  assert.equal(contentScript.world, 'MAIN');
  assert.equal(contentScript.all_frames, false);
  assert.equal(
    manifest.content_scripts.some((item) => item.js.includes('content/quest-home.js')),
    false
  );
});

test('manifest declares the service worker, minimal options page, and icon WAR', () => {
  assert.deepEqual(manifest.background, {
    service_worker: 'background.js',
    type: 'module'
  });
  assert.equal(manifest.action.default_title, '__MSG_appName__');
  assert.deepEqual(manifest.options_ui, {
    page: 'options.html',
    open_in_tab: true
  });
  assert.equal(manifest.web_accessible_resources.length, 1);
  const [war] = manifest.web_accessible_resources;
  assert.ok(war);
  assert.deepEqual(war.resources, ['assets/icon.png']);
  assert.deepEqual(war.matches, [...DISCORD_MATCH_PATTERNS]);

  for (const path of Object.values(manifest.icons)) {
    assert.equal(existsSync(join(projectRoot, path)), true, `missing icon ${path}`);
  }
});

test('manifest keeps DNR rules split into two generated rulesets', () => {
  assert.deepEqual(manifest.declarative_net_request.rule_resources, [
    { id: 'ruleset_1', enabled: true, path: 'rules.json' },
    { id: 'ruleset_2', enabled: true, path: 'rules-ch.json' }
  ]);
  assert.equal(existsSync(join(projectRoot, 'rules.json')), false);
  assert.equal(existsSync(join(projectRoot, 'rules-ch.json')), false);
  assert.equal(existsSync(join(projectRoot, 'user-agent-override.js')), false);
});

test('manifest does not hardcode UA and build script maps all declared entry outputs', () => {
  const manifestText = readFileSync(manifestPath, 'utf8');
  assert.equal(manifestText.includes('Mozilla/5.0'), false);
  assert.equal(manifestText.includes('discord/1.'), false);
  assert.equal(manifestText.includes('Electron/'), false);

  const buildScript = readFileSync(join(projectRoot, 'scripts', 'build.mjs'), 'utf8');
  for (const output of [
    'background.js',
    'content/user-agent-override.js',
    'content/quest-home.js',
    'page/quest-code.js',
    'options.js',
    'options.html',
    'options.css'
  ]) {
    assert.equal(buildScript.includes(output), true, `build script missing ${output}`);
  }
});

test('the options page is local, script-src safe, and exposes only the approved settings', () => {
  const html = readFileSync(join(projectRoot, 'src', 'options', 'options.html'), 'utf8');
  assert.equal(/<script(?![^>]*\bsrc=)/i.test(html), false);
  assert.match(html, /src="options\.js"/);
  assert.match(html, /href="options\.css"/);
  for (const id of [
    'autoStart',
    'autoEnroll',
    'autoRescan',
    'videoProbe',
    'concurrency',
    'videoStepMs',
    'logLevel'
  ]) {
    assert.equal(html.includes(`id="${id}"`), true, `missing option field ${id}`);
  }
  for (const id of ['videoJitter', 'heartbeatMs', 'heartbeatJitter']) {
    assert.equal(html.includes(`id="${id}"`), false, `removed option field ${id} is still exposed`);
  }
  assert.match(html, /id="concurrency"[^>]*max="10"/);
  const optionsScript = readFileSync(join(projectRoot, 'src', 'options', 'options.ts'), 'utf8');
  for (const key of ['videoJitter', 'heartbeatMs', 'heartbeatJitter']) {
    assert.equal(optionsScript.includes(key), false, `options script still reads ${key}`);
  }
  assert.equal(html.includes('maxDuration'), false);
  assert.equal(html.includes('sortOrder'), false);
});

test('all shipped JSON files parse and locale key sets stay aligned', () => {
  const jsonFiles = [
    'manifest.json',
    '_locales/en/messages.json',
    '_locales/zh_CN/messages.json',
    '_locales/zh_TW/messages.json'
  ];

  for (const file of jsonFiles) {
    assert.doesNotThrow(() => JSON.parse(readFileSync(join(projectRoot, file), 'utf8')), file);
  }

  const keySets = ['en', 'zh_CN', 'zh_TW'].map((locale) =>
    Object.keys(
      JSON.parse(
        readFileSync(join(projectRoot, '_locales', locale, 'messages.json'), 'utf8')
      ) as Record<string, unknown>
    ).sort()
  );
  assert.deepEqual(keySets[0], keySets[1]);
  assert.deepEqual(keySets[0], keySets[2]);

  for (const locale of ['en', 'zh_CN', 'zh_TW']) {
    const catalog = JSON.parse(
      readFileSync(join(projectRoot, '_locales', locale, 'messages.json'), 'utf8')
    ) as Record<string, unknown>;
    for (const key of [
      'optionsVideoJitter',
      'optionsVideoJitterHint',
      'optionsHeartbeatMs',
      'optionsHeartbeatMsHint',
      'optionsHeartbeatJitter',
      'optionsHeartbeatJitterHint'
    ]) {
      assert.equal(key in catalog, false, `${locale} still ships ${key}`);
    }
  }
});
