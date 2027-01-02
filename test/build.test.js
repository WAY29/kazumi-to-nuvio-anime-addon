const assert = require('node:assert/strict');
const { cpSync, mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');

test('the build omits unavailable sources but never publishes an empty repository', async t => {
  const root = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), 'kazumi-build-'));
  t.after(() => {
    process.chdir(root);
    rmSync(dir, { recursive: true, force: true });
  });
  for (const path of ['src', 'NOTICE']) cpSync(path, join(dir, path), { recursive: true });
  process.chdir(dir);

  const files = {
    'anime_map.json': [{ tmdb_id: 'movie/1', name_cn: '测试', bgm_id: 1 }],
    'index.json': [
      { name: 'AGE', antiCrawlerEnabled: true }, { name: 'DM84', version: '1' },
      { name: 'mifun', version: '1' }, { name: 'zakoway', version: '1' },
    ],
    'DM84.json': { name: 'DM84', version: '1', deprecated: true },
    'mifun.json': { name: 'mifun', version: '1', antiCrawlerConfig: { enabled: true } },
    'zakoway.json': {
      name: 'zakoway', version: '1', baseURL: 'https://zakoway.com',
      chapterApiConfig: { episodePage: { url: 'https://zakoway.com/subject/@source', query: { ep: '@episodeUrl' } } },
    },
  };
  t.mock.method(globalThis, 'fetch', async url => Response.json(files[url.split('/').pop()]));
  t.mock.method(console, 'log', () => {});
  const warnings = [];
  t.mock.method(console, 'warn', message => warnings.push(message));
  await import('../build.mjs?partial');
  const manifest = readFileSync('manifest.json', 'utf8');
  assert.deepEqual(JSON.parse(manifest).scrapers.map(s => s.id), ['kazumi-zakoway']);
  assert.ok(warnings.some(message => message.includes('cyfz')));

  files['index.json'] = [];
  await assert.rejects(import('../build.mjs?empty'), /No supported sources/);
  assert.equal(readFileSync('manifest.json', 'utf8'), manifest);
});
