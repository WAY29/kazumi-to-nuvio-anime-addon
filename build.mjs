import { mkdir, readFile, writeFile } from 'node:fs/promises';
import pkg from './package.json' with { type: 'json' };
import revisions from './upstreams.json' with { type: 'json' };

const rulesRepo = `Predidit/KazumiRules/${revisions.rulesRev}`;
const titlesRepo = `Rhilip/BangumiExtLinker/${revisions.titlesRev}`;
const domains = {
  lzizy: 'lzizy.net', cyfz: 'cyfz.org', giriGiriLove: 'girigirilove.com', Fantuan: 'acgfta.com',
  '7sefun': '7sefun.top', AGE: 'agedm.io', DM84: 'dm84.top',
  moonci: 'moonci.com', mifun: 'mifun.org', zakoway: 'zakoway.com',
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

// Translate only the XPath steps used by the reviewed HTML sources.
function selector(xpath) {
  xpath = xpath.replace(/^\.\/\//, '//');
  if (!xpath.startsWith('//')) throw new Error(`Unsupported XPath: ${xpath}`);
  // Don't split URL fragments such as '/vodplay/' inside a predicate.
  const steps = xpath.slice(2).replace(/\/text\(\)$/, '').split(/(\/\/?)(?![^\[\]]*\])/);
  return steps.map(step => {
    if (step === '//') return ' ';
    if (step === '/') return ' > ';
    const tag = /^(\w+)(?:\[(\d+)\])?$/.exec(step);
    if (tag) return tag[2] ? `${tag[1]}:nth-of-type(${tag[2]})` : tag[1];
    const attr = /^(\w+)\[@(class|id)=['"]([\w-]+)['"]\]$/.exec(step);
    if (attr) return `${attr[1]}[${attr[2]}="${attr[3]}"]`;
    const contains = /^(\w+|\*)\[contains\(@(class|href),\s*['"]([\w/-]+)['"]\)\]$/.exec(step);
    if (contains) return `${contains[1]}[${contains[2]}*="${contains[3]}"]`;
    throw new Error(`Unsupported XPath: ${xpath}`);
  }).join('');
}

function convert(rule) {
  const { name, baseURL, referer, userAgent, searchApiConfig: search, chapterApiConfig: chapter } = rule;
  const common = { name, baseURL, referer, userAgent };
  if (rule.usePost) {
    throw new Error(`${name}: unsupported site requirements`);
  }
  // The offline index already supplies the Bangumi subject id and local episode.
  if (name === 'zakoway') {
    if (baseURL !== 'https://zakoway.com' || chapter?.episodePage?.url !== `${baseURL}/subject/@source` ||
        chapter.episodePage.query?.ep !== '@episodeUrl') {
      throw new Error('zakoway: unknown episode page template');
    }
    return { ...common, episodePage: chapter.episodePage.url };
  }
  // Upstream JSON is data, not code. A change of destination needs review.
  const endpoints = [rule.searchMode === 'api' ? search.request.url : rule.searchURL];
  if (rule.chapterMode === 'api') endpoints.push(chapter.request.url);
  if (search?.sourceTemplate) endpoints.push(search.sourceTemplate);
  for (const endpoint of [baseURL, ...endpoints]) {
    const url = new URL(endpoint);
    const domain = domains[name];
    if (url.protocol !== 'https:' || url.username || url.password ||
        (url.host !== domain && !url.host.endsWith(`.${domain}`))) {
      throw new Error(`${name}: unapproved endpoint ${endpoint}`);
    }
  }
  if (rule.searchMode === 'api' && search.request.method === 'GET') {
    Object.assign(common, {
      search: search.request, list: jsonPath(search.listPath),
      title: jsonPath(search.namePath), id: jsonPath(search.sourcePath),
    });
  } else if ((rule.searchMode ?? 'xpath') === 'xpath') {
    Object.assign(common, {
      searchURL: rule.searchURL, searchList: selector(rule.searchList),
      searchName: selector(rule.searchName), searchResult: selector(rule.searchResult),
    });
  } else {
    throw new Error(`${name}: unsupported search mode`);
  }
  if ((rule.chapterMode ?? 'xpath') === 'xpath') {
    if (common.search && !search.sourceTemplate?.includes('@source')) throw new Error(`${name}: missing detail URL`);
    // DM84's final union branch already includes all anchors in the other branches.
    const chapters = name === 'DM84' && rule.chapterResult.endsWith('| //li/a') ? '//li/a' : rule.chapterResult;
    return {
      ...common, sourceTemplate: search?.sourceTemplate,
      chapterRoads: selector(rule.chapterRoads), chapterResult: selector(chapters),
    };
  }
  if (!common.search || rule.chapterMode !== 'api' || search.sourceTemplate ||
      chapter.format !== 'delimited' || chapter.request.method !== 'GET') {
    throw new Error(`${name}: expected GET search and delimited API chapters`);
  }
  // Use the media field itself, not episodePage (a Kazumi WebView wrapper).
  return {
    ...common,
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
  for (const { tmdb_id, name_cn, bgm_id } of entries) {
    const match = /^(movie|tv)\/(\d+)(?:\/season\/(\d+)(?:\/episode\/(\d+))?)?$/.exec(tmdb_id);
    if (!match || match[3] === '0') continue;
    const [, type, id, season = '1', start = '1'] = match;
    const key = type === 'movie' ? id : `${id}:${season}`;
    const parts = titles[key] ??= {};
    // A second cour can start at e.g. TMDB S1E29 and be numbered from 1 on the site.
    parts[start] ??= [name_cn.trim(), Number(bgm_id)];
  }
  if (!Object.keys(titles).length) throw new Error('Empty title index');
  return titles;
}

const [index, rows, runtime, media, notice] = await Promise.all([
  download(`${rulesRepo}/index.json`), download(`${titlesRepo}/data/anime_map.json`),
  readFile('src/kazumi.js', 'utf8'), readFile('src/media.js', 'utf8'), readFile('NOTICE', 'utf8'),
]);
const rules = {};
const candidates = await Promise.all(Object.keys(domains).map(async name => {
  const entry = index.find(item => item.name === name);
  if (!entry || entry.antiCrawlerEnabled) {
    console.warn(`Skipping ${name}: ${entry ? 'anti-crawler enabled' : 'missing from KazumiRules index'}`);
    return;
  }
  const rule = await download(`${rulesRepo}/${name}.json`);
  if (rule.name !== name || rule.version !== entry.version) throw new Error(`${name}: rule/index mismatch`);
  if (rule.deprecated || rule.antiCrawlerConfig?.enabled) {
    console.warn(`Skipping ${name}: ${rule.deprecated ? 'deprecated' : 'anti-crawler enabled'}`);
    return;
  }
  return { id: `kazumi-${name.toLowerCase()}`, rule: convert(rule), version: rule.version };
}));
const scrapers = candidates.filter(Boolean);
if (!scrapers.length) throw new Error('No supported sources available in KazumiRules');
const manifest = {
  name: 'Kazumi 动漫', version: pkg.version, description: '使用 KazumiRules 查找动画剧集和电影的播放源。',
  scrapers: scrapers.map(({ id, rule, version }) => {
    rules[id] = rule;
    const tvOnly = rule.name === 'moonci';
    return {
      id, name: `Kazumi · ${rule.name}`, description: `${rule.name}（Kazumi 规则 ${version}）`,
      version: pkg.version, filename: 'providers/kazumi.js', supportedTypes: tvOnly ? ['tv'] : ['movie', 'tv'],
      contentLanguage: ['zh'], formats: tvOnly ? ['mp4'] : ['m3u8', 'mp4'], enabled: true,
    };
  }),
};
const titles = makeTitles(rows);
const code = `// Generated by build.mjs. Edit src/kazumi.js instead.
// ${rulesRepo} · ${titlesRepo}
/*\n${notice}*/
${media}
${runtime}
const RULES = ${JSON.stringify(rules, null, 2)};
const TITLES = ${JSON.stringify(titles)};
`;
if (Buffer.byteLength(code) > 5 * 1024 * 1024) throw new Error('Nuvio TV script exceeds 5 MiB');
await mkdir('providers', { recursive: true });
await writeFile('providers/kazumi.js', code);
await writeFile('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
console.log(`${scrapers.length} providers, ${Object.keys(titles).length} movie/season keys, ${Buffer.byteLength(code)} bytes`);
