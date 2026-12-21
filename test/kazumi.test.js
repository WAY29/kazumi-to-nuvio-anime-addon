const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { Script } = require('node:vm');
const manifest = require('../manifest.json');

const code = readFileSync(manifest.scrapers[0].filename, 'utf8');
const script = new Script(`(function () {\n${code}\n})();`);

// Match Nuvio's module wrapper, repository-prefixed id and JSON result boundary.
function provider(id, ...responses) {
  const calls = [];
  const context = {
    module: { exports: {} },
    SCRAPER_ID: `https://example.org/manifest.json:kazumi-${id}`,
    require: name => {
      assert.equal(name, 'cheerio');
      return require('cheerio');
    },
    fetch: async (url, { headers }) => {
      calls.push({ url: new URL(url), headers });
      const data = responses.shift();
      if (data instanceof Error) throw data;
      return typeof data === 'string' ? new Response(data) : Response.json(data);
    },
  };
  script.runInNewContext(context);
  return {
    calls,
    run: async (...args) => JSON.parse(JSON.stringify(await context.module.exports.getStreams(...args))),
  };
}

test('the installable repository points to the current, self-contained script', () => {
  assert.ok(manifest.name && manifest.version);
  assert.deepEqual(manifest.scrapers.map(s => s.id), ['kazumi-lzizy', 'kazumi-cyfz', 'kazumi-girigirilove', 'kazumi-fantuan']);
  for (const scraper of manifest.scrapers) {
    assert.equal(scraper.version, manifest.version);
    assert.equal(scraper.filename, 'providers/kazumi.js');
    assert.deepEqual(scraper.supportedTypes, ['movie', 'tv']);
  }
  assert.ok(code.includes(readFileSync('src/kazumi.js', 'utf8')), 'run npm run build');
  assert.ok(Buffer.byteLength(code) < 5 * 1024 * 1024);
});

test('film search ignores commentary, keeps signed queries and skips player pages and duplicates', async () => {
  const media = 'https://cdn.example/movie.m3u8?sig=a$b&lang=ja';
  const p = provider('lzizy', { list: [
    { vod_name: '你的名字。[电影解说]', vod_id: 1 }, { vod_name: '你的名字。', vod_id: 423 },
  ] }, { list: [{
    vod_play_from: 'page$$$hls$$$dup$$$embed',
    vod_play_url: ['正片$https://example.org/share/123', `HD中字$${media}`, `HD$${media}`,
      '正片$https://example.org/watch?target=other.mp4'].join('$$$'),
  }] });
  const streams = await p.run('372058', 'movie');
  assert.deepEqual(p.calls.map(c => c.url.host), ['lzizy.net', 'lzizy.net']);
  assert.equal(p.calls[0].url.searchParams.get('wd'), '"你的名字"');
  assert.equal(p.calls[1].url.searchParams.get('ids'), '423');
  assert.equal(p.calls[1].headers.Accept, 'application/json');
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, media);
  assert.equal(streams[0].type, 'm3u8');
  assert.equal(streams[0].headers.Referer, 'https://lzizy.net/');
  assert.match(streams[0].title, /HD中字 · hls/);
});

test('TMDB S1E29 selects the second cour, respecting local and absolute numbering per road', async () => {
  const p = provider('girigirilove', { info: { rows: [
    { vod_name: '葬送的芙莉莲', vod_id: 1 }, { vod_name: '葬送的芙莉莲第2季', vod_id: 2 },
  ] } }, { info: {
    vod_play_from: 'chs$$$cht',
    vod_play_url: '02$https://cdn.example/2.mp4#01$https://cdn.example/1.mp4$$$第29话$https://cdn.example/29.mp4',
  } });
  const streams = await p.run('tmdb:209867', 'series', 1, 29);
  assert.equal(p.calls[0].url.searchParams.get('vod_name'), '葬送的芙莉莲');
  assert.equal(p.calls[1].url.searchParams.get('vod_id'), '2');
  assert.deepEqual(streams.map(s => s.url), ['https://cdn.example/1.mp4', 'https://cdn.example/29.mp4']);
  assert.equal(streams[0].type, 'mp4');
  assert.equal(streams[0].headers.Referer, 'https://ani.girigirilove.com/');
});

