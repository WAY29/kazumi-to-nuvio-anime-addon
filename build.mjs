import { mkdir, readFile, writeFile } from 'node:fs/promises';
import pkg from './package.json' with { type: 'json' };
import revisions from './upstreams.json' with { type: 'json' };

const rulesRepo = `Predidit/KazumiRules/${revisions.rulesRev}`;
const titlesRepo = `Rhilip/BangumiExtLinker/${revisions.titlesRev}`;
const domains = {
  lzizy: 'lzizy.net', cyfz: 'cyfz.org', giriGiriLove: 'girigirilove.com', Fantuan: 'acgfta.com',
};

async function download(path) {
  const response = await fetch(`https://raw.githubusercontent.com/${path}`, {
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
}

function jsonPath(path) {
  if (!/^\$(?:\.\w+|\[\d+\])+(?:\[\*\])?$/.test(path)) {
    throw new Error(`Unsupported JSONPath: ${path}`);
  }
  return path.slice(1).match(/\w+/g);
}

// Only translate the XPath subset used by the static HTML source.
function selector(xpath) {
  const match = /^\/\/(\w+)(?:\[contains\(@class,\s*['"]([\w-]+)['"]\)\])?$/.exec(xpath);
  if (!match) throw new Error(`Unsupported XPath: ${xpath}`);
  return match[2] ? `${match[1]}[class*="${match[2]}"]` : match[1];
}

function convert(rule) {
  const { name, baseURL, referer, userAgent, searchApiConfig: search, chapterApiConfig: chapter } = rule;
  const common = { name, baseURL, referer, userAgent };
  if (rule.antiCrawlerConfig?.enabled || rule.usePost) {
    throw new Error(`${name}: unsupported site requirements`);
  }
  // Upstream JSON is data, not code. A change of destination needs review.
  const endpoints = rule.searchMode === 'api' ? [search.request.url, chapter.request.url] : [rule.searchURL];
  for (const endpoint of [baseURL, ...endpoints]) {
    const url = new URL(endpoint);
    const domain = domains[name];
    if (url.protocol !== 'https:' || url.username || url.password ||
        (url.host !== domain && !url.host.endsWith(`.${domain}`))) {
      throw new Error(`${name}: unapproved endpoint ${endpoint}`);
    }
  }
  if (name === 'Fantuan' && rule.searchMode === 'xpath' && rule.chapterMode === 'xpath') {
    return {
      ...common, searchURL: rule.searchURL, searchList: selector(rule.searchList),
      searchName: selector(rule.searchName), searchResult: selector(rule.searchResult),
      chapterRoads: selector(rule.chapterRoads), chapterResult: selector(rule.chapterResult),
    };
  }
  if (rule.searchMode !== 'api' || rule.chapterMode !== 'api' || search.sourceTemplate ||
      chapter.format !== 'delimited' || search.request.method !== 'GET' || chapter.request.method !== 'GET') {
    throw new Error(`${name}: expected GET search and delimited API chapters`);
  }
  // Use the media field itself, not episodePage (a Kazumi WebView wrapper).
  return {
    ...common, search: search.request, list: jsonPath(search.listPath),
    title: jsonPath(search.namePath), id: jsonPath(search.sourcePath),
    detail: chapter.request, roads: jsonPath(chapter.roadNamesPath),
    episodes: jsonPath(chapter.roadEpisodesPath), roadSeparator: chapter.roadSeparator,
    episodeSeparator: chapter.episodeSeparator, fieldSeparator: chapter.fieldSeparator,
  };
}

function makeTitles(rows) {
  const titles = {};
  // Prefer explicit season links to bare TV links (often side stories or OVAs).
  const entries = rows.filter(row => row.tmdb_id && row.name_cn);
  entries.sort((a, b) => Number(b.tmdb_id.includes('/season/')) - Number(a.tmdb_id.includes('/season/')));
  for (const { tmdb_id, name_cn } of entries) {
    const match = /^(movie|tv)\/(\d+)(?:\/season\/(\d+)(?:\/episode\/(\d+))?)?$/.exec(tmdb_id);
    if (!match || match[3] === '0') continue;
    const [, type, id, season = '1', start = '1'] = match;
    const key = type === 'movie' ? id : `${id}:${season}`;
    const parts = titles[key] ??= {};
    // A second cour can start at e.g. TMDB S1E29 and be numbered from 1 on the site.
    parts[start] ??= name_cn.trim();
  }
  if (!Object.keys(titles).length) throw new Error('Empty title index');
  return titles;
}

const [index, rows, runtime, notice] = await Promise.all([
  download(`${rulesRepo}/index.json`), download(`${titlesRepo}/data/anime_map.json`),
  readFile('src/kazumi.js', 'utf8'), readFile('NOTICE', 'utf8'),
]);
const rules = {};
const scrapers = await Promise.all(Object.keys(domains).map(async name => {
  const entry = index.find(item => item.name === name);
  if (!entry || entry.antiCrawlerEnabled) throw new Error(`${name}: unavailable in KazumiRules index`);
  const rule = await download(`${rulesRepo}/${name}.json`);
  if (rule.name !== name || rule.version !== entry.version) throw new Error(`${name}: rule/index mismatch`);
  return { id: `kazumi-${name.toLowerCase()}`, rule: convert(rule), version: rule.version };
}));
const manifest = {
  name: 'Kazumi 动漫', version: pkg.version, description: '使用 KazumiRules 查找动画剧集和电影的播放源。',
  scrapers: scrapers.map(({ id, rule, version }) => {
    rules[id] = rule;
    return {
      id, name: `Kazumi · ${rule.name}`, description: `${rule.name}（Kazumi 规则 ${version}）`,
      version: pkg.version, filename: 'providers/kazumi.js', supportedTypes: ['movie', 'tv'],
      contentLanguage: ['zh'], formats: ['m3u8', 'mp4'], enabled: true,
    };
  }),
};
const titles = makeTitles(rows);
const code = `// Generated by build.mjs. Edit src/kazumi.js instead.
// ${rulesRepo} · ${titlesRepo}
/*\n${notice}*/
${runtime}
const RULES = ${JSON.stringify(rules, null, 2)};
const TITLES = ${JSON.stringify(titles)};
`;
if (Buffer.byteLength(code) > 5 * 1024 * 1024) throw new Error('Nuvio TV script exceeds 5 MiB');
await mkdir('providers', { recursive: true });
await writeFile('providers/kazumi.js', code);
await writeFile('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
console.log(`${scrapers.length} providers, ${Object.keys(titles).length} movie/season keys, ${Buffer.byteLength(code)} bytes`);
