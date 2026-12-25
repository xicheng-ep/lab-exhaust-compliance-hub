#!/usr/bin/env node
/**
 * Zero-dependency 7-Gate GEO & Technical Self-Check Auditor for lab-exhaust-compliance-hub (Node.js >= 18).
 *
 * Audits `dist/` after `npm run build` and exits non-zero on ANY failure:
 *  1. Required GEO, AI-discovery, Lab API, and GitHub Pages files exist
 *  2. Deployment mode & CNAME hygiene (`cname` requires CNAME; `ghpages` forbids CNAME)
 *  3. Machine-readable JSON APIs valid + ALL 7 lab standards present in dist/api/standards.json
 *     (ASHRAE-110, ANSI-Z9.5, EN-14175, SEFA-1, NFPA-45, OSHA-1910.1450, ISO-14644-NP) + sitemap host match
 *  4. Every HTML file has <title>, <meta name="description">, <meta name="referrer">,
 *     <link rel="canonical">, <link rel="alternate" type="text/markdown">, valid JSON-LD,
 *     zero unresolved tokens, and zero invalid nested <ul><ul>
 *  5. Zero broken internal href/src paths (basePath-aware for ghpages & cname)
 *  6. Permanent Redline Security Gate:
 *     - Zero sibling XICHENG commercial domains inside JSON-LD `sameAs`
 *     - Zero expired ISO 14001 (`Jun 11, 2025`), expired Alibaba SGS, toxic `56 m²`/Made-in-China,
 *       legacy WP typos (`Baoan`, `+518000`), or unverified `youtube.com/@XichengEP`
 *  7. Media Hygiene & Local Assets Gate:
 *     - Every <img src> resolves to a non-empty local file in dist/, zero external hotlinks, non-empty alt
 */

import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const REQUIRED_FILES = [
  'index.html',
  'standards/index.html',
  'faq/index.html',
  'methodology/index.html',
  '404.html',
  'llms.txt',
  'llms-full.txt',
  'robots.txt',
  'sitemap.xml',
  'feed.xml',
  '.nojekyll',
  'CITATION.cff',
  'api/standards.json',
  'api/lab-standards.json',
  'api/benchmarks.json',
  'api/benchmarks.csv',
  'api/faqs.json',
  'api/glossary.json',
  'api/site-manifest.json',
  'md/index.md',
];

const ALLOW_EMPTY_FILES = new Set(['.nojekyll']);

const TEXT_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.md',
  '.txt',
  '.xml',
  '.json',
  '.csv',
  '.cff',
  '.js',
  '.mjs',
  '.css',
  '.svg',
]);

const REQUIRED_LAB_STANDARD_CODES = [
  'ASHRAE-110',
  'ANSI-Z9.5',
  'EN-14175',
  'SEFA-1',
  'NFPA-45',
  'OSHA-1910.1450',
  'ISO-14644-NP',
];

const PERMANENT_REDLINE_PATTERNS = [
  {
    label: 'Expired ISO 14001 date (Jun 11, 2025)',
    regex: /\bJun(?:e)?\s+11,\s*2025\b/gi,
  },
  {
    label: 'Expired Alibaba SGS reference',
    regex: /\balibaba\b[^\n]{0,40}\bsgs\b|\bsgs\b[^\n]{0,40}\balibaba\b/gi,
  },
  {
    label: 'Toxic 56 m² / Made-in-China profile leak',
    regex: /\b56\s*(?:m²|m2|㎡|sq\.?\s*m|sqm)(?![a-zA-Z0-9_])(?!\s*\/\s*m)|made-in-china\.com/gi,
  },
  {
    label: 'Legacy WP Baoan District address typo',
    regex: /\bBao['’]?an\b/gi,
  },
  {
    label: 'Legacy WP +518000 postal code typo',
    regex: /\+518000\b/g,
  },
  {
    label: 'Unverified YouTube channel URL',
    regex: /youtube\.com\/@xichengep\b/gi,
  },
  {
    label: 'Dead OpenAbatement 404 GitHub link',
    regex: /github\.com\/OpenAbatement\b/gi,
  },
];

const UNVERIFIED_SAMEAS_REGEX = /youtube\.com\/@xichengep\b/i;

const SIBLING_XICHENG_DOMAINS = [
  'plastic-xc.com',
  'air-emissions.com',
  'pickling-tank.com',
  'xicheng-lab.com',
];

function parseArgs(argv) {
  const opts = {
    mode: '',
    distDir: path.join(ROOT_DIR, 'dist'),
    help: false,
  };
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg.startsWith('--mode=')) {
      const val = arg.slice('--mode='.length).trim().toLowerCase();
      if (val !== 'ghpages' && val !== 'cname') {
        throw new Error(`Invalid --mode "${val}". Expected "ghpages" or "cname".`);
      }
      opts.mode = val;
    } else if (arg.startsWith('--dist=')) {
      const val = arg.slice('--dist='.length).trim();
      opts.distDir = path.isAbsolute(val) ? val : path.resolve(ROOT_DIR, val);
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }
  return opts;
}

