const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { Script } = require('node:vm');
const manifest = require('../manifest.json');

const ids = manifest.scrapers.map(s => s.id);
const code = readFileSync('providers/kazumi.js', 'utf8');
const script = new Script(`(function () {\n${code}\nreturn RULES;\n})();`);
const playlist = '#EXTM3U\n#EXTINF:5,\nfirst.ts\n#EXTINF:1435,\nlast.ts\n#EXT-X-ENDLIST';
const mp4 = Buffer.from('000000206674797069736f6d', 'hex');

// A 1080p AVC sequence header crossing two TS packets, with AAC in the program map.
const ts = Buffer.alloc(376);
ts.set([0x47, 1, 0, 0x10], 0);
ts.set([0x1b, 0xe1, 0, 0xf0, 0, 0x0f, 0xe1], 20);
ts.set(Buffer.from('00000167640032ac562c', 'hex'), 178);
ts.set([0x47, 1, 0, 0x11], 188);
ts.set(Buffer.from('0780227e59a808080a000007d2000177001e306317', 'hex'), 192);

function needs(id) {
  return { skip: !ids.includes(`kazumi-${id}`) && `${id} not in this build` };
}

// Keep the shared API and media checks running even when cyfz is unpublished.
const apiId = ids.includes('kazumi-cyfz') ? 'cyfz' : 'fixture';

// Match Nuvio's module wrapper, repository-prefixed id and JSON result boundary.
function provider(id, ...responses) {
  const calls = [];
  const context = {
    module: { exports: {} },
    URL, atob,
    SCRAPER_ID: `https://example.org/manifest.json:kazumi-${id}`,
    require: name => {
      assert.equal(name, 'cheerio');
      return require('cheerio');
    },
    fetch: async (url, options) => {
      calls.push({ url: new URL(url), ...options });
      const data = responses.shift();
      if (data instanceof Error) throw data;
      if (data?.text) return data;
      return typeof data === 'string' || Buffer.isBuffer(data) ? new Response(data) : Response.json(data);
    },
  };
  const rules = script.runInNewContext(context);
  if (id === 'fixture') {
    rules['kazumi-fixture'] = {
      name: 'fixture', baseURL: 'https://example.org',
      search: { url: 'https://example.org/search', query: { wd: '@keyword' } },
      list: ['list'], title: ['name'], id: ['id'],
      detail: { url: 'https://example.org/detail', query: { id: '@source' } },
      roads: ['data', 'vod_play_from'], episodes: ['data', 'vod_play_url'],
      roadSeparator: '$$$', episodeSeparator: '#', fieldSeparator: '$',
    };
  }
  return {
    calls,
    run: async (...args) => JSON.parse(JSON.stringify(await context.module.exports.getStreams(...args))),
  };
}

test('the installable repository points to the current, self-contained script', () => {
  assert.ok(manifest.name && manifest.version);
  const supported = [
    'kazumi-lzizy', 'kazumi-cyfz', 'kazumi-girigirilove', 'kazumi-fantuan', 'kazumi-7sefun', 'kazumi-age', 'kazumi-dm84',
    'kazumi-moonci', 'kazumi-mifun', 'kazumi-zakoway',
  ];
  assert.ok(ids.length > 0);
  assert.deepEqual(ids, supported.filter(id => ids.includes(id)));
  assert.deepEqual(ids, Object.keys(script.runInNewContext({ module: {} })));
  for (const scraper of manifest.scrapers) {
    assert.equal(scraper.version, manifest.version);
    assert.equal(scraper.filename, 'providers/kazumi.js');
    assert.deepEqual(scraper.supportedTypes, scraper.id === 'kazumi-moonci' ? ['tv'] : ['movie', 'tv']);
  }
  assert.ok(code.includes(readFileSync('src/kazumi.js', 'utf8')), 'run npm run build');
  assert.ok(code.includes(readFileSync('src/media.js', 'utf8')), 'run npm run build');
  assert.ok(Buffer.byteLength(code) < 5 * 1024 * 1024);
});

