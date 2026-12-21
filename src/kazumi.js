// build.mjs appends the converted RULES and offline TITLES to this file.
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MEDIA = /^https?:\/\/[^/?#@\s\\]+\/[^?#\s\\]*\.(m3u8|mp4)(?:[?#][^\s]*)?$/i;

// An arc, cour and season aren't interchangeable. Only use known alternative titles.
const ALIASES = {
  '咒术回战 怀玉･玉折 / 涩谷事变': '咒术回战 第二季',
  '灵能百分百 第二季': '灵能百分百II',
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
  return { title, movie, number, local: number - start + 1, keyword: keyword.replace(/[。！？.!?]+$/, '') || title };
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
    if (entry && MEDIA.test(entry.url)) links.push({ ...entry, road: roads[index] || `线路 ${index + 1}`, headers });
  });
  return links;
}

// Only follow detail and episode paths on the rule's own site.
function siteLink(rule, href) {
  if (!href || !/^\/(?!\/)/.test(href) || /[\\\s]/.test(href)) return;
  return rule.baseURL.replace(/\/$/, '') + href;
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
  detail(rule.chapterRoads).each((i, node) => {
    const entries = [];
    detail(node).find(rule.chapterResult).each((_, link) => {
      const url = siteLink(rule, detail(link).attr('href'));
      if (url) entries.push({ label: detail(link).text().trim(), url });
    });
    const entry = selectEpisode(entries, target);
    if (entry) pages.push({ ...entry, road: `线路 ${i + 1}` });
  });

  // Native fetch is blocking in QuickJS. Bound the number of player pages per call.
  const links = [];
  for (const page of pages.slice(0, 3)) {
    try {
      const html = await (await request(page.url, headers)).text();
      const video = /\bconst\s+videoUrl\s*=\s*("(?:[^"\\]|\\.)*")\s*;/.exec(html);
      if (!video) continue;
      const url = JSON.parse(video[1]);
      links.push({ ...page, url, headers: { ...headers, Referer: rule.referer || page.url } });
    } catch (error) {
      console.warn(`[${rule.name}] ${page.road}: ${error.message}`);
    }
  }
  return links;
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
    const streams = [];
    for (const link of links) {
      const media = MEDIA.exec(link.url);
      if (!media || streams.some(stream => stream.url === link.url)) continue;
      streams.push({
        name: `Kazumi · ${rule.name}`, title: `${target.title} ${link.label} · ${link.road}`,
        url: link.url, type: media[1].toLowerCase(), headers: link.headers,
      });
    }
    return streams;
  } catch (error) {
    console.warn(`[${rule.name}] ${error.message}`);
    return [];
  }
}

module.exports = { getStreams };