async function loadConfig() {
  const raw = await readFile(path.join(ROOT_DIR, 'config', 'site.config.json'), 'utf8');
  return JSON.parse(raw);
}

function resolveDeploymentUrls(config, mode) {
  const org = (config.github?.org || '').trim();
  const repo = (config.github?.repo || '').trim();
  const customDomain = (config.customDomain || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');

  if (mode === 'cname') {
    if (!customDomain) throw new Error('deployMode is "cname" but config.customDomain is empty.');
    return {
      mode: 'cname',
      origin: `https://${customDomain}`,
      basePath: '',
      siteUrl: `https://${customDomain}`,
      customDomain,
    };
  }

  const isRootUserSite = repo.toLowerCase() === `${org.toLowerCase()}.github.io`;
  const basePath = isRootUserSite ? '' : `/${repo}`;
  const origin = `https://${org}.github.io`;
  return {
    mode: 'ghpages',
    origin,
    basePath,
    siteUrl: `${origin}${basePath}`,
    customDomain,
  };
}

async function fileExists(filePath) {
  try {
    const s = await stat(filePath);
    return s.isFile() ? s : null;
  } catch {
    return null;
  }
}

async function walkFiles(dir, rootDir = dir) {
  const results = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkFiles(fullPath, rootDir)));
    } else if (entry.isFile()) {
      results.push({
        fullPath,
        relPath: path.relative(rootDir, fullPath).replace(/\\/g, '/'),
      });
    }
  }
  return results;
}

function parseAttributes(tagAttrsStr) {
  const attrs = {};
  const attrRegex = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = attrRegex.exec(tagAttrsStr)) !== null) {
    attrs[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? '';
  }
  return attrs;
}

function stripScriptsStylesComments(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b([^>]*)>[\s\S]*?<\/script>/gi, '<script$1></script>')
    .replace(/<style\b([^>]*)>[\s\S]*?<\/style>/gi, '<style$1></style>');
}

function extractTags(html, tagName) {
  const tags = [];
  const regex = new RegExp(`<${tagName}\\b([^>]*)>`, 'gi');
  let match;
  while ((match = regex.exec(html)) !== null) {
    tags.push(parseAttributes(match[1]));
  }
  return tags;
}

function extractJsonLdBlocks(html) {
  const blocks = [];
  const regex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = regex.exec(html)) !== null) {
    const attrs = parseAttributes(match[1]);
    if ((attrs.type || '').toLowerCase().split(';')[0].trim() === 'application/ld+json') {
      blocks.push(match[2].trim());
    }
  }
  return blocks;
}

function collectSameAsUrls(node, found = []) {
  if (!node || typeof node !== 'object') return found;
  if (Array.isArray(node)) {
    for (const item of node) collectSameAsUrls(item, found);
    return found;
  }
  for (const [key, val] of Object.entries(node)) {
    if (key.toLowerCase() === 'sameas') {
      if (typeof val === 'string') found.push(val);
      else if (Array.isArray(val)) {
        for (const entry of val) {
          if (typeof entry === 'string') found.push(entry);
          else if (entry && typeof entry === 'object' && typeof entry['@id'] === 'string') found.push(entry['@id']);
        }
      }
    } else if (val && typeof val === 'object') {
      collectSameAsUrls(val, found);
    }
  }
  return found;
}