test('film search ignores commentary, keeps signed queries and skips player pages and duplicates', needs('lzizy'), async () => {
  const media = 'https://cdn.example/movie.m3u8?sig=a$b&lang=ja';
  const p = provider('lzizy', { list: [
    { vod_name: '你的名字。[电影解说]', vod_id: 1 }, { vod_name: '你的名字。', vod_id: 423 },
  ] }, { list: [{
    vod_play_from: 'page$$$hls$$$dup$$$embed',
    vod_play_url: ['正片$https://example.org/share/123', `HD中字$${media}`, `HD$${media}`,
      '正片$https://example.org/watch?target=other.mp4'].join('$$$'),
  }] }, playlist, ts);
  const streams = await p.run('372058', 'movie');
  assert.deepEqual(p.calls.map(c => c.url.host), ['lzizy.net', 'lzizy.net', 'cdn.example', 'cdn.example']);
  assert.equal(p.calls[0].url.searchParams.get('wd'), '"你的名字"');
  assert.equal(p.calls[1].url.searchParams.get('ids'), '423');
  assert.equal(p.calls[1].headers.Accept, 'application/json');
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, media);
  assert.equal(streams[0].type, 'm3u8');
  assert.equal(streams[0].headers.Referer, 'https://lzizy.net/');
  assert.match(streams[0].title, /HD中字 · hls/);
});

test('TMDB S1E29 selects the second cour, respecting local and absolute numbering per road', needs('girigirilove'), async () => {
  const p = provider('girigirilove', { info: { rows: [
    { vod_name: '葬送的芙莉莲', vod_id: 1 }, { vod_name: '葬送的芙莉莲第2季', vod_id: 2 },
  ] } }, { info: {
    vod_play_from: 'chs$$$cht',
    vod_play_url: '02$https://cdn.example/2.mp4#01$https://cdn.example/1.mp4$$$第29话$https://cdn.example/29.mp4',
  } }, mp4, mp4);
  const streams = await p.run('tmdb:209867', 'series', 1, 29);
  assert.equal(p.calls[0].url.searchParams.get('vod_name'), '葬送的芙莉莲');
  assert.equal(p.calls[1].url.searchParams.get('vod_id'), '2');
  assert.deepEqual(streams.map(s => s.url), ['https://cdn.example/1.mp4', 'https://cdn.example/29.mp4']);
  assert.equal(streams[0].type, 'mp4');
  assert.equal(streams[0].headers.Referer, 'https://ani.girigirilove.com/');
});

test('an empty placeholder allows a verified alias, not the first search result', async () => {
  const p = provider(apiId, { list: [
    { name: '灵能百分百', id: 1 }, { name: '灵能百分百II', id: 2 }, { name: '灵能百分百 第二季', id: 3 },
  ] }, { data: { vod_play_url: '请反馈$not-a-stream' } }, {
    data: { vod_play_from: 'a', vod_play_url: '第04集$https://cdn.example/four.m3u8' },
  }, playlist, ts);
  const streams = await p.run('67075', 'tv', 2, 4);
  assert.deepEqual(p.calls.slice(1, 3).map(c => c.url.searchParams.get('id')), ['3', '2']);
  assert.equal(streams[0].url, 'https://cdn.example/four.m3u8');
});

test('lzizy checks a second page when the franchise crowds out the requested season', needs('lzizy'), async () => {
  const p = provider('lzizy', { list: [{ vod_name: '鬼灭之刃', vod_id: 1 }], pagecount: 2 },
    { list: [{ vod_name: '鬼灭之刃 游郭篇', vod_id: 870 }] },
    { list: [{ vod_play_url: '第02集$https://cdn.example/2.m3u8' }] }, playlist, ts);
  const streams = await p.run('85937', 'tv', 3, 2);
  assert.equal(p.calls[1].url.searchParams.get('pg'), '2');
  assert.equal(p.calls[2].url.searchParams.get('ids'), '870');
  assert.equal(streams.length, 1);
});

