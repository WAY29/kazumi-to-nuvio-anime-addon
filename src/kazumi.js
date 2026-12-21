// build.mjs appends the converted RULES and offline TITLES to this file.
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MEDIA = /^https?:\/\/[^/?#@\s\\]+\/[^?#\s\\]*\.(m3u8|mp4)(?:[?#][^\s]*)?$/i;

// An arc, cour and season aren't interchangeable. Only use known alternative titles.
const ALIASES = {
  '咒术回战 怀玉･玉折 / 涩谷事变': '咒术回战 第二季',
  '灵能百分百 第二季': '灵能百分百II',
  '学生会也有洞！': '脑洞学生会',
};

function lookup(tmdbId, type, season, episode) {
  const id = String(tmdbId).replace(/^tmdb:/, '');
  if (!/^\d+$/.test(id)) return;
  const movie = type === 'movie';
  if (!movie && type !== 'tv' && type !== 'series') return;
  if (!movie && (!/^[1-9]\d*$/.test(season) || !/^[1-9]\d*$/.test(episode))) return;
  const parts = TITLES[movie ? id : `${id}:${season}`];
  if (!parts) return;
  const number = movie ? 1 : Number(episode);
  const start = Math.max(...Object.keys(parts).filter(n => n <= number));
  if (!parts[start]) return;
  const [title, bangumiId] = parts[start];
  const base = !movie && TITLES[`${id}:1`]?.[1]?.[0];
  const keyword = base && title.startsWith(base) ? base : title;
  return { title, bangumiId, movie, season, number, local: number - start + 1, keyword: keyword.replace(/[。！？.!?]+$/, '') || title };
}

function normalize(title) {
  return title.toLowerCase().replace(/[\s。．.！!？?·・:：，,、\-—~～「」【】]/g, '')
    .replace(/第([一二三四五六七八九十])季$/, (_, n) => `第${'一二三四五六七八九十'.indexOf(n) + 1}季`);
}

function matches(items, target) {
  const titles = [target.title];
  if (ALIASES[target.title]) titles.push(ALIASES[target.title]);
  else if (!target.movie && target.title === target.keyword) titles.push(target.title + '第一季');
  return titles.map(title => items.find(item => normalize(item.title) === normalize(title))).filter(Boolean);
}

function selectEpisode(entries, target) {
  if (target.movie) {
    return entries.find(item => !/预告|花絮|解说|PV|特典/i.test(item.label) &&
      (entries.length === 1 || /正片|高清|国语|日语|中字|^(HD|BD|1080|720)/i.test(item.label)));
  }
  const numbered = entries.map(item => {
    const match = /^(?:第|EP\.?)?0*(\d+)(?:集|话|話|回)?$/i.exec(item.label.replace(/\s/g, ''));
    return { ...item, number: match ? Number(match[1]) : null };
  });
  const start = target.number - target.local + 1;
  const absolute = start > 1 && numbered.every(item => item.number === null || item.number >= start);
  return numbered.find(item => item.number === (absolute ? target.number : target.local));
}

async function request(url, headers) {
  const response = await fetch(url, { headers });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response;
}

async function postJson(url, headers, body) {
  const response = await fetch(url, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function at(data, path) {
  return path.reduce((value, key) => value?.[key], data);
}

async function api(config, value, headers) {
  const query = Object.entries(config.query).map(([key, template]) => {
    const param = String(template).replace(/@keyword|@source/g, () => value);
    return `${encodeURIComponent(key)}=${encodeURIComponent(param)}`;
  });
  const response = await request(`${config.url}?${query.join('&')}`, { ...headers, ...config.headers });
  return response.json();
}

function apiMatches(rule, target, result) {
  const rows = at(result, rule.list);
  if (!Array.isArray(rows)) return [];
  const items = rows.map(row => ({ title: at(row, rule.title), id: at(row, rule.id) }))
    .filter(item => typeof item.title === 'string' && item.id != null);
  return matches(items, target);
}

async function apiLinks(rule, target, headers) {
  const result = await api(rule.search, target.keyword, headers);
  let candidates = apiMatches(rule, target, result);
  if (!candidates.length && rule.name === 'lzizy' && result?.pagecount > 1) {
    const next = { ...rule.search, query: { ...rule.search.query, pg: 2 } };
    candidates = apiMatches(rule, target, await api(next, target.keyword, headers));
  }
  for (const match of candidates) {
    if (rule.sourceTemplate) {
      const href = siteLink(rule, rule.sourceTemplate.replace('@source', encodeURIComponent(match.id)));
      if (href) return htmlChapters(rule, target, headers, href);
      continue;
    }
    const detail = await api(rule.detail, match.id, headers);
    const links = parseRoads(detail, rule, target, headers);
    if (links.length) return links;
  }
  return [];
}

function parseRoads(detail, rule, target, headers) {
  const roads = String(at(detail, rule.roads) || '').split(rule.roadSeparator);
  const groups = String(at(detail, rule.episodes) || '').split(rule.roadSeparator);
  const language = at(detail, rule.episodes.slice(0, -1))?.vod_lang;
  const links = [];
  groups.forEach((group, index) => {
    const entries = [];
    for (const field of group.split(rule.episodeSeparator)) {
      const split = field.indexOf(rule.fieldSeparator);
      if (split < 0) continue;
      const label = field.slice(0, split).trim();
      const url = field.slice(split + rule.fieldSeparator.length).trim();
      if (url) entries.push({ label, url });
    }
    const entry = selectEpisode(entries, target);
    if (entry && MEDIA.test(entry.url)) links.push({ ...entry, road: roads[index] || `线路 ${index + 1}`, language, headers });
  });
  return links;
}

// Only follow detail and episode paths on the rule's own site.
function siteLink(rule, href) {
  if (!href || /[\\\s]/.test(href)) return;
  const origin = rule.baseURL.replace(/\/$/, '');
  if (/^\/(?!\/)/.test(href)) return origin + href;
  // AGE returns absolute HTTP links to its own HTTPS site.
  const url = href.replace(/^http:/, 'https:');
  if (url.startsWith(origin + '/')) return url;
}

function macPlayerUrl(html) {
  const player = /\bplayer_aaaa\s*=\s*(\{.*?\})\s*;?\s*<\/script>/s.exec(html);
  if (!player) return;
  const data = JSON.parse(player[1]);
  let url = data.url;
  if (data.encrypt === 2) url = atob(url);
  if (data.encrypt === 1 || data.encrypt === 2) url = decodeURIComponent(url);
  return url;
}

async function mifunLink(html, page, headers) {
  const id = macPlayerUrl(html);
  if (!/^video__[a-f\d]+$/i.test(id)) return;
  const player = 'https://data.m3u8.in/player/';
  const frame = `${player}?url=${encodeURIComponent(id)}`;
  const config = await (await request(frame, { ...headers, Referer: page.url })).text();
  const sign = /\bconst\s+Sign\s*=\s*"([^"]+)"/.exec(config)?.[1];
  if (!sign) return;
  const apiUrl = `${player}api.php?url=${encodeURIComponent(id)}&sign=${encodeURIComponent(sign)}`;
  const data = await (await request(apiUrl, { ...headers, Referer: frame })).json();
  if (Number(data?.code) !== 200 || typeof data.url !== 'string') return;
  const url = data.url.replace(/^http:\/\/v16\.akamaized\.net\//, 'https://v16.akamaized.net/');
  if (!url.startsWith('https://')) return;
  // Some MP4 paths have no file extension; inspectMp4 still requires an ftyp header.
  return { ...page, url, type: MEDIA.exec(url)?.[1].toLowerCase() || 'mp4', headers: { ...headers, Referer: player } };
}

async function moonciLinks(page, headers) {
  const html = await (await request(page.url, headers)).text();
  const source = /^https:\/\/next\.xifanacg\.com\/anime\/(\d+)\/play\/(\d+)(?:\?|$)/.exec(macPlayerUrl(html));
  if (!source) return [];
  // The guest player returns all available roads for an episode in one response.
  const origin = 'https://next.xifanacg.com';
  const result = await postJson('https://api.xifanacg.com/functions/v1/issue-web-playback',
    { ...headers, Origin: origin, Referer: origin + '/' }, { action: 'fallback', episode_id: Number(source[2]) });
  if (!result?.ok || result.anime_id !== Number(source[1]) || result.episode_id !== Number(source[2])) return [];
  // The backup HLS playlist passed range checks but repeatedly stalled in a native player.
  const candidates = result.candidates?.length ? result.candidates : [result];
  return candidates.filter(item => item?.url?.startsWith('https://') && MEDIA.exec(item.url)?.[1].toLowerCase() === 'mp4').map(item => ({
    ...page, url: item.url, road: item.source_name || item.source_code || page.road,
    headers: { ...headers, Referer: /^https:\/\/(?:[\w-]+\.)*(?:moedot\.net|pan\.wo\.cn)\//i.test(item.url)
      ? 'https://pan.wo.cn/' : origin + '/' },
  }));
}

async function zakowayLinks(rule, target, headers) {
  const { bangumiId, title, local } = target;
  if (!Number.isSafeInteger(bangumiId) || bangumiId < 1) return [];
  const referer = `${rule.episodePage.replace('@source', bangumiId)}?ep=${local}`;
  // Use Zakoway's built-in cycani provider, not a second copy of the existing sources.
  const plugin = {
    api: '1', type: 'anime', name: 'cycani', version: '1.0', baseURL: 'https://www.cycani.org/',
    searchURL: 'https://www.cycani.org/api/videos/search?q=@keyword', referer: 'https://www.cycani.org/',
  };
  async function call(method, params) {
    const response = await postJson(`${rule.baseURL}/api/plugin/${method}`,
      { ...headers, Origin: rule.baseURL, Referer: referer }, { rule: plugin, title, bangumiId, ...params });
    return response?.data;
  }
  const search = await call('search', { keyword: target.keyword });
  const items = (search?.items || []).filter(item => typeof item.name === 'string' && item.src?.startsWith(plugin.baseURL + 'anime/'));
  const [match] = matches(items.map(item => ({ title: item.name, src: item.src })), target);
  if (!match) return [];
  const chapters = await call('chapters', { source: match.src });
  for (const road of (chapters?.roads || []).slice(0, 3)) {
    if (!Array.isArray(road?.data) || !Array.isArray(road.identifier)) continue;
    const entries = road.data.map((url, i) => ({ label: String(road.identifier[i] || ''), url }));
    const entry = selectEpisode(entries, target);
    if (!entry?.url?.startsWith(plugin.baseURL + 'play/')) continue;
    const media = await call('resolve', { pageUrl: entry.url, episode: local });
    if (media?.requiresProxy || !media?.playUrl?.startsWith('https://')) continue;
    // Some Cycani MP4s use a .mp3 path. The container is checked before returning it.
    const type = media.format === 'mp4' ? 'mp4' : MEDIA.exec(media.playUrl)?.[1].toLowerCase();
    if (type) return [{ label: entry.label, url: media.playUrl, type, road: road.name || plugin.name,
      headers: { ...headers, Referer: plugin.referer } }];
  }
  return [];
}

async function playerLink(rule, page, headers) {
  const html = await (await request(page.url, headers)).text();
  if (rule.name === 'mifun') return mifunLink(html, page, headers);
  let referer = page.url;
  let url;
  if (rule.name === 'Fantuan') {
    const video = /\bconst\s+videoUrl\s*=\s*("(?:[^"\\]|\\.)*")\s*;/.exec(html);
    if (video) url = JSON.parse(video[1]);
  } else if (rule.name === '7sefun') {
    url = macPlayerUrl(html);
  } else {
    const $ = require('cheerio').load(html);
    const frame = $(rule.name === 'AGE' ? '#iframeForVideo' : '.p_box iframe').attr('src');
    referer = rule.name === 'AGE' ? 'https://m3u8.wuzhoupai.com:8443/' : 'https://hhjx.hhplayer.com/';
    if (!frame?.startsWith(referer)) return;
    const player = await (await request(frame, { ...headers, Referer: page.url })).text();
    if (rule.name === 'AGE') {
      url = /\bvar\s+Vurl\s*=\s*['"]([^'"]+)['"]/.exec(player)?.[1];
    } else {
      const config = /window\.__HHJX_BOOTSTRAP__\s*=\s*(\{.*?\})\s*;?\s*<\/script>/s.exec(player);
      if (!config) return;
      const { url: source, t, key } = JSON.parse(config[1]);
      if (!source || !t || !key) return;
      const data = await postJson(referer + 'api/parse', { ...headers, Referer: frame },
        { url: source, t, key, client_fallback: false });
      if (data?.code === 200) url = data.url?.replace(/^http:\/\/hhjx\.hhplayer\.com\//, referer);
    }
  }
  if (MEDIA.test(url)) return { ...page, url, headers: { ...headers, Referer: rule.referer || referer } };
}

async function htmlLinks(rule, target, headers) {
  const { load } = require('cheerio'); // Built into Nuvio Mobile and TV.
  const searchUrl = rule.searchURL.replace('@keyword', encodeURIComponent(target.keyword));
  const $ = load(await (await request(searchUrl, headers)).text());
  const items = [];
  $(rule.searchList).each((_, node) => {
    const title = $(node).find(rule.searchName).first().text().trim();
    const url = siteLink(rule, $(node).find(rule.searchResult).first().attr('href'));
    if (title && url) items.push({ title, url });
  });
  const [match] = matches(items, target);
  if (!match) return [];
  return htmlChapters(rule, target, headers, match.url);
}

async function htmlChapters(rule, target, headers, url) {
  const detail = require('cheerio').load(await (await request(url, headers)).text());
  const pages = [];
  const tabs = rule.name === 'mifun' ? detail('a.hl-tabs-btn') : null;
  detail(rule.chapterRoads).each((index, node) => {
    const entries = [];
    detail(node).find(rule.chapterResult).each((_, link) => {
      const url = siteLink(rule, detail(link).attr('href'));
      if (url) entries.push({ label: detail(link).text().trim(), url });
    });
    const entry = selectEpisode(entries, target);
    if (entry && !pages.some(page => page.url === entry.url)) {
      const road = tabs?.eq(index).attr('alt') || `线路 ${pages.length + 1}`;
      pages.push({ ...entry, road });
    }
  });

  if (rule.name === 'moonci') return pages.length ? moonciLinks(pages[0], headers) : [];
  // MiFun has up to five roads; the working ones aren't always the first three.
  if (tabs) {
    const priority = { 特快云: 3, 无限云: 2, 柚子云: 1 };
    pages.sort((a, b) => (priority[b.road] || 0) - (priority[a.road] || 0));
  }
  const links = await Promise.all(pages.slice(0, 3).map(async page => {
    try {
      return await playerLink(rule, page, headers);
    } catch (error) {
      console.warn(`[${rule.name}] ${page.road}: ${error.message}`);
    }
  }));
  return links.filter(Boolean);
}

async function streamFor(rule, target, link) {
  const type = link.type || MEDIA.exec(link.url)?.[1].toLowerCase();
  if (!type) return;
  try {
    // Some Xifan hosts ignore Range. Check before asking a text-only bridge to read an MP4.
    if (rule.name === 'moonci') {
      const head = await fetch(mediaUrl(link.url), { method: 'HEAD', headers: { ...link.headers, Range: 'bytes=0-4095' } });
      if (head.status !== 206) return;
    }
    const info = await inspectMedia(link.url, type, link.headers);
    const road = ({ chs: '简中字幕', cht: '繁中字幕' })[link.road] || link.road;
    const episode = target.movie ? '电影' : `S${target.season} E${target.number}`;
    const title = `${episode} · ${target.title} ${link.label} · ${road}`;
    const declared = /\b(480|720|1080|1440|2160)p\b/i.exec(link.label);
    const quality = info.quality || (declared ? `${declared[1]}p (源标注)` : undefined);
    const heading = [`Kazumi · ${rule.name}`, quality, road].filter(Boolean).join(' | ');
    const format = [type.toUpperCase(), info.video, info.audio, info.duration].filter(Boolean).join(' | ');
    return {
      name: `${heading}\n🎬 ${episode} · ${target.title}\n${format}`,
      title: `${title}\n${format}`, url: info.url, type, headers: link.headers,
      quality, size: info.size, language: link.language || undefined,
    };
  } catch (error) {
    console.warn(`[${rule.name}] ${link.road}: ${error.message}`);
  }
}

async function getStreams(tmdbId, mediaType, season, episode) {
  // Both clients prefix the manifest id with a repository id and a colon.
  const id = String(globalThis.SCRAPER_ID || '').split(':').pop();
  const rule = RULES[id];
  const target = lookup(tmdbId, mediaType, season, episode);
  if (!rule || !target || (rule.name === 'moonci' && target.movie)) return [];
  try {
    const headers = {
      'User-Agent': rule.userAgent || UA,
      Referer: rule.referer || rule.baseURL.replace(/\/?$/, '/'),
    };
    const resolve = rule.name === 'zakoway' ? zakowayLinks : rule.search ? apiLinks : htmlLinks;
    const links = await resolve(rule, target, headers);
    const unique = links.filter((link, i) => links.findIndex(other => other.url === link.url) === i);
    const streams = await Promise.all(unique.slice(0, 4).map(link => streamFor(rule, target, link)));
    return streams.filter(Boolean);
  } catch (error) {
    console.warn(`[${rule.name}] ${error.message}`);
    return [];
  }
}

module.exports = { getStreams };