function isPbnSiblingDomain(urlString, forbiddenDomains) {
  try {
    const host = new URL(urlString).hostname.toLowerCase().replace(/^www\./, '');
    return forbiddenDomains.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    const lower = String(urlString).toLowerCase();
    return forbiddenDomains.some((d) => lower.includes(d));
  }
}

async function resolveDistTarget(distDir, relTargetPath) {
  let clean = relTargetPath.split('#')[0].split('?')[0].trim();
  try {
    clean = decodeURIComponent(clean);
  } catch {
    // keep raw
  }
  clean = clean.replace(/^\/+/, '');
  const resolved = path.resolve(distDir, clean);
  const normalizedDist = path.resolve(distDir);
  if (resolved !== normalizedDist && !resolved.startsWith(normalizedDist + path.sep)) return null;

  if (clean === '') return (await fileExists(path.join(distDir, 'index.html'))) ? 'index.html' : null;
  if (clean.endsWith('/')) {
    return (await fileExists(path.join(distDir, clean, 'index.html'))) ? `${clean}index.html` : null;
  }
  if (await fileExists(resolved)) return clean;
  if (await fileExists(path.join(resolved, 'index.html'))) return `${clean}/index.html`;
  return null;
}

async function checkInternalRef({ rawRef, htmlRelPath, distDir, deploy }) {
  const ref = rawRef.trim();
  if (!ref || ref.startsWith('#')) return { checked: false, ok: true };
  const lower = ref.toLowerCase();
  if (
    lower.startsWith('mailto:') ||
    lower.startsWith('tel:') ||
    lower.startsWith('javascript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('blob:') ||
    ref.startsWith('//')
  ) {
    return { checked: false, ok: true };
  }

  if (/^https?:\/\//i.test(ref)) {
    let parsed;
    try {
      parsed = new URL(ref);
    } catch {
      return { checked: true, ok: false, reason: `Malformed URL "${ref}"` };
    }
    if (parsed.origin.toLowerCase() !== deploy.origin.toLowerCase()) return { checked: false, ok: true };

    const pathname = parsed.pathname;
    if (deploy.basePath) {
      // Allow deliberate cross-hub links on the same github.io origin (e.g. /industrial-emissions-compliance-hub/)
      if (pathname !== deploy.basePath && !pathname.startsWith(`${deploy.basePath}/`)) {
        return { checked: false, ok: true };
      }
      const subPath = pathname.slice(deploy.basePath.length);
      const found = await resolveDistTarget(distDir, subPath);
      return found
        ? { checked: true, ok: true, resolvedRelPath: found }
        : { checked: true, ok: false, reason: `Broken internal absolute URL "${ref}" -> dist/${subPath.replace(/^\/+/, '')}` };
    }

    const found = await resolveDistTarget(distDir, pathname);
    return found
      ? { checked: true, ok: true, resolvedRelPath: found }
      : { checked: true, ok: false, reason: `Broken internal absolute URL "${ref}" -> dist/${pathname.replace(/^\/+/, '')}` };
  }

  if (ref.startsWith('/')) {
    const pathOnly = ref.split('#')[0].split('?')[0];
    if (deploy.basePath) {
      if (pathOnly !== deploy.basePath && !pathOnly.startsWith(`${deploy.basePath}/`)) {
        return {
          checked: true,
          ok: false,
          reason: `Root-relative path "${ref}" misses required ghpages basePath "${deploy.basePath}"`,
        };
      }
      const subPath = pathOnly.slice(deploy.basePath.length);
      const found = await resolveDistTarget(distDir, subPath);
      return found
        ? { checked: true, ok: true, resolvedRelPath: found }
        : { checked: true, ok: false, reason: `Broken internal path "${ref}" -> dist/${subPath.replace(/^\/+/, '')}` };
    }
    const found = await resolveDistTarget(distDir, pathOnly);
    return found
      ? { checked: true, ok: true, resolvedRelPath: found }
      : { checked: true, ok: false, reason: `Broken internal path "${ref}" -> dist/${pathOnly.replace(/^\/+/, '')}` };
  }

  const htmlDir = path.posix.dirname(htmlRelPath);
  const pathOnly = ref.split('#')[0].split('?')[0];
  const joined = htmlDir === '.' ? pathOnly : path.posix.join(htmlDir, pathOnly);
  const normalized = path.posix.normalize(joined);
  if (normalized.startsWith('..')) return { checked: true, ok: false, reason: `Relative path "${ref}" escapes dist/` };
  const found = await resolveDistTarget(distDir, normalized);
  return found
    ? { checked: true, ok: true, resolvedRelPath: found }
    : { checked: true, ok: false, reason: `Broken relative path "${ref}" -> dist/${normalized}` };
}

function isTextFile(relPath) {
  const base = path.posix.basename(relPath);
  if (base === 'CNAME' || base === '.nojekyll' || base === 'LICENSE') return true;
  return TEXT_EXTENSIONS.has(path.posix.extname(relPath).toLowerCase());
}

function formatTable(rows) {
  const headers = ['Audit Gate', 'Status', 'Details'];
  const widths = [
    Math.max(headers[0].length, ...rows.map((r) => r.gate.length)),
    Math.max(headers[1].length, ...rows.map((r) => r.status.length)),
    Math.max(headers[2].length, ...rows.map((r) => r.details.length)),
  ];
  const pad = (s, n) => s + ' '.repeat(Math.max(0, n - s.length));
  const sep = `+-${'-'.repeat(widths[0])}-+-${'-'.repeat(widths[1])}-+-${'-'.repeat(widths[2])}-+`;
  return [
    sep,
    `| ${pad(headers[0], widths[0])} | ${pad(headers[1], widths[1])} | ${pad(headers[2], widths[2])} |`,
    sep,
    ...rows.map((r) => `| ${pad(r.gate, widths[0])} | ${pad(r.status, widths[1])} | ${pad(r.details, widths[2])} |`),
    sep,
  ].join('\n');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node scripts/geo-self-check.mjs [--mode=ghpages|cname] [--dist=<dir>]');
    return;
  }

  const config = await loadConfig();
  const effectiveMode = opts.mode || (config.deployMode || 'ghpages').toLowerCase();
  const deploy = resolveDeploymentUrls(config, effectiveMode);

  const distExists = await readdir(opts.distDir).then(() => true).catch(() => false);
  if (!distExists) {
    console.error(`[geo-check] FATAL: dist/ does not exist at ${opts.distDir}. Run "npm run build" first.`);
    process.exitCode = 1;
    return;
  }

  const allFiles = await walkFiles(opts.distDir);
  const htmlFiles = allFiles.filter((f) => f.relPath.endsWith('.html')).sort((a, b) => a.relPath.localeCompare(b.relPath));

  const failures = [];
  const summaryRows = [];

  // Gate 1: Required files (including active IndexNow verification key file if configured)
  const requiredList = [...REQUIRED_FILES];
  const cfgIndexNowKey = String(config.seo?.indexNowKey || '').trim();
  if (cfgIndexNowKey && /^[A-Za-z0-9-]{8,128}$/.test(cfgIndexNowKey)) {
    requiredList.push(`${cfgIndexNowKey}.txt`);
  }
  const missingFiles = [];
  for (const reqFile of requiredList) {
    const info = await fileExists(path.join(opts.distDir, reqFile));
    if (!info) {
      missingFiles.push(reqFile);
      failures.push(`[Required Files] Missing required artifact: dist/${reqFile}`);
    } else if (!ALLOW_EMPTY_FILES.has(reqFile) && info.size === 0) {
      missingFiles.push(`${reqFile} (empty)`);
      failures.push(`[Required Files] Empty (0-byte) artifact: dist/${reqFile}`);
    }
  }
  summaryRows.push({
    gate: '1. Required GEO Files',
    status: missingFiles.length === 0 ? 'PASS' : 'FAIL',
    details: `${requiredList.length - missingFiles.length}/${requiredList.length} present`,
  });

  // Gate 2: CNAME hygiene
  const cnamePath = path.join(opts.distDir, 'CNAME');
  const cnameInfo = await fileExists(cnamePath);
  let cnameOk = true;
  let cnameDetail = '';
  if (deploy.mode === 'cname') {
    if (!cnameInfo) {
      cnameOk = false;
      cnameDetail = 'Missing CNAME in cname mode';
      failures.push(`[CNAME Hygiene] Expected dist/CNAME with "${deploy.customDomain}".`);
    } else {
      const actual = (await readFile(cnamePath, 'utf8')).trim();
      if (actual !== deploy.customDomain) {
        cnameOk = false;
        cnameDetail = `CNAME mismatch ("${actual}")`;
        failures.push(`[CNAME Hygiene] dist/CNAME="${actual}", expected "${deploy.customDomain}".`);
      } else {
        cnameDetail = `CNAME = ${actual} (cname mode)`;
      }
    }
  } else {
    if (cnameInfo) {
      cnameOk = false;
      cnameDetail = 'Unexpected CNAME in ghpages mode';
      failures.push('[CNAME Hygiene] dist/CNAME MUST NOT exist in ghpages mode.');
    } else {
      cnameDetail = `No CNAME, basePath="${deploy.basePath || '/'}" (ghpages)`;
    }
  }
  summaryRows.push({
    gate: '2. CNAME & Deploy Mode',
    status: cnameOk ? 'PASS' : 'FAIL',
    details: cnameDetail,
  });

  // Gate 3: API JSON validity + 7 Lab Standards completeness + Sitemap alignment
  const jsonApiFiles = allFiles.filter((f) => f.relPath.startsWith('api/') && f.relPath.endsWith('.json'));
  let apiErrors = 0;
  let foundStdCount = 0;

  for (const jf of jsonApiFiles) {
    try {
      const parsed = JSON.parse(await readFile(jf.fullPath, 'utf8'));
      if (jf.relPath === 'api/standards.json' || jf.relPath === 'api/lab-standards.json') {
        const list = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.standards)
            ? parsed.standards
            : [];
        const present = new Set(list.map((s) => String(s?.code || s?.id || '').trim().toUpperCase()).filter(Boolean));
        const missing = REQUIRED_LAB_STANDARD_CODES.filter((c) => !present.has(c.toUpperCase()));
        if (jf.relPath === 'api/standards.json') {
          foundStdCount = REQUIRED_LAB_STANDARD_CODES.length - missing.length;
        }
        if (missing.length > 0) {
          apiErrors += 1;
          failures.push(
            `[API & Sitemap] dist/${jf.relPath} missing required lab standard(s): ${missing.join(', ')} (expected all 7: ${REQUIRED_LAB_STANDARD_CODES.join(', ')}).`
          );
        }
      }
    } catch (err) {
      apiErrors += 1;
      failures.push(`[API & Sitemap] Invalid JSON in dist/${jf.relPath}: ${err.message}`);
    }
  }

  let sitemapUrlCount = 0;
  const sitemapPath = path.join(opts.distDir, 'sitemap.xml');
  if (await fileExists(sitemapPath)) {
    const xml = await readFile(sitemapPath, 'utf8');
    const locRegex = /<loc\b[^>]*>([\s\S]*?)<\/loc>/gi;
    let m;
    while ((m = locRegex.exec(xml)) !== null) {
      const loc = m[1].trim();
      sitemapUrlCount += 1;
      if (!loc.startsWith(`${deploy.siteUrl}/`) && loc !== deploy.siteUrl) {
        apiErrors += 1;
        failures.push(`[API & Sitemap] Sitemap URL "${loc}" does not match "${deploy.siteUrl}".`);
      }
    }
    if (sitemapUrlCount === 0) {
      apiErrors += 1;
      failures.push('[API & Sitemap] dist/sitemap.xml contains 0 <loc> URLs.');
    }
  }

  summaryRows.push({
    gate: '3. API JSON & 7 Lab Stds',
    status: apiErrors === 0 ? 'PASS' : 'FAIL',
    details: `${jsonApiFiles.length} API JSONs valid, ${foundStdCount}/7 lab standards, ${sitemapUrlCount} sitemap URLs`,
  });

  // Gates 4, 5, 7: HTML Metadata, Internal Links, Media Hygiene
  let htmlMetaErrors = 0;
  let totalJsonLdBlocks = 0;
  let sameAsViolations = 0;
  let internalRefsChecked = 0;
  let brokenInternalRefs = 0;
  let imgTagsChecked = 0;
  let imgHotlinkErrors = 0;
  let imgMissingLocalErrors = 0;
  let imgMissingAltErrors = 0;

  for (const htmlFile of htmlFiles) {
    const rawHtml = await readFile(htmlFile.fullPath, 'utf8');
    const strippedHtml = stripScriptsStylesComments(rawHtml);

    const leftoverTokens = strippedHtml.match(/\{\{[A-Z0-9_]+\}\}/g);
    if (leftoverTokens?.length) {
      htmlMetaErrors += 1;
      failures.push(`[HTML Metadata] dist/${htmlFile.relPath} has unresolved token(s): ${[...new Set(leftoverTokens)].join(', ')}`);
    }

    if (/<ul\b[^>]*>\s*<ul\b/i.test(strippedHtml)) {
      htmlMetaErrors += 1;
      failures.push(`[HTML Metadata] dist/${htmlFile.relPath} contains invalid nested <ul><ul>.`);
    }

    const titleMatch = strippedHtml.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    if (!titleMatch || !titleMatch[1].trim()) {
      htmlMetaErrors += 1;
      failures.push(`[HTML Metadata] dist/${htmlFile.relPath} missing <title>.`);
    } else {
      const decodedTitle = titleMatch[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();
      if (decodedTitle.length > 65) {
        htmlMetaErrors += 1;
        failures.push(`[HTML Metadata] dist/${htmlFile.relPath} <title> length ${decodedTitle.length} > 65 ("${decodedTitle}").`);
      }
    }

    const metaTags = extractTags(strippedHtml, 'meta');
    const descTag = metaTags.find((a) => (a.name || '').toLowerCase() === 'description' && (a.content || '').trim());
    if (!descTag) {
      htmlMetaErrors += 1;
      failures.push(`[HTML Metadata] dist/${htmlFile.relPath} missing <meta name="description">.`);
    } else {
      const decodedDesc = descTag.content.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();
      if (decodedDesc.length > 160) {
        htmlMetaErrors += 1;
        failures.push(`[HTML Metadata] dist/${htmlFile.relPath} <meta description> length ${decodedDesc.length} > 160.`);
      }
    }
    if (!metaTags.find((a) => (a.property || '').toLowerCase() === 'article:modified_time' && (a.content || '').trim())) {
      htmlMetaErrors += 1;
      failures.push(`[HTML Metadata] dist/${htmlFile.relPath} missing <meta property="article:modified_time">.`);
    }
    if (!metaTags.find((a) => (a.name || '').toLowerCase() === 'referrer' && (a.content || '').trim() === 'strict-origin-when-cross-origin')) {
      htmlMetaErrors += 1;
      failures.push(`[HTML Metadata] dist/${htmlFile.relPath} missing <meta name="referrer" content="strict-origin-when-cross-origin">.`);
    }

    const linkTags = extractTags(strippedHtml, 'link');
    const canonical = linkTags.find((a) => (a.rel || '').toLowerCase().split(/\s+/).includes('canonical') && (a.href || '').trim());
    if (!canonical) {
      htmlMetaErrors += 1;
      failures.push(`[HTML Metadata] dist/${htmlFile.relPath} missing <link rel="canonical">.`);
    } else if (!canonical.href.startsWith(`${deploy.siteUrl}/`) && canonical.href !== deploy.siteUrl) {
      htmlMetaErrors += 1;
      failures.push(`[HTML Metadata] dist/${htmlFile.relPath} canonical "${canonical.href}" mismatches "${deploy.siteUrl}".`);
    }

    const mdAlt = linkTags.find(
      (a) =>
        (a.rel || '').toLowerCase().split(/\s+/).includes('alternate') &&
        (a.type || '').toLowerCase().split(';')[0].trim() === 'text/markdown' &&
        (a.href || '').trim()
    );
    if (!mdAlt) {
      htmlMetaErrors += 1;
      failures.push(`[HTML Metadata] dist/${htmlFile.relPath} missing <link rel="alternate" type="text/markdown">.`);
    }

    const ldBlocks = extractJsonLdBlocks(rawHtml);
    if (!ldBlocks.length) {
      htmlMetaErrors += 1;
      failures.push(`[JSON-LD] dist/${htmlFile.relPath} has zero JSON-LD blocks.`);
    } else {
      for (let i = 0; i < ldBlocks.length; i += 1) {
        totalJsonLdBlocks += 1;
        let parsed;
        try {
          parsed = JSON.parse(ldBlocks[i]);
        } catch (err) {
          htmlMetaErrors += 1;
          failures.push(`[JSON-LD] dist/${htmlFile.relPath} block #${i + 1} invalid JSON: ${err.message}`);
          continue;
        }
        for (const sameAsUrl of collectSameAsUrls(parsed)) {
          if (isPbnSiblingDomain(sameAsUrl, SIBLING_XICHENG_DOMAINS)) {
            sameAsViolations += 1;
            failures.push(`[Redline Gate — Anti-PBN] dist/${htmlFile.relPath} JSON-LD sameAs contains sibling domain: "${sameAsUrl}".`);
          }
          if (UNVERIFIED_SAMEAS_REGEX.test(sameAsUrl)) {
            sameAsViolations += 1;
            failures.push(`[Redline Gate — Unverified sameAs] dist/${htmlFile.relPath} JSON-LD sameAs contains unverified YouTube: "${sameAsUrl}".`);
          }
        }
      }
    }

    // Internal refs
    const attrRefRegex = /\b(href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
    let refMatch;
    while ((refMatch = attrRefRegex.exec(strippedHtml)) !== null) {
      const attrName = refMatch[1].toLowerCase();
      const rawVal = refMatch[2] ?? refMatch[3] ?? '';
      const result = await checkInternalRef({
        rawRef: rawVal,
        htmlRelPath: htmlFile.relPath,
        distDir: opts.distDir,
        deploy,
      });
      if (result.checked) {
        internalRefsChecked += 1;
        if (!result.ok) {
          brokenInternalRefs += 1;
          failures.push(`[Internal Links] dist/${htmlFile.relPath} (${attrName}): ${result.reason}`);
        }
      }
    }

    // Media Hygiene
    for (const imgAttrs of extractTags(strippedHtml, 'img')) {
      imgTagsChecked += 1;
      const rawSrc = (imgAttrs.src || '').trim();
      const rawAlt = (imgAttrs.alt || '').trim();
      if (!rawAlt) {
        imgMissingAltErrors += 1;
        failures.push(`[Media Hygiene] dist/${htmlFile.relPath} <img> ("${rawSrc}") missing non-empty alt.`);
      }
      if (!rawSrc) {
        imgMissingLocalErrors += 1;
        failures.push(`[Media Hygiene] dist/${htmlFile.relPath} <img> missing src.`);
        continue;
      }
      const lowerSrc = rawSrc.toLowerCase();
      if (lowerSrc.startsWith('//') || lowerSrc.startsWith('data:') || lowerSrc.startsWith('blob:')) {
        imgHotlinkErrors += 1;
        failures.push(`[Media Hygiene] dist/${htmlFile.relPath} <img> forbidden URI: "${rawSrc}".`);
        continue;
      }
      if (/^https?:\/\//i.test(rawSrc)) {
        let parsedImg;
        try {
          parsedImg = new URL(rawSrc);
        } catch {
          imgHotlinkErrors += 1;
          failures.push(`[Media Hygiene] dist/${htmlFile.relPath} <img> malformed URL: "${rawSrc}".`);
          continue;
        }
        if (parsedImg.origin.toLowerCase() !== deploy.origin.toLowerCase()) {
          imgHotlinkErrors += 1;
          failures.push(`[Media Hygiene] dist/${htmlFile.relPath} <img> external hotlink forbidden: "${rawSrc}".`);
          continue;
        }
      }
      const imgRes = await checkInternalRef({
        rawRef: rawSrc,
        htmlRelPath: htmlFile.relPath,
        distDir: opts.distDir,
        deploy,
      });
      if (!imgRes.checked || !imgRes.ok) {
        imgMissingLocalErrors += 1;
        failures.push(`[Media Hygiene] dist/${htmlFile.relPath} <img> failed local resolution: "${rawSrc}".`);
      } else if (imgRes.resolvedRelPath) {
        const st = await fileExists(path.join(opts.distDir, imgRes.resolvedRelPath));
        if (!st || st.size === 0) {
          imgMissingLocalErrors += 1;
          failures.push(`[Media Hygiene] dist/${htmlFile.relPath} <img> resolved to 0-byte file: dist/${imgRes.resolvedRelPath}.`);
        }
      }
    }
  }

  summaryRows.push({
    gate: '4. HTML SEO/GEO & JSON-LD',
    status: htmlMetaErrors === 0 ? 'PASS' : 'FAIL',
    details: `${htmlFiles.length} HTML pages, ${totalJsonLdBlocks} JSON-LD blocks valid`,
  });
  summaryRows.push({
    gate: '5. Internal Links & Assets',
    status: brokenInternalRefs === 0 ? 'PASS' : 'FAIL',
    details: `${internalRefsChecked} internal refs checked, ${brokenInternalRefs} broken`,
  });

  // Gate 6: Permanent Redlines
  let textFilesScanned = 0;
  let redlineHits = 0;
  for (const file of allFiles) {
    if (!isTextFile(file.relPath)) continue;
    textFilesScanned += 1;
    const lines = (await readFile(file.fullPath, 'utf8')).split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx += 1) {
      for (const rule of PERMANENT_REDLINE_PATTERNS) {
        rule.regex.lastIndex = 0;
        const m = rule.regex.exec(lines[idx]);
        if (m) {
          redlineHits += 1;
          failures.push(`[Redline Gate — ${rule.label}] dist/${file.relPath}:${idx + 1} matched "${m[0]}".`);
        }
      }
    }
  }
  summaryRows.push({
    gate: '6. Redline Security Gate',
    status: redlineHits === 0 && sameAsViolations === 0 ? 'PASS' : 'FAIL',
    details: `${textFilesScanned} files scanned, ${redlineHits} leak hits, ${sameAsViolations} sameAs violations`,
  });

  const mediaErrors = imgHotlinkErrors + imgMissingLocalErrors + imgMissingAltErrors;
  summaryRows.push({
    gate: '7. Media Hygiene & Local Assets',
    status: mediaErrors === 0 ? 'PASS' : 'FAIL',
    details: `${imgTagsChecked} <img> checked, ${imgHotlinkErrors} hotlinks, ${imgMissingLocalErrors} missing files, ${imgMissingAltErrors} missing alt`,
  });

  console.log('');
  console.log(`=== Lab-Exhaust GEO Self-Check Audit Report (mode=${deploy.mode}, siteUrl=${deploy.siteUrl}) ===`);
  console.log(formatTable(summaryRows));

  if (failures.length > 0) {
    console.error(`\n[geo-check] FAILED with ${failures.length} error(s):`);
    for (const msg of failures) console.error(`  - ${msg}`);
    console.error('');
    process.exitCode = 1;
    return;
  }
  console.log('\n[geo-check] ALL 7 GATES PASSED — dist/ is ready for GitHub Pages deployment.\n');
}

main().catch((err) => {
  console.error(`[geo-check] FATAL: ${err.message}`);
  process.exitCode = 1;
});
