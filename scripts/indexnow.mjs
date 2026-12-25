#!/usr/bin/env node
/**
 * Zero-dependency IndexNow URL submission script (Node.js >= 18) for lab-exhaust-compliance-hub.
 *
 * Reads URLs from `dist/sitemap.xml`, derives host and explicit `keyLocation` from
 * `dist/api/site-manifest.json` (`deployment.siteUrl`) with common-prefix fallback so
 * both GitHub Pages subpath (`xicheng02310-wq.github.io/lab-exhaust-compliance-hub/<key>.txt`)
 * and CNAME (`guides.xicheng-lab.com/<key>.txt`) deployments verify cleanly.
 */

import { readFile, access } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const DEFAULT_ENDPOINT = 'https://api.indexnow.org/indexnow';
const DEFAULT_SITEMAP = path.join(ROOT_DIR, 'dist', 'sitemap.xml');
const DEFAULT_CONFIG = path.join(ROOT_DIR, 'config', 'site.config.json');
const MAX_BATCH_SIZE = 10000;
const KEY_PATTERN = /^[a-zA-Z0-9-]{8,128}$/;

function parseArgs(argv) {
  const opts = {
    dryRun: false,
    optional: false,
    verifyKeyFile: false,
    help: false,
    sitemapPath: DEFAULT_SITEMAP,
    key: '',
    keyLocation: '',
    endpoint: DEFAULT_ENDPOINT,
    maxUrls: MAX_BATCH_SIZE,
  };
  for (const arg of argv) {
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--optional') opts.optional = true;
    else if (arg === '--verify-key-file') opts.verifyKeyFile = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg.startsWith('--sitemap=')) {
      const val = arg.slice('--sitemap='.length).trim();
      opts.sitemapPath = path.isAbsolute(val) ? val : path.resolve(ROOT_DIR, val);
    } else if (arg.startsWith('--key=')) opts.key = arg.slice('--key='.length).trim();
    else if (arg.startsWith('--key-location=')) opts.keyLocation = arg.slice('--key-location='.length).trim();
    else if (arg.startsWith('--endpoint=')) opts.endpoint = arg.slice('--endpoint='.length).trim();
    else if (arg.startsWith('--max-urls=')) {
      const n = Number.parseInt(arg.slice('--max-urls='.length).trim(), 10);
      if (Number.isFinite(n) && n >= 1 && n <= MAX_BATCH_SIZE) opts.maxUrls = n;
      else throw new Error(`Invalid --max-urls: ${arg}`);
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }
  return opts;
}

function decodeXmlEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

export function extractUrlsFromSitemap(xmlContent) {
  const urls = [];
  const seen = new Set();
  const locRegex = /<loc\b[^>]*>([\s\S]*?)<\/loc>/gi;
  let match;
  while ((match = locRegex.exec(xmlContent)) !== null) {
    const raw = decodeXmlEntities(match[1].trim());
    if (!raw) continue;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      const normalized = parsed.toString();
      if (!seen.has(normalized)) {
        seen.add(normalized);
        urls.push(normalized);
      }
    } catch {
      // skip invalid
    }
  }
  return urls;
}

export function deriveCommonBaseUrl(urls) {
  const parsedUrls = urls.map((u) => new URL(u));
  const origin = parsedUrls[0].origin;
  const dirSegmentsList = parsedUrls.map((u) => {
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length > 0 && /\.[a-z0-9]{2,6}$/i.test(parts[parts.length - 1])) parts.pop();
    return parts;
  });
  let common = [...dirSegmentsList[0]];
  for (let i = 1; i < dirSegmentsList.length; i += 1) {
    const next = dirSegmentsList[i];
    let k = 0;
    while (k < common.length && k < next.length && common[k] === next[k]) k += 1;
    common = common.slice(0, k);
    if (!common.length) break;
  }
  return `${origin}${common.length ? `/${common.join('/')}` : ''}`;
}

async function readKeyFromConfig() {
  try {
    const cfg = JSON.parse(await readFile(DEFAULT_CONFIG, 'utf8'));
    const c = cfg.seo?.indexNowKey || cfg.indexNowKey || '';
    return typeof c === 'string' ? c.trim() : '';
  } catch {
    return '';
  }
}