test('Fantuan follows site-local paths, tolerates failed roads and never evaluates page code', needs('fantuan'), async () => {
  const p = provider('fantuan', `
    <div class="ft-poster"><a href="//other.example/1">鬼灭之刃 游郭篇</a></div>
    <div class="col ft-poster"><a href="/anime/5">鬼灭之刃 游郭篇</a></div>`,
    ['a', 'b', 'c', 'd'].map(key => `<div class="ft-ep-pane tab-pane">
      <a href="/play/${key}/3">第03集</a><a href="/play/${key}/2">第02集</a></div>`).join(''),
    new Error('offline'), '<script>const videoUrl = doSomething();</script>',
    '<script>const videoUrl = "https://cdn.example/play.m3u8";</script>', playlist, ts);
  const streams = await p.run(85937, 'tv', 3, 2);
  assert.deepEqual(p.calls.slice(0, 5).map(c => c.url.pathname), ['/anime/search', '/anime/5', '/play/a/2', '/play/b/2', '/play/c/2']);
  assert.ok(p.calls.slice(0, 5).every(c => c.url.host === 'acgfta.com'));
  assert.equal(streams.length, 1);
  assert.equal(streams[0].headers.Referer, 'https://acgfta.com/play/c/2');
});

test('HLS checks the child playlist and actual media before reporting resolution, codecs and duration', needs('girigirilove'), async () => {
  const p = provider('girigirilove', { info: { rows: [{ vod_name: '学生会也有洞！', vod_id: 42 }] } },
    { info: { vod_lang: '日语', vod_play_from: 'chs', vod_play_url: '03$https://cdn.example/path/index.m3u8' } },
    '#EXTM3U\r\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1080x608\r\nhls/child.m3u8',
    playlist, new Response(ts, { headers: { 'Content-Type': 'image/jpeg' } }));
  const [stream] = await p.run('283938', 'tv', 1, 3);
  assert.equal(stream.url, 'https://cdn.example/path/hls/child.m3u8');
  assert.equal(p.calls.at(-1).url.href, 'https://cdn.example/path/hls/first.ts');
  assert.equal(p.calls.at(-1).headers.Range, 'bytes=0-4095');
  assert.equal(stream.headers.Range, undefined);
  assert.equal(stream.quality, '1080p');
  assert.equal(stream.language, '日语');
  assert.match(stream.name, /1080p \| 简中字幕\n🎬 S1 E3 · 学生会也有洞！\nM3U8 \| H.264 \| AAC \| 24 min/);
});

test('text-only clients retain external audio groups and label playlist quality as declared', async () => {
  const p = provider(apiId, { list: [{ name: '葬送的芙莉莲', id: 1 }] },
    { data: { vod_play_url: '1$https://cdn.example/master.m3u8' } },
    '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="en"\n#EXT-X-STREAM-INF:RESOLUTION=1280x720,AUDIO="en"\n/child.m3u8',
    playlist, { ok: true, headers: new Headers(), text: async () => ts.toString('utf8') });
  const [stream] = await p.run('209867', 'tv', 1, 1);
  assert.equal(stream.url, 'https://cdn.example/master.m3u8');
  assert.equal(stream.quality, '720p (清单)');
  assert.match(stream.name, /H.264 \| AAC/);
});

test('an AVC start code split by a TS packet header is still recognized', async () => {
  const split = Buffer.from(ts);
  split.set([0, 0, 1, 0xe0], 8);
  split.fill(0, 178, 188);
  split.set(Buffer.from('0167640028acd940780227e5c044', 'hex'), 192);
  const p = provider(apiId, { list: [{ name: '葬送的芙莉莲', id: 1 }] },
    { data: { vod_play_url: '1$https://cdn.example/1.m3u8' } }, playlist, split);
  const [stream] = await p.run('209867', 'tv', 1, 1);
  assert.equal(stream.quality, '1080p');
  assert.match(stream.name, /H.264/);
});

test('TLS failure, a 404 segment and actual PNG bytes only remove the affected roads', async () => {
  const p = provider(apiId, { list: [{ name: '葬送的芙莉莲', id: 1 }] }, {
    data: { vod_play_url: ['tls.m3u8', 'gone.m3u8', 'png.m3u8', 'ok.mp4'].map(url => `1$https://cdn.example/${url}`).join('$$$') },
  }, new Error('TLS EOF'), playlist, playlist, mp4, new Response('', { status: 404 }), Buffer.from('89504e470d0a1a0a', 'hex'));
  const streams = await p.run('209867', 'tv', 1, 1);
  assert.deepEqual(streams.map(s => s.url), ['https://cdn.example/ok.mp4']);
  assert.equal(streams[0].quality, undefined);
});