test('an empty placeholder allows a verified alias, not the first search result', async () => {
  const p = provider('cyfz', { list: [
    { name: '灵能百分百', id: 1 }, { name: '灵能百分百II', id: 2 }, { name: '灵能百分百 第二季', id: 3 },
  ] }, { data: { vod_play_url: '请反馈$not-a-stream' } }, {
    data: { vod_play_from: 'a', vod_play_url: '第04集$https://cdn.example/four.m3u8' },
  });
  const streams = await p.run('67075', 'tv', 2, 4);
  assert.deepEqual(p.calls.slice(1).map(c => c.url.searchParams.get('id')), ['3', '2']);
  assert.equal(streams[0].url, 'https://cdn.example/four.m3u8');
});

test('lzizy checks a second page when the franchise crowds out the requested season', async () => {
  const p = provider('lzizy', { list: [{ vod_name: '鬼灭之刃', vod_id: 1 }], pagecount: 2 },
    { list: [{ vod_name: '鬼灭之刃 游郭篇', vod_id: 870 }] },
    { list: [{ vod_play_url: '第02集$https://cdn.example/2.m3u8' }] });
  const streams = await p.run('85937', 'tv', 3, 2);
  assert.equal(p.calls[1].url.searchParams.get('pg'), '2');
  assert.equal(p.calls[2].url.searchParams.get('ids'), '870');
  assert.equal(streams.length, 1);
});

test('Fantuan follows site-local paths, tolerates failed roads and never evaluates page code', async () => {
  const p = provider('fantuan', `
    <div class="ft-poster"><a href="//other.example/1">鬼灭之刃 游郭篇</a></div>
    <div class="col ft-poster"><a href="/anime/5">鬼灭之刃 游郭篇</a></div>`,
    ['a', 'b', 'c', 'd'].map(key => `<div class="ft-ep-pane tab-pane">
      <a href="/play/${key}/3">第03集</a><a href="/play/${key}/2">第02集</a></div>`).join(''),
    new Error('offline'), '<script>const videoUrl = doSomething();</script>',
    '<script>const videoUrl = "https://cdn.example/play.m3u8";</script>');
  const streams = await p.run(85937, 'tv', 3, 2);
  assert.deepEqual(p.calls.map(c => c.url.pathname), ['/anime/search', '/anime/5', '/play/a/2', '/play/b/2', '/play/c/2']);
  assert.ok(p.calls.every(c => c.url.host === 'acgfta.com'));
  assert.equal(streams.length, 1);
  assert.equal(streams[0].headers.Referer, 'https://acgfta.com/play/c/2');
});

test('unknown or incomplete requests do not send browsing data to any site', async () => {
  const p = provider('lzizy');
  for (const args of [['603', 'movie'], ['tt22248376', 'tv', 1, 1], ['209867', 'tv', 0, 1],
    ['209867', 'tv', 1], ['209867', 'tv', 10, 1], ['209867', 'invalid', 1, 1]]) {
    assert.deepEqual(await p.run(...args), []);
  }
  assert.equal(p.calls.length, 0);
});

test('missing episodes, network failures and invalid payloads fail closed', async () => {
  const p = provider('cyfz', { list: [{ name: '葬送的芙莉莲', id: 1 }] }, {
    data: { vod_play_url: '第03集$https://cdn.example/3.mp4#第01集$https://cdn.example/1.mp4' },
  }, new Error('unreachable'), '<html>not json</html>');
  for (let i = 0; i < 3; i++) assert.deepEqual(await p.run('209867', 'tv', 1, 2), []);
  assert.equal(p.calls.length, 4);
});