async function readSiteUrlFromManifest(distDir) {
  try {
    const manifest = JSON.parse(await readFile(path.join(distDir, 'api', 'site-manifest.json'), 'utf8'));
    const candidate = manifest.deployment?.siteUrl || manifest.siteUrl || '';
    if (typeof candidate !== 'string' || !candidate.trim()) return '';
    const parsed = new URL(candidate.trim());
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return '';
  }
}

export function buildIndexNowPayload({ urls, key, keyLocation, manifestSiteUrl = '' }) {
  const host = new URL(urls[0]).host;
  const matchingUrls = [];
  const skippedUrls = [];
  for (const u of urls) {
    if (new URL(u).host === host) matchingUrls.push(u);
    else skippedUrls.push(u);
  }
  let baseUrl = '';
  if (manifestSiteUrl) {
    try {
      if (new URL(manifestSiteUrl).host === host) baseUrl = manifestSiteUrl.replace(/\/+$/, '');
    } catch {
      // fallback
    }
  }
  if (!baseUrl) baseUrl = deriveCommonBaseUrl(matchingUrls);
  return {
    payload: {
      host,
      key,
      keyLocation: keyLocation || `${baseUrl}/${key}.txt`,
      urlList: matchingUrls,
    },
    skippedUrls,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node scripts/indexnow.mjs [--dry-run] [--optional] [--key=<key>]');
    return;
  }

  const sitemapXml = await readFile(opts.sitemapPath, 'utf8');
  const allUrls = extractUrlsFromSitemap(sitemapXml);
  if (!allUrls.length) {
    console.error('[indexnow] ERROR: Zero URLs found in dist/sitemap.xml');
    process.exitCode = 1;
    return;
  }

  let resolvedKey = opts.key || (process.env.INDEXNOW_KEY || '').trim() || (await readKeyFromConfig());
  if (!resolvedKey) {
    if (opts.dryRun) {
      resolvedKey = 'DRY-RUN-PLACEHOLDER-KEY-00000000';
      console.log('[indexnow] Notice: INDEXNOW_KEY not set; using placeholder key for --dry-run.');
    } else if (opts.optional) {
      console.log('[indexnow] SKIPPED: INDEXNOW_KEY secret is not configured.');
      return;
    } else {
      console.error('[indexnow] ERROR: INDEXNOW_KEY is required (or pass --dry-run).');
      process.exitCode = 1;
      return;
    }
  }

  if (!opts.dryRun && !KEY_PATTERN.test(resolvedKey)) {
    console.error('[indexnow] ERROR: Invalid INDEXNOW_KEY format ([a-zA-Z0-9-]{8,128}).');
    process.exitCode = 1;
    return;
  }

  const distDir = path.dirname(opts.sitemapPath);
  if (opts.verifyKeyFile && !opts.dryRun) {
    const keyFile = path.join(distDir, `${resolvedKey}.txt`);
    await access(keyFile, fsConstants.R_OK);
    const content = (await readFile(keyFile, 'utf8')).trim();
    if (content !== resolvedKey) throw new Error(`Key file mismatch at ${keyFile}`);
  }

  const manifestSiteUrl = await readSiteUrlFromManifest(distDir);
  const { payload } = buildIndexNowPayload({
    urls: allUrls,
    key: resolvedKey,
    keyLocation: opts.keyLocation,
    manifestSiteUrl,
  });

  if (opts.dryRun) {
    console.log(`[indexnow] [DRY-RUN] Endpoint : POST ${opts.endpoint}`);
    console.log(`[indexnow] [DRY-RUN] Host     : ${payload.host}`);
    console.log(`[indexnow] [DRY-RUN] KeyLoc   : ${payload.keyLocation}`);
    console.log(`[indexnow] [DRY-RUN] URLs     : ${payload.urlList.length}`);
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  const res = await fetch(opts.endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'User-Agent': 'lab-exhaust-compliance-hub-indexnow/1.0',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  const txt = (await res.text().catch(() => '')).trim();
  console.log(`[indexnow] HTTP ${res.status} (${payload.urlList.length} URLs)${txt ? `: ${txt}` : ''}`);
  if (res.status !== 200 && res.status !== 202) process.exitCode = 1;
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectRun) {
  main().catch((err) => {
    console.error(`[indexnow] FATAL: ${err.message}`);
    process.exitCode = 1;
  });
}