test('an untrusted playlist cannot direct segment checks to a local IP', async () => {
  const p = provider(apiId, { list: [{ name: '葬送的芙莉莲', id: 1 }] }, {
    data: { vod_play_url: '1$https://cdn.example/1.m3u8' },
  }, '#EXTM3U\n#EXTINF:6,\nhttp://127.0.0.1/test.ts');
  assert.deepEqual(await p.run('209867', 'tv', 1, 1), []);
  assert.equal(p.calls.length, 3);
});

const secondDiv = html => `<div></div><div>${html}</div>`;

test('7sefun decodes the selected URL, not url_next, and reads an MP4 track after mdat', needs('7sefun'), async () => {
  const encoded = btoa(encodeURIComponent('https://cdn.example/media.mp4'));
  const head = Buffer.alloc(32);
  head.set(mp4);
  head.writeUInt32BE(100000, 16);
  head.write('mdat', 20);
  const tail = Buffer.alloc(200);
  tail.write('moov', 4);
  tail.write('mvhd', 12);
  tail.writeUInt32BE(1000, 28);
  tail.writeUInt32BE(1440000, 32);
  tail.write('tkhd', 52);
  tail.writeUInt16BE(1080, 136);
  tail.write('vide', 152);
  tail.write('avc1', 160);
  const search = '<div><a href="/voddetail/10.html"></a><div></div><div>葬送的芙莉莲</div></div>';
  const p = provider('7sefun', secondDiv(secondDiv(secondDiv(secondDiv(search)))),
    secondDiv(secondDiv(secondDiv(`<div>${secondDiv('<div><div><a href="/vodplay/10-1-1.html">第01集</a></div></div>')}</div>`))),
    `<script>var player_aaaa={"encrypt":2,"url":"${encoded}","url_next":"bad"}</script>`,
    new Response(head, { status: 206, headers: { 'Content-Range': 'bytes 0-31/104857600' } }), tail);
  const [stream] = await p.run('209867', 'tv', 1, 1);
  assert.equal(stream.url, 'https://cdn.example/media.mp4');
  assert.equal(p.calls.at(-1).headers.Range, 'bytes=100016-104111');
  assert.equal(stream.quality, '1080p');
  assert.equal(stream.size, '100.0 MiB');
  assert.match(stream.name, /MP4 \| H.264 \| 24 min/);
});

test('AGE accepts only its own upgraded detail link and the reviewed player host', needs('age'), async () => {
  const search = '<div><div></div><div><h5><a href="http://www.agedm.io/detail/10">脑洞学生会</a></h5></div></div>';
  const roads = ['a', 'b'].map(id => `<div><ul><li><a href="/play/${id}">第03集</a></li></ul></div>`).join('');
  const p = provider('age', secondDiv(`<div><section><div><div><div><div>${search}</div></div></div></div></section></div>`),
    secondDiv(`<div><section><div>${secondDiv(secondDiv(secondDiv(roads)))}</div></section></div>`),
    '<iframe id="iframeForVideo" src="https://other.example/frame"></iframe>',
    '<iframe id="iframeForVideo" src="https://m3u8.wuzhoupai.com:8443/?url=1"></iframe>',
    "<script>var Vurl = 'https://cdn.example/video.m3u8';</script>", playlist, ts);
  const [stream] = await p.run('283938', 'tv', 1, 3);
  assert.equal(p.calls[1].url.href, 'https://www.agedm.io/detail/10');
  assert.ok(!p.calls.some(c => c.url.host === 'other.example'));
  assert.equal(stream.headers.Referer, 'https://m3u8.wuzhoupai.com:8443/');
});

test('DM84 passes the player bootstrap to the fixed JSON endpoint', needs('dm84'), async () => {
  const p = provider('dm84', '<ul class="v_list"><li><a class="title" href="/v/42.html">葬送的芙莉莲</a></li></ul>',
    '<div id="play_list"><ul><li><a href="/p/42-1-2.html">2</a></li><li><a href="/p/42-1-1.html">1</a></li></ul></div>',
    '<div class="p_box"><iframe src="https://hhjx.hhplayer.com/?url=player"></iframe></div>',
    '<script>window.__HHJX_BOOTSTRAP__={"url":"player","t":123,"key":"example"};</script>',
    { code: 200, url: 'https://cdn.example/1.m3u8' }, playlist, ts);
  const [stream] = await p.run('209867', 'tv', 1, 1);
  assert.equal(p.calls[2].url.pathname, '/p/42-1-1.html');
  assert.equal(p.calls[4].method, 'POST');
  assert.equal(p.calls[4].url.href, 'https://hhjx.hhplayer.com/api/parse');
  assert.deepEqual(JSON.parse(p.calls[4].body), { url: 'player', t: 123, key: 'example', client_fallback: false });
  assert.equal(stream.url, 'https://cdn.example/1.m3u8');
});

