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
  const title = parts[start];
  if (!title) return;
  const base = !movie && TITLES[`${id}:1`]?.[1];
  const keyword = base && title.startsWith(base) ? base : title;
  return { title, movie, season, number, local: number - start + 1, keyword: keyword.replace(/[。！？.!?]+$/, '') || title };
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

async function playerLink(rule, page, headers) {
  const html = await (await request(page.url, headers)).text();
  let referer = page.url;
  let url;
  if (rule.name === 'Fantuan') {
    const video = /\bconst\s+videoUrl\s*=\s*("(?:[^"\\]|\\.)*")\s*;/.exec(html);
    if (video) url = JSON.parse(video[1]);
  } else if (rule.name === '7sefun') {
    const player = /\bplayer_aaaa\s*=\s*(\{.*?\})\s*;?\s*<\/script>/s.exec(html);
    if (!player) return;
    const data = JSON.parse(player[1]);
    url = data.url;
    if (data.encrypt === 2) url = atob(url);
    if (data.encrypt === 1 || data.encrypt === 2) url = decodeURIComponent(url);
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
      const response = await fetch(referer + 'api/parse', {
        method: 'POST', headers: { ...headers, Referer: frame, 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: source, t, key, client_fallback: false }),
      });
      if (!response.ok) return;
      const data = await response.json();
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

  const detail = load(await (await request(match.url, headers)).text());
  const pages = [];
  detail(rule.chapterRoads).each((_, node) => {
    const entries = [];
    detail(node).find(rule.chapterResult).each((_, link) => {
      const url = siteLink(rule, detail(link).attr('href'));
      if (url) entries.push({ label: detail(link).text().trim(), url });
    });
    const entry = selectEpisode(entries, target);
    if (entry && !pages.some(page => page.url === entry.url)) {
      pages.push({ ...entry, road: `线路 ${pages.length + 1}` });
    }
  });

  // Native fetch is blocking in QuickJS. Bound the number of player pages per call.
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
  const type = MEDIA.exec(link.url)[1].toLowerCase();
  try {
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
  if (!rule || !target) return [];
  try {
    const headers = {
      'User-Agent': rule.userAgent || UA,
      Referer: rule.referer || rule.baseURL.replace(/\/?$/, '/'),
    };
    const links = await (rule.search ? apiLinks : htmlLinks)(rule, target, headers);
    const unique = links.filter((link, i) => links.findIndex(other => other.url === link.url) === i);
    const streams = await Promise.all(unique.slice(0, 4).map(link => streamFor(rule, target, link)));
    return streams.filter(Boolean);
  } catch (error) {
    console.warn(`[${rule.name}] ${error.message}`);
    return [];
  }
}

module.exports = { getStreams };