function moonci(result, ...media) {
  const player = encodeURIComponent('https://next.xifanacg.com/anime/3432/play/203777?source=AL');
  return provider('moonci', { list: [{ name: '学生会也有洞！', id: 3287 }] },
    `<div class="hl-play-source"><ul class="hl-plays-list">
      <li><a href="/ad">第03话</a></li><li><a href="/anime/3287/play/1-3.html">第03话</a></li>
    </ul></div>`, `<script>var player_aaaa={"encrypt":1,"url":"${player}"}</script>`,
    { ok: true, episode_id: 203777, anime_id: 3432, ...result }, ...media);
}

test('Moonci uses the API detail template, scoped episode links and a single guest lookup', needs('moonci'), async () => {
  const p = moonci({ candidates: [
    { source_name: '主线', url: 'https://play.xfvod.pro/03.mp4?expires=1' },
    { source_name: '备用', url: 'https://dl.playxf.top/03.m3u8' },
    { source_name: '嵌套页面', url: 'https://cdn.example/play?target=03.mp4' },
  ] }, new Response(null, { status: 206 }), mp4);
  const streams = await p.run('283938', 'tv', 1, 3);
  assert.equal(p.calls[1].url.href, 'https://www.moonci.com/anime/3287.html');
  assert.equal(p.calls[2].url.pathname, '/anime/3287/play/1-3.html');
  assert.equal(p.calls[3].url.href, 'https://api.xifanacg.com/functions/v1/issue-web-playback');
  assert.deepEqual(JSON.parse(p.calls[3].body), { action: 'fallback', episode_id: 203777 });
  assert.equal(p.calls[4].method, 'HEAD');
  assert.equal(p.calls.length, 6);
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://play.xfvod.pro/03.mp4?expires=1');
  assert.equal(streams[0].headers.Referer, 'https://next.xifanacg.com/');
  assert.match(streams[0].name, /主线/);
});

test('Moonci skips movies, mismatched IDs and servers ignoring partial requests', needs('moonci'), async () => {
  const url = 'https://cdn.example/03.mp4';
  for (const wrong of [{ episode_id: 2 }, { anime_id: 2 }]) {
    const p = moonci({ ...wrong, url });
    assert.deepEqual(await p.run('283938', 'tv', 1, 3), []);
    assert.equal(p.calls.length, 4);
  }
  const p = moonci({ url }, new Response(null, { status: 200 }));
  assert.deepEqual(await p.run('372058', 'movie'), []);
  assert.equal(p.calls.length, 0);
  assert.deepEqual(await p.run('283938', 'tv', 1, 3), []);
  assert.equal(p.calls.length, 5);
});

const mifunSearch = '<div class="hl-item-content"><h3 class="hl-item-title"><a href="/voddetail/10/">葬送的芙莉莲</a></h3></div>';
const mifunRoads = names => names.map((name, i) => `<a class="hl-tabs-btn" alt="${name}"></a>
  <div class="hl-tabs-box"><div class="hl-list-wrap"><a href="/vodplay/10-${i + 1}-1/">第01集</a></div></div>`).join('');

test('MiFun sends only player-provided parameters, labels roads and verifies extensionless MP4', needs('mifun'), async () => {
  const p = provider('mifun', mifunSearch, mifunRoads(['无限云']),
    '<script>var player_aaaa={"url":"video__ABC123","encrypt":0}</script>',
    '<script>const Sign = "a+b&c";</script>', { code: 200, url: 'https://cdn.example/stream?ep=1' }, mp4);
  const [stream] = await p.run('209867', 'tv', 1, 1);
  assert.equal(p.calls[3].url.href, 'https://data.m3u8.in/player/?url=video__ABC123');
  assert.equal(p.calls[4].url.host, 'data.m3u8.in');
  assert.equal(p.calls[4].url.searchParams.get('sign'), 'a+b&c');
  assert.equal(stream.type, 'mp4');
  assert.match(stream.name, /无限云/);
  assert.equal(stream.headers.Referer, 'https://data.m3u8.in/player/');
});

test('MiFun prioritizes working roads, caps requests and ignores unrecognized player data', needs('mifun'), async () => {
  const names = ['极速云', '无限云', '特快云', '柚子云', '非凡云'];
  const p = provider('mifun', mifunSearch, mifunRoads(names),
    '<script>var player_aaaa={"url":"https://other.example/abc"}</script>',
    '<script>var player_aaaa={"url":"video__ABCD"}</script>', '', '<script>unknown()</script>');
  assert.deepEqual(await p.run('209867', 'tv', 1, 1), []);
  assert.deepEqual(p.calls.slice(2).map(c => c.url.pathname), ['/vodplay/10-3-1/', '/vodplay/10-2-1/', '/vodplay/10-4-1/', '/player/']);
});

test('Zakoway uses the offline season ID and local episode without a separate Bangumi lookup', needs('zakoway'), async () => {
  const p = provider('zakoway', { data: { items: [
    { name: '葬送的芙莉莲', src: 'https://www.cycani.org/anime/1' },
    { name: '葬送的芙莉莲 第二季', src: 'https://www.cycani.org/anime/3714' },
  ] } }, { data: { roads: [{ name: 'CYC_Main', identifier: ['第02集', '第01集'],
    data: ['https://www.cycani.org/play/3714/2', 'https://www.cycani.org/play/3714/1'] }] } },
  { data: { playUrl: 'https://cdn.cycstream.com/1.mp3', format: 'mp4', requiresProxy: false } }, mp4);
  const [stream] = await p.run('209867', 'tv', 1, 29);
  assert.deepEqual(p.calls.slice(0, 3).map(c => c.url.href), ['search', 'chapters', 'resolve'].map(s => `https://zakoway.com/api/plugin/${s}`));
  assert.equal(p.calls[0].headers.Referer, 'https://zakoway.com/subject/515759?ep=1');
  assert.equal(JSON.parse(p.calls[1].body).source, 'https://www.cycani.org/anime/3714');
  const body = JSON.parse(p.calls[2].body);
  assert.equal(body.bangumiId, 515759);
  assert.equal(body.episode, 1);
  assert.equal(body.pageUrl, 'https://www.cycani.org/play/3714/1');
  assert.equal(stream.url, 'https://cdn.cycstream.com/1.mp3');
  assert.equal(stream.type, 'mp4');
});

test('Zakoway rejects proxy-only links and non-video responses', needs('zakoway'), async () => {
  for (const requiresProxy of [true, false]) {
    const p = provider('zakoway', { data: { items: [{ name: '你的名字。', src: 'https://www.cycani.org/anime/28' }] } },
      { data: { roads: [{ identifier: ['正片'], data: ['https://www.cycani.org/play/28/394'] }] } },
      { data: { playUrl: 'https://cdn.example/music.mp3', format: 'mp4', requiresProxy } }, 'not a video');
    assert.deepEqual(await p.run('372058', 'movie'), []);
    assert.equal(p.calls.length, requiresProxy ? 3 : 4);
  }
});

test('unknown or incomplete requests do not send browsing data to any site', async () => {
  const p = provider(apiId);
  for (const args of [['603', 'movie'], ['tt22248376', 'tv', 1, 1], ['209867', 'tv', 0, 1],
    ['209867', 'tv', 1], ['209867', 'tv', 10, 1], ['209867', 'invalid', 1, 1]]) {
    assert.deepEqual(await p.run(...args), []);
  }
  assert.equal(p.calls.length, 0);
});

test('missing episodes, network failures and invalid payloads fail closed', async () => {
  const p = provider(apiId, { list: [{ name: '葬送的芙莉莲', id: 1 }] }, {
    data: { vod_play_url: '第03集$https://cdn.example/3.mp4#第01集$https://cdn.example/1.mp4' },
  }, new Error('unreachable'), '<html>not json</html>');
  for (let i = 0; i < 3; i++) assert.deepEqual(await p.run('209867', 'tv', 1, 2), []);
  assert.equal(p.calls.length, 4);
});
