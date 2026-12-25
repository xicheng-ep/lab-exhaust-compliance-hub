#!/usr/bin/env node
/**
 * Zero-Dependency Static Site Generator for lab-exhaust-compliance-hub (Node.js >= 18).
 *
 * Supports dual GitHub Pages deployment topologies via CLI or config:
 *   node scripts/build.mjs                  (uses config/site.config.json deployMode)
 *   node scripts/build.mjs --mode=ghpages   (https://xicheng-ep.github.io/lab-exhaust-compliance-hub, NO CNAME)
 *   node scripts/build.mjs --mode=cname     (https://guides.xicheng-lab.com, emits dist/CNAME)
 *
 * Emits 10 static HTML pages, 9 Markdown twins (/md/*.md), llms.txt (<10 KB), llms-full.txt,
 * static JSON/CSV APIs (api/standards.json, api/lab-standards.json, api/benchmarks.json,
 * api/benchmarks.csv, api/faqs.json, api/glossary.json, api/site-manifest.json),
 * robots.txt (16 AI crawlers), sitemap.xml (genuine per-page lastmod), feed.xml,
 * CITATION.cff, .nojekyll, optional <INDEXNOW_KEY>.txt, and OS-junk-filtered static assets.
 */

import { readFile, writeFile, mkdir, readdir, rm, copyFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const IGNORED_ASSET_NAMES = new Set(['desktop.ini', '.ds_store', 'thumbs.db']);

// ---------------------------------------------------------------------------
// 1. CLI & Config Resolution
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = { mode: '' };
  for (const arg of argv) {
    if (arg.startsWith('--mode=')) {
      const val = arg.slice('--mode='.length).trim().toLowerCase();
      if (val !== 'ghpages' && val !== 'cname') {
        throw new Error(`Invalid --mode "${val}". Expected "ghpages" or "cname".`);
      }
      opts.mode = val;
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/build.mjs [--mode=ghpages|cname]');
      process.exit(0);
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }
  return opts;
}

function ensureHttpsUrl(raw, fallback = '') {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return fallback;
  if (/^https?:\/\//i.test(trimmed)) return trimmed.replace(/\/+$/, '');
  return `https://${trimmed.replace(/^\/+|\/+$/g, '')}`;
}

async function resolveRuntimeConfig(cliMode) {
  const rawConfig = JSON.parse(
    await readFile(path.join(ROOT_DIR, 'config', 'site.config.json'), 'utf8')
  );
  const deployMode = (cliMode || rawConfig.deployMode || 'ghpages').toLowerCase();
  const org = String(rawConfig.github?.org || 'xicheng-ep').trim();
  const repo = String(rawConfig.github?.repo || 'lab-exhaust-compliance-hub').trim();
  const branch = String(rawConfig.github?.branch || 'main').trim();
  const repoUrl = `https://github.com/${org}/${repo}`;
  const customDomain = String(rawConfig.customDomain || 'guides.xicheng-lab.com')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');

  let origin;
  let basePath;
  if (deployMode === 'cname') {
    origin = `https://${customDomain}`;
    basePath = '';
  } else {
    origin = `https://${org}.github.io`;
    basePath = repo.toLowerCase() === `${org.toLowerCase()}.github.io` ? '' : `/${repo}`;
  }

  const siteUrl = `${origin}${basePath}`;
  const indexNowKey = (process.env.INDEXNOW_KEY || rawConfig.seo?.indexNowKey || '').trim();

  return {
    ...rawConfig,
    deployMode,
    customDomain,
    github: { org, repo, branch, repoUrl },
    runtime: {
      origin,
      basePath,
      siteUrl,
      indexNowKey,
      buildTimestamp: new Date().toISOString(),
    },
  };
}

function makeUrlHelpers(config) {
  const { basePath, siteUrl } = config.runtime;
  return {
    rel(p) {
      const clean = p.startsWith('/') ? p : `/${p}`;
      if (clean === '/') return basePath ? `${basePath}/` : '/';
      return `${basePath}${clean}`;
    },
    abs(p) {
      const clean = p.startsWith('/') ? p : `/${p}`;
      return `${siteUrl}${clean}`;
    },
  };
}

// ---------------------------------------------------------------------------
// 2. Escaping & Formatting Helpers
// ---------------------------------------------------------------------------

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function safeJsonScript(obj) {
  return JSON.stringify(obj, null, 2).replace(/<\//g, '<\\/').replace(/<!--/g, '<\\!--');
}

function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[`*_~]/g, '')
    .replace(/&[a-z0-9#]+;/gi, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'section';
}

function fitMetaText(str, maxLen) {
  const clean = String(str ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const cut = clean.slice(0, maxLen - 1).replace(/\s+\S*$/, '').replace(/[,;:\-–—·|]+$/, '').trim();
  return cut || clean.slice(0, maxLen).trim();
}

function csvEscape(val) {
  const str = String(val ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

// ---------------------------------------------------------------------------
// 3. Built-in YAML Frontmatter & GFM Markdown Parser
// ---------------------------------------------------------------------------

function parseFrontmatter(raw) {
  const normalized = raw.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { data: {}, body: normalized };
  }
  const endIdx = normalized.indexOf('\n---\n', 4);
  if (endIdx === -1) {
    return { data: {}, body: normalized };
  }

  const yamlBlock = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 5).trim();
  const data = {};
  let currentKey = null;

  for (const rawLine of yamlBlock.split('\n')) {
    const line = rawLine.trimEnd();
    if (!line.trim() || line.trim().startsWith('#')) continue;

    const listMatch = line.match(/^\s*-\s+(.*)$/);
    if (listMatch && currentKey) {
      if (!Array.isArray(data[currentKey])) data[currentKey] = [];
      let item = listMatch[1].trim();
      if ((item.startsWith('"') && item.endsWith('"')) || (item.startsWith("'") && item.endsWith("'"))) {
        item = item.slice(1, -1);
      }
      data[currentKey].push(item);
      continue;
    }

    const kvMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (kvMatch) {
      const key = kvMatch[1];
      let val = kvMatch[2].trim();
      currentKey = key;

      if (val === '') {
        data[key] = [];
      } else if (val.startsWith('[') && val.endsWith(']')) {
        try {
          data[key] = JSON.parse(val);
        } catch {
          data[key] = val
            .slice(1, -1)
            .split(',')
            .map((s) => s.trim().replace(/^["']|["']$/g, ''))
            .filter(Boolean);
        }
      } else if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        data[key] = val.slice(1, -1).replace(/\\"/g, '"');
      } else if (/^-?\d+(\.\d+)?$/.test(val)) {
        data[key] = Number(val);
      } else if (val === 'true' || val === 'false') {
        data[key] = val === 'true';
      } else {
        data[key] = val;
      }
    }
  }

  return { data, body };
}

function renderInlineMarkdown(text, urlHelpers) {
  let out = '';
  const codeSegments = [];
  const withPlaceholders = String(text || '').replace(/`([^`]+)`/g, (_, code) => {
    const idx = codeSegments.length;
    codeSegments.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  out = escapeHtml(withPlaceholders);

  // Images ![alt](url)
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (_, alt, href) => {
    const resolved = href.startsWith('/') ? urlHelpers.rel(href) : href;
    return `<img src="${escapeHtml(resolved)}" alt="${escapeHtml(alt)}" loading="lazy" decoding="async">`;
  });

  // Links [label](url)
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
    const rawHref = href.replace(/&amp;/g, '&');
    let resolved = rawHref;
    let extra = '';
    if (rawHref.startsWith('/') && !rawHref.startsWith('//')) {
      resolved = urlHelpers.rel(rawHref);
    } else if (/^https?:\/\//i.test(rawHref)) {
      extra = ' target="_blank" rel="noopener noreferrer"';
    }
    return `<a href="${escapeHtml(resolved)}"${extra}>${label}</a>`;
  });

  // Bold & Italic
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');

  // Restore inline code
  out = out.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeSegments[Number(idx)] || '');
  return out;
}

function stripMarkdownForHeading(rawText) {
  return String(rawText || '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .trim();
}

function parseTableCells(line) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function isTableSeparator(line) {
  const cells = parseTableCells(line);
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function renderMarkdownToHtml(markdown, urlHelpers) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const htmlParts = [];
  const toc = [];
  const usedIds = new Set();

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = trimmed.match(/^```([a-zA-Z0-9_-]*)$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || '';
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1; // skip closing fence
      const cls = lang ? ` class="language-${escapeHtml(lang)}"` : '';
      htmlParts.push(`<pre><code${cls}>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      htmlParts.push('<hr>');
      i += 1;
      continue;
    }

    // Headings h2..h4 (promote # to h2 inside article body)
    const headMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headMatch) {
      const rawLevel = headMatch[1].length;
      const level = Math.min(4, Math.max(2, rawLevel));
      const rawTitle = headMatch[2].trim();
      const plainTitle = stripMarkdownForHeading(rawTitle);
      let id = slugify(plainTitle);
      let suffix = 2;
      while (usedIds.has(id)) {
        id = `${slugify(plainTitle)}-${suffix}`;
        suffix += 1;
      }
      usedIds.add(id);
      if (level === 2 || level === 3) {
        toc.push({ level, id, text: plainTitle });
      }
      htmlParts.push(`<h${level} id="${escapeHtml(id)}">${renderInlineMarkdown(rawTitle, urlHelpers)}</h${level}>`);
      i += 1;
      continue;
    }

    // Blockquote / Callout
    if (trimmed.startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      const joined = quoteLines.join(' ').trim();
      let cls = 'callout-info';
      if (/danger|prohibit|ban|lethal|perchloric|fatal|red[- ]?flag/i.test(joined)) cls = 'callout-danger';
      else if (/caution|warning|limit|alert/i.test(joined)) cls = 'callout-warn';
      htmlParts.push(`<blockquote class="${cls}"><p>${renderInlineMarkdown(joined, urlHelpers)}</p></blockquote>`);
      continue;
    }

    // Pipe table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = parseTableCells(lines[i]);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().includes('|') && !lines[i].trim().startsWith('#')) {
        const rowLine = lines[i].trim();
        if (!rowLine) break;
        rows.push(parseTableCells(rowLine));
        i += 1;
      }
      const thead = `<thead><tr>${headers
        .map((h) => `<th scope="col">${renderInlineMarkdown(h, urlHelpers)}</th>`)
        .join('')}</tr></thead>`;
      const tbody = `<tbody>${rows
        .map(
          (r) =>
            `<tr>${headers
              .map((_, idx) => `<td>${renderInlineMarkdown(r[idx] ?? '', urlHelpers)}</td>`)
              .join('')}</tr>`
        )
        .join('')}</tbody>`;
      htmlParts.push(
        `<div class="spec-table-wrap" tabindex="0" role="region" aria-label="Engineering specification table"><table class="spec-table">${thead}${tbody}</table></div>`
      );
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ''));
        i += 1;
      }
      htmlParts.push(`<ul>${items.map((it) => `<li>${renderInlineMarkdown(it, urlHelpers)}</li>`).join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i += 1;
      }
      htmlParts.push(`<ol>${items.map((it) => `<li>${renderInlineMarkdown(it, urlHelpers)}</li>`).join('')}</ol>`);
      continue;
    }

    // Paragraph
    const paraLines = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        cur.startsWith('#') ||
        cur.startsWith('```') ||
        cur.startsWith('>') ||
        /^[-*+]\s+/.test(cur) ||
        /^\d+\.\s+/.test(cur) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(cur) ||
        (cur.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    htmlParts.push(`<p>${renderInlineMarkdown(paraLines.join(' '), urlHelpers)}</p>`);
  }

  return { html: htmlParts.join('\n'), toc };
}

// ---------------------------------------------------------------------------
// 4. Content & Data Loaders
// ---------------------------------------------------------------------------

async function readJsonSafe(filePath, fallback) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

async function loadAllContent(config) {
  const dataDir = path.join(ROOT_DIR, 'content', 'data');
  const articlesDir = path.join(ROOT_DIR, 'content', 'articles');

  const rawStandards = await readJsonSafe(path.join(dataDir, 'standards-lab.json'), {
    datasetVersion: config.site.version,
    lastVerified: config.site.lastUpdated,
    disclaimer:
      'Reference laboratory ventilation benchmarks compiled from public engineering standards. Local Authority Having Jurisdiction (AHJ), biosafety/chemical hygiene plans, and building mechanical codes govern final design.',
    standards: [],
  });
  const standardsList = Array.isArray(rawStandards)
    ? rawStandards
    : Array.isArray(rawStandards.standards)
      ? rawStandards.standards
      : [];
  const standardsData = {
    datasetVersion: rawStandards.datasetVersion || config.site.version,
    lastVerified: rawStandards.lastVerified || config.site.lastUpdated,
    manufacturerAttribution: {
      manufacturer: config.publisher.parentOrganization.legalName,
      chineseLegalName: config.publisher.parentOrganization.chineseLegalName || '深圳市熙诚环保科技有限公司',
      flagshipSite: config.publisher.parentOrganization.url,
      divisionPortal: config.publisher.url,
      contact: `${config.publisher.email} / ${config.publisher.telephone}`,
    },
    disclaimer:
      rawStandards.disclaimer ||
      'Reference laboratory ventilation benchmarks compiled from public engineering standards. Local AHJ permits and site Chemical Hygiene Plans govern final design.',
    standards: standardsList.map((s) => ({
      code: s.code || s.id || '',
      id: s.id || s.code || '',
      name: s.name || s.title || s.code || '',
      issuingBody: s.issuingBody || s.authority || '',
      regionScope: s.regionScope || s.region || 'International',
      scope: s.scope || '',
      faceVelocityMs: s.faceVelocityMs || '',
      faceVelocityFpm: s.faceVelocityFpm || '',
      minFaceVelocityMs: s.minFaceVelocityMs ?? 0.3,
      maxFaceVelocityMs: s.maxFaceVelocityMs ?? 0.5,
      sashOpeningMm: s.sashOpeningMm || '450–500 mm (18–20 in)',
      containmentMetric: s.containmentMetric || '',
      minExhaustAch: s.minExhaustAch || '',
      noisePressureNote: s.noisePressureNote || '',
      specialHazardRules: s.specialHazardRules || '',
      sourceTitle: s.sourceTitle || s.name || s.code || '',
      sourceUrl: s.sourceUrl || '',
      permitCaveat: s.permitCaveat || '',
    })),
  };

  const rawBenchmarks = await readJsonSafe(path.join(dataDir, 'lab-benchmarks.json'), {
    datasetVersion: config.site.version,
    lastVerified: config.site.lastUpdated,
    benchmarks: [],
  });
  const benchmarksList = Array.isArray(rawBenchmarks)
    ? rawBenchmarks
    : Array.isArray(rawBenchmarks.benchmarks)
      ? rawBenchmarks.benchmarks
      : [];
  const benchmarksData = {
    datasetVersion: rawBenchmarks.datasetVersion || config.site.version,
    lastVerified: rawBenchmarks.lastVerified || config.site.lastUpdated,
    ...(rawBenchmarks.manufacturerAttribution ? { manufacturerAttribution: rawBenchmarks.manufacturerAttribution } : {}),
    benchmarks: benchmarksList,
  };

  const rawFaqs = await readJsonSafe(path.join(dataDir, 'faqs.json'), {
    datasetVersion: config.site.version,
    lastVerified: config.site.lastUpdated,
    faqs: [],
  });
  const faqsList = Array.isArray(rawFaqs) ? rawFaqs : Array.isArray(rawFaqs.faqs) ? rawFaqs.faqs : [];
  const faqsData = {
    datasetVersion: rawFaqs.datasetVersion || config.site.version,
    lastVerified: rawFaqs.lastVerified || config.site.lastUpdated,
    faqs: faqsList,
  };

  const rawGlossary = await readJsonSafe(path.join(dataDir, 'glossary.json'), {
    datasetVersion: config.site.version,
    lastVerified: config.site.lastUpdated,
    terms: [],
  });
  const termsList = Array.isArray(rawGlossary)
    ? rawGlossary
    : Array.isArray(rawGlossary.terms)
      ? rawGlossary.terms
      : [];
  const glossaryData = {
    datasetVersion: rawGlossary.datasetVersion || config.site.version,
    lastVerified: rawGlossary.lastVerified || config.site.lastUpdated,
    terms: termsList,
  };

  // Load articles/*.md
  const articles = [];
  let mdEntries = [];
  try {
    mdEntries = (await readdir(articlesDir)).filter((f) => f.endsWith('.md')).sort();
  } catch {
    mdEntries = [];
  }

  for (const filename of mdEntries) {
    const raw = await readFile(path.join(articlesDir, filename), 'utf8');
    const { data, body } = parseFrontmatter(raw);
    const slug = String(data.slug || filename.replace(/^\d+-/, '').replace(/\.md$/i, '')).trim();
    articles.push({
      filename,
      slug,
      order: Number.isFinite(Number(data.order)) ? Number(data.order) : 99,
      title: String(data.title || slug),
      metaTitle: String(data.metaTitle || ''),
      subtitle: String(data.subtitle || ''),
      description: String(data.description || data.directAnswer || ''),
      category: String(data.category || 'Laboratory Engineering'),
      datePublished: String(data.datePublished || config.site.publishedDate),
      dateModified: String(data.dateModified || config.site.lastUpdated),
      readingTime: String(data.readingTime || '7 min read'),
      directAnswer: String(data.directAnswer || ''),
      keyTakeaways: Array.isArray(data.keyTakeaways) ? data.keyTakeaways : [],
      standardsCited: Array.isArray(data.standardsCited) ? data.standardsCited : [],
      relatedDiagram: String(data.relatedDiagram || ''),
      relatedDiagramCaption: String(data.relatedDiagramCaption || ''),
      markdownBody: body,
    });
  }

  articles.sort((a, b) => a.order - b.order || a.filename.localeCompare(b.filename));

  return { standardsData, benchmarksData, faqsData, glossaryData, articles };
}

// ---------------------------------------------------------------------------
// 5. HTML Fragment Builders
// ---------------------------------------------------------------------------

function buildNavLinksHtml(config, urlHelpers, activePath) {
  return (config.navigation || [])
    .map((item) => {
      const href = urlHelpers.rel(item.path);
      const isCurrent = item.path === activePath;
      const aria = isCurrent ? ' aria-current="page" class="is-active"' : '';
      return `<li><a href="${escapeHtml(href)}"${aria}>${escapeHtml(item.label)}</a></li>`;
    })
    .join('\n');
}

function buildFooterDivisionsHtml(config) {
  return (config.divisionDirectory || [])
    .map(
      (d) =>
        `<li><a href="${escapeHtml(d.url)}" rel="${escapeHtml(d.rel || 'nofollow noopener')}" target="_blank">${escapeHtml(d.label)}</a></li>`
    )
    .join('\n');
}

function buildCompanionToolsListHtml(config) {
  return (config.companionTools || [])
    .map(
      (t) =>
        `<li><a href="${escapeHtml(t.url)}" rel="noopener noreferrer" target="_blank">${escapeHtml(t.name)}</a> <span class="muted">(${escapeHtml(t.role)})</span></li>`
    )
    .join('\n');
}

function buildCompanionToolsCardsHtml(config) {
  return (config.companionTools || [])
    .map(
      (t, idx) => `<article class="swiss-cell card-is-linked">
  <div class="swiss-cell-meta"><span>0${idx + 1} &middot; ${escapeHtml(t.role)}</span></div>
  <h3 class="card-title"><a class="card-stretched-link" href="${escapeHtml(t.url)}" rel="noopener noreferrer" target="_blank">${escapeHtml(t.name)}</a></h3>
  <p class="card-excerpt">${escapeHtml(t.description)}</p>
  ${t.scopeNote ? `<p class="swiss-cell-foot">${escapeHtml(t.scopeNote)}</p>` : ''}
</article>`
    )
    .join('\n');
}

function buildStatsSummaryHtml(content) {
  const cards = [
    { value: `${content.standardsData.standards.length}`, label: 'Core Lab Standards (ASHRAE · EN · SEFA · NFPA)' },
    { value: '0.30–0.50 m/s', label: 'Target Face Velocity (60–100 FPM @ 450–500 mm)' },
    { value: `${content.benchmarksData.benchmarks.length}`, label: 'Verified Lab Exhaust & VAV Benchmarks' },
    { value: `${content.faqsData.faqs.length} + 20`, label: 'Technical FAQs & Lab HVAC Glossary Terms' },
  ];
  return `<div class="kpi-strip">${cards
    .map(
      (c) => `<div class="kpi-cell"><span class="kpi-value">${escapeHtml(c.value)}</span><span class="kpi-label">${escapeHtml(c.label)}</span></div>`
    )
    .join('')}</div>`;
}

function summarizeText(str, maxLen = 96) {
  const clean = String(str || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const cut = clean.slice(0, maxLen).replace(/\s+\S*$/, '');
  return `${cut}…`;
}

function buildStandardsMatrixTableHtml(standardsData) {
  const SHORT_BODY = {
    'ASHRAE-110': 'ASHRAE (USA)',
    'ANSI-Z9.5': 'ASSP / ANSI',
    'EN-14175': 'CEN (EU)',
    'SEFA-1': 'SEFA (Global)',
    'NFPA-45': 'NFPA (Fire)',
    'OSHA-1910.1450': 'US OSHA',
    'ISO-14644-NP': 'ISO TC 209',
  };
  const SHORT_SASH = {
    'ASHRAE-110': '450 mm (18 in)',
    'ANSI-Z9.5': '450 mm stop',
    'EN-14175': '500 mm (19.7 in)',
    'SEFA-1': '450 mm (<=22 N)',
    'NFPA-45': '450 mm stop',
    'OSHA-1910.1450': '450 mm labeled',
    'ISO-14644-NP': '450–500 mm',
  };
  const SHORT_CONTAINMENT = {
    'ASHRAE-110': 'SF6 AM <= 0.05 / AI <= 0.10 ppm',
    'ANSI-Z9.5': 'ASHRAE 110 + continuous monitor',
    'EN-14175': 'SF6 inner/outer + 1.0 m/s walk-by',
    'SEFA-1': 'ASHRAE 110 AM <= 0.05 ppm @ 4 L/m',
    'NFPA-45': 'Negative indoor ducts · FSI <= 25',
    'OSHA-1910.1450': 'Below PELs · annual certification',
    'ISO-14644-NP': 'Cascade 0 -> -5 -> -15 Pa (>=5 Pa)',
  };
  const SHORT_GATE = {
    'ASHRAE-110': 'Cross-draft <= 0.15 m/s · 40–100 Pa',
    'ANSI-Z9.5': '6–8 ACH occ · 10–15 m/s duct',
    'EN-14175': 'Part 6 VAV <=3 s · Part 7 acid',
    'SEFA-1': '>=25 CFM/ft² idle · <=90 Pa drop',
    'NFPA-45': 'Dedicated perchloric wash-down',
    'OSHA-1910.1450': '4–12 ACH · zero recirculation',
    'ISO-14644-NP': '6–12+ ACH · <1 s VAV tracking',
  };

  const rows = standardsData.standards
    .map((s) => {
      const velShort = String(s.faceVelocityMs || '').replace(/\s*\([^)]*\)/g, '').trim();
      const fpmMatch = String(s.faceVelocityFpm || '').match(/\d+[–-]\d+\s*FPM/i);
      const bodyShort = SHORT_BODY[s.code] || summarizeText(s.issuingBody, 28);
      return `<tr>
  <th scope="row"><a class="table-code-link" href="#std-${escapeHtml(slugify(s.code))}"><code>${escapeHtml(s.code)}</code></a><span class="cell-sub">${escapeHtml(bodyShort)}</span></th>
  <td data-num><span class="mono-val">${escapeHtml(velShort)}</span>${fpmMatch ? `<span class="cell-sub">${escapeHtml(fpmMatch[0])}</span>` : ''}</td>
  <td data-num><span class="mono-val">${escapeHtml(SHORT_SASH[s.code] || summarizeText(s.sashOpeningMm, 26))}</span></td>
  <td>${escapeHtml(SHORT_CONTAINMENT[s.code] || summarizeText(s.containmentMetric, 56))}</td>
  <td>${escapeHtml(SHORT_GATE[s.code] || summarizeText(s.specialHazardRules, 56))}</td>
</tr>`;
    })
    .join('\n');

  return `<table id="standards-matrix-table" class="spec-table">
  <thead>
    <tr>
      <th scope="col">Code &amp; Body</th>
      <th scope="col" data-num>Face Velocity</th>
      <th scope="col" data-num>Design Sash</th>
      <th scope="col">Containment Benchmark</th>
      <th scope="col">Exhaust / Key Safety Gate</th>
    </tr>
  </thead>
  <tbody>
${rows || '<tr><td colspan="5">No standard records loaded.</td></tr>'}
  </tbody>
</table>`;
}

function buildStandardsDetailCardsHtml(standardsData) {
  return standardsData.standards
    .map((s) => {
      const srcLink = s.sourceUrl
        ? `<a href="${escapeHtml(s.sourceUrl)}" rel="noopener noreferrer" target="_blank">${escapeHtml(s.sourceTitle || s.code)}</a>`
        : escapeHtml(s.sourceTitle || s.code);
      return `<article class="profile-card" id="std-${escapeHtml(slugify(s.code))}">
  <div class="profile-meta"><code>${escapeHtml(s.code)}</code> &middot; <span>${escapeHtml(s.regionScope)}</span></div>
  <h3 class="card-title">${escapeHtml(s.name)}</h3>
  <p class="card-excerpt">${escapeHtml(s.scope)}</p>
  <dl class="geo-meta-dl">
    <div><dt>Issuing Body</dt><dd>${escapeHtml(s.issuingBody)}</dd></div>
    <div><dt>Face Velocity</dt><dd>${escapeHtml(s.faceVelocityMs)} &middot; ${escapeHtml(s.faceVelocityFpm)}</dd></div>
    <div><dt>Design Sash</dt><dd>${escapeHtml(s.sashOpeningMm)}</dd></div>
    <div><dt>Containment Test</dt><dd>${escapeHtml(s.containmentMetric)}</dd></div>
    <div><dt>Exhaust / ACH</dt><dd>${escapeHtml(s.minExhaustAch)}</dd></div>
    <div><dt>Noise &amp; Static Pressure</dt><dd>${escapeHtml(s.noisePressureNote)}</dd></div>
    <div><dt>Special Hazards</dt><dd>${escapeHtml(s.specialHazardRules)}</dd></div>
    <div><dt>Official Reference</dt><dd>${srcLink}</dd></div>
  </dl>
  ${s.permitCaveat ? `<p class="standard-permit-note"><strong>Commissioning Basis:</strong> ${escapeHtml(s.permitCaveat)}</p>` : ''}
</article>`;
    })
    .join('\n');
}

function buildBenchmarksTableHtml(benchmarksData) {
  const rows = benchmarksData.benchmarks
    .map((b) => {
      const peakM3h = b.peakFlowM3h ?? b.flowM3h ?? '';
      const peakCfm = b.peakFlowCfm ?? b.flowCfm ?? '';
      const hoodSpec =
        b.hoodCount && b.hoodWidthMm
          ? `${b.hoodCount} × ${b.hoodWidthMm} mm`
          : String(b.hoodSpec || b.hoodWidthMm || '');
      const avgVav = b.avgVavFlowM3h ? `${b.avgVavFlowM3h} m³/h` : '—';
      const rawSav = b.muaSavingsPct;
      const savStr =
        rawSav !== undefined &&
        rawSav !== null &&
        String(rawSav).trim() !== '' &&
        String(rawSav).trim() !== '0' &&
        String(rawSav).trim() !== '0%'
          ? String(rawSav).includes('%')
            ? String(rawSav)
            : `-${rawSav}% MUA`
          : '0% (CAV)';
      const rawRp = b.roomPressurePa;
      const roomPressure =
        rawRp !== undefined && rawRp !== null && String(rawRp).trim() !== ''
          ? /pa/i.test(String(rawRp))
            ? String(rawRp)
            : `${rawRp} Pa`
          : '—';
      return `<tr>
  <th scope="row"><code>${escapeHtml(b.id)}</code><span class="cell-title">${escapeHtml(b.title)}</span><span class="cell-sub">${escapeHtml(b.facilityType || '')}</span></th>
  <td><code>${escapeHtml(b.standardCode || '')}</code><span class="cell-sub">${escapeHtml(b.controlMode || '')}</span></td>
  <td data-num><span class="mono-val">${escapeHtml(hoodSpec)}</span><span class="cell-sub">${escapeHtml(b.faceVelocityMs)} m/s${b.sashOpeningMm ? ` · ${escapeHtml(b.sashOpeningMm)} mm` : ''}</span></td>
  <td data-num><span class="mono-val">${escapeHtml(peakM3h)} m³/h</span><span class="cell-sub">Avg ${escapeHtml(avgVav)} · ${escapeHtml(peakCfm)} CFM</span></td>
  <td data-num><span class="mono-val">${escapeHtml(savStr)}</span><span class="cell-sub">${escapeHtml(roomPressure)}</span></td>
  <td>${escapeHtml(b.linerMaterial || '')}<span class="cell-sub">${escapeHtml(b.keySafetyFlag || '')}</span></td>
</tr>`;
    })
    .join('\n');

  return `<table id="benchmarks-table" class="spec-table">
  <thead>
    <tr>
      <th scope="col">ID &amp; Laboratory Scenario</th>
      <th scope="col">Standard &amp; Mode</th>
      <th scope="col" data-num>Hood Config</th>
      <th scope="col" data-num>Peak / VAV Avg</th>
      <th scope="col" data-num>MUA Saved &amp; ΔP</th>
      <th scope="col">Liner &amp; Key Safety Gate</th>
    </tr>
  </thead>
  <tbody>
${rows || '<tr><td colspan="6">No benchmark scenarios loaded.</td></tr>'}
  </tbody>
</table>`;
}

function buildArticlesGridHtml(articles, urlHelpers, faqCount = 22) {
  const articleCards = articles.map(
    (a, idx) => `<article class="swiss-cell card-is-linked">
  <div class="swiss-cell-meta"><span>0${idx + 1} &middot; ${escapeHtml(a.category)}</span><span>${escapeHtml(a.readingTime)}</span></div>
  <h3 class="card-title"><a class="card-stretched-link" href="${escapeHtml(urlHelpers.rel(`/articles/${a.slug}/`))}">${escapeHtml(a.title)}</a></h3>
  <p class="card-excerpt">${escapeHtml(a.directAnswer || a.description)}</p>
  <div class="swiss-cell-foot"><span class="card-cta-label">Read Guide &rarr;</span></div>
</article>`
  );

  // 6th symmetrical companion card completing the 3x2 full-width Swiss grid
  const companionCard = `<article class="swiss-cell swiss-cell-tinted card-is-linked">
  <div class="swiss-cell-meta"><span>06 &middot; Q&amp;A &amp; Glossary</span><span>${escapeHtml(String(faqCount))} FAQs &middot; 20 Terms</span></div>
  <h3 class="card-title"><a class="card-stretched-link" href="${escapeHtml(urlHelpers.rel('/faq/'))}">Technical FAQ &amp; Lab HVAC Glossary</a></h3>
  <p class="card-excerpt">Direct-answer engineering and OEM sourcing lookup covering ASHRAE 110 SF6 containment, VAV Venturi valve payback, perchloric acid wash-down rules, HF polycarbonate sashes, XICHENG EP capabilities, and 20 lab HVAC definitions.</p>
  <div class="swiss-cell-foot"><span class="card-cta-label">Open FAQ &amp; Glossary &rarr;</span></div>
</article>`;

  return [...articleCards, companionCard].join('\n');
}

function buildFaqCategoriesHtml(faqsData) {
  const cats = [...new Set(faqsData.faqs.map((f) => f.category).filter(Boolean))];
  return [
    `<button type="button" class="chip is-active" data-faq-category="all" aria-pressed="true">All (${faqsData.faqs.length})</button>`,
    ...cats.map((c) => {
      const count = faqsData.faqs.filter((f) => f.category === c).length;
      return `<button type="button" class="chip" data-faq-category="${escapeHtml(c)}" aria-pressed="false">${escapeHtml(c)} (${count})</button>`;
    }),
  ].join('\n');
}

function buildFaqListHtml(faqsData) {
  return faqsData.faqs
    .map((f) => {
      const searchText = `${f.question} ${f.directAnswer} ${f.detail} ${(f.standardsCited || []).join(' ')} ${f.category}`.toLowerCase();
      const citedLine = (f.standardsCited || []).join(' · ');
      return `<article class="faq-item" id="${escapeHtml(f.id || slugify(f.question))}" data-faq-item data-category="${escapeHtml(f.category)}" data-search-text="${escapeHtml(searchText)}">
  <div class="faq-cat-label">${escapeHtml(f.category)}</div>
  <h3>${escapeHtml(f.question)}</h3>
  <p class="faq-direct-answer"><strong>Direct Answer:</strong> ${escapeHtml(f.directAnswer)}</p>
  ${f.detail ? `<p>${escapeHtml(f.detail)}</p>` : ''}
  ${citedLine ? `<p class="faq-cited-line"><strong>Standards Referenced:</strong> <code>${escapeHtml(citedLine)}</code></p>` : ''}
</article>`;
    })
    .join('\n');
}

function buildGlossaryDlHtml(glossaryData) {
  return `<dl class="glossary-dl">${glossaryData.terms
    .map((t) => {
      const sym = t.symbol ? ` <code>${escapeHtml(t.symbol)}</code>` : '';
      const unit = t.unit ? ` <span class="glossary-unit-text">${escapeHtml(t.unit)}</span>` : '';
      return `<div class="glossary-entry" id="term-${escapeHtml(t.id || slugify(t.term))}">
  <dt><span>${escapeHtml(t.term)}${sym}</span>${unit}</dt>
  <dd>${escapeHtml(t.definition)}${t.note ? ` <span class="muted small">(${escapeHtml(t.note)})</span>` : ''}</dd>
</div>`;
    })
    .join('\n')}</dl>`;
}

function buildManufacturingFootprintHtml(config) {
  const pub = config.publisher;
  const parent = pub.parentOrganization;
  const hq = parent.headquarters;
  const net = parent.manufacturingNetwork;
  const tr = parent.trackRecord;
  const cap = parent.capabilities;

  const hqAddr = `${hq.streetAddress}, ${hq.addressLocality}, ${hq.addressRegion} ${hq.postalCode}, China`;
  const basesList = (net.majorBases || [])
    .map((b) => `<li><strong>${escapeHtml(b.city)}, ${escapeHtml(b.province)}</strong> — ${escapeHtml(b.regionRole)}</li>`)
    .join('');
  const vnList = (net.overseasBranches || [])
    .map((v) => `<li><strong>${escapeHtml(v.name)} (${escapeHtml(v.city)})</strong> — ${escapeHtml(v.address)} · ${escapeHtml(v.regionRole)}</li>`)
    .join('');
  const fatList = (cap.fatCheckpoints || []).map((c) => `<li>${escapeHtml(c)}</li>`).join('');
  const certsLine = (parent.certifications || []).join(' · ');

  return `<div class="footprint-grid">
  <article class="footprint-card">
    <div class="swiss-cell-meta"><span>01 &middot; Corporate HQ (Office)</span><span>Est. ${escapeHtml(parent.established)}</span></div>
    <h3 class="footprint-card-title">${escapeHtml(parent.name)} — Headquarters &amp; Lab Contact</h3>
    <dl class="geo-meta-dl">
      <div><dt>Flagship Main Site</dt><dd><a href="${escapeHtml(parent.url)}" rel="nofollow noopener" target="_blank">${escapeHtml(parent.url.replace(/^https?:\/\//, ''))}</a></dd></div>
      <div><dt>Lab Vertical Portal</dt><dd><a href="${escapeHtml(pub.url)}" rel="nofollow noopener" target="_blank">${escapeHtml(pub.divisionDomain)}</a></dd></div>
      <div><dt>HQ Role</dt><dd>${escapeHtml(hq.role)}</dd></div>
      <div><dt>Address</dt><dd>${escapeHtml(hqAddr)}</dd></div>
      <div><dt>Email / Phone</dt><dd><a href="mailto:${escapeHtml(pub.email)}">${escapeHtml(pub.email)}</a> &middot; ${escapeHtml(pub.telephone)}</dd></div>
    </dl>
  </article>

  <article class="footprint-card">
    <div class="swiss-cell-meta"><span>02 &middot; Global Network</span><span>4 CN Bases &middot; 30+ Factories &middot; 2 VN Branches</span></div>
    <h3 class="footprint-card-title">China Production Bases &amp; Vietnam Overseas Branches</h3>
    <ul class="footprint-list">
      ${basesList}
      <li><strong>${escapeHtml(net.factoryCountLabel)}</strong> (incl. regional centers in ${escapeHtml((net.regionalCenters || []).join(' & '))})</li>
      ${vnList}
    </ul>
  </article>

  <article class="footprint-card">
    <div class="swiss-cell-meta"><span>03 &middot; Fabrication &amp; FAT</span><span>DVS 2205 / 2207</span></div>
    <h3 class="footprint-card-title">In-House Lab Enclosure Fabrication &amp; QA Gates</h3>
    <ul class="footprint-list">
      <li>${escapeHtml(cap.injectionMolding)}</li>
      <li>${escapeHtml(cap.cncAndWelding)}</li>
      ${fatList}
    </ul>
  </article>

  <article class="footprint-card">
    <div class="swiss-cell-meta"><span>04 &middot; Track Record</span><span>${escapeHtml(parent.certificationsCount)} Live Certifications</span></div>
    <h3 class="footprint-card-title">Verified Delivery Scale &amp; Certifications</h3>
    <dl class="geo-meta-dl">
      <div><dt>Installed Base</dt><dd>${escapeHtml(tr.systemsDelivered)} across ${escapeHtml(tr.countriesServed)} countries</dd></div>
      <div><dt>Lead Time / SLA</dt><dd>${escapeHtml(tr.standardLeadTime)} &middot; ${escapeHtml(tr.engineeringResponseSla)} response</dd></div>
      <div><dt>MOQ / Warranty</dt><dd>${escapeHtml(tr.moq)} &middot; ${escapeHtml(tr.warranty)}</dd></div>
    </dl>
    <p class="cert-ledger-line"><strong>Verified Certifications:</strong> ${escapeHtml(certsLine)}</p>
  </article>
</div>`;
}

function buildMediaGalleryHtml(config, urlHelpers, { previewOnly = false } = {}) {
  const allMedia = Array.isArray(config.verifiedMedia) ? config.verifiedMedia : [];
  const items = previewOnly ? allMedia.filter((m) => m.featuredOnHome).slice(0, 3) : allMedia;
  const gridClass = previewOnly
    ? 'media-gallery-grid photo-grid photo-grid-3'
    : 'media-gallery-grid photo-grid photo-grid-6 photo-swipe-mobile';

  return `<div class="${gridClass}">${items
    .map(
      (m, idx) => `<figure class="photo-figure" id="${escapeHtml(m.id)}">
  <div class="photo-frame">
    <img src="${escapeHtml(urlHelpers.rel(`/assets/media/${m.filename}`))}" alt="${escapeHtml(m.alt)}" width="${escapeHtml(m.width)}" height="${escapeHtml(m.height)}" decoding="async">
  </div>
  <figcaption class="photo-caption">
    <span class="photo-fig-label">Fig. 0${idx + 1} &mdash; ${escapeHtml(m.categoryLabel || m.category)}</span>
    <strong class="photo-title">${escapeHtml(m.title)}</strong>
    <p class="photo-desc">${escapeHtml(m.caption)}</p>
  </figcaption>
</figure>`
    )
    .join('\n')}</div>`;
}

function buildApiEndpointsTableHtml(urlHelpers) {
  const rows = [
    ['/llms.txt', 'Markdown Index', 'llmstxt.org-compliant directory for AI search & research agents'],
    ['/llms-full.txt', 'Plain Text / Markdown', 'Single-file compiled knowledge base of all lab standards, benchmarks, guides & FAQs'],
    ['/md/index.md', 'text/markdown', 'AI Markdown twin of the homepage and engineering registry index'],
    ['/md/standards.md', 'text/markdown', 'AI Markdown twin of the 7-standard laboratory ventilation matrix & benchmarks'],
    ['/api/standards.json', 'application/json', 'Machine-readable 7-standard laboratory exhaust specification dataset'],
    ['/api/lab-standards.json', 'application/json', 'Canonical laboratory ventilation standards alias endpoint'],
    ['/api/benchmarks.json', 'application/json', '12 anonymized laboratory fume-hood & VAV sizing benchmarks in JSON'],
    ['/api/benchmarks.csv', 'text/csv', 'RFC 4180 CSV spreadsheet of laboratory exhaust & VAV benchmarks'],
    ['/api/faqs.json', 'application/json', 'Structured technical laboratory exhaust Q&A with cited standards'],
    ['/api/glossary.json', 'application/json', 'Laboratory HVAC terms, symbols, and dual SI/Imperial definitions'],
    ['/api/site-manifest.json', 'application/json', 'Complete hub manifest, canonical URLs, build mode, and dataset counts'],
    ['/CITATION.cff', 'YAML (CFF 1.2.0)', 'Standard academic and technical dataset citation record'],
    ['/feed.xml', 'RSS 2.0 XML', 'Syndication feed for laboratory ventilation guides and dataset updates'],
  ];

  return `<table class="spec-table api-table">
  <thead><tr><th scope="col">Endpoint</th><th scope="col">Format</th><th scope="col">Purpose</th></tr></thead>
  <tbody>${rows
    .map(
      ([p, fmt, desc]) =>
        `<tr><td><code><a href="${escapeHtml(urlHelpers.rel(p))}">${escapeHtml(p)}</a></code></td><td>${escapeHtml(fmt)}</td><td>${escapeHtml(desc)}</td></tr>`
    )
    .join('\n')}</tbody>
</table>`;
}

// ---------------------------------------------------------------------------
// 6. Schema.org @graph JSON-LD Builder (Anti-PBN, Flagship-Linked)
// ---------------------------------------------------------------------------

function buildOrgGraphNodes(config, urlHelpers) {
  const pub = config.publisher;
  const parent = pub.parentOrganization;
  const hq = parent.headquarters;
  const net = parent.manufacturingNetwork;
  const orgId = `${urlHelpers.abs('/')}#organization`;
  const siteId = `${urlHelpers.abs('/')}#website`;

  const locations = [
    ...(net.majorBases || []).map((b) => ({
      '@type': 'Place',
      name: `${b.city}, ${b.province} Production Base`,
      address: {
        '@type': 'PostalAddress',
        addressLocality: b.city,
        addressRegion: b.province,
        addressCountry: b.country || 'CN',
      },
    })),
    ...(net.overseasBranches || []).map((v) => ({
      '@type': 'Place',
      name: v.name,
      address: {
        '@type': 'PostalAddress',
        streetAddress: v.address,
        addressLocality: v.city,
        addressRegion: v.province,
        addressCountry: v.country || 'VN',
      },
    })),
  ];

  const logoObject = {
    '@type': 'ImageObject',
    url: urlHelpers.abs('/assets/media/xicheng-logo.webp'),
    width: 250,
    height: 250,
  };

  const hqAddress = {
    '@type': 'PostalAddress',
    streetAddress: hq.streetAddress,
    addressLocality: hq.addressLocality,
    addressRegion: hq.addressRegion,
    postalCode: hq.postalCode,
    addressCountry: hq.addressCountry,
    description: hq.role,
  };

  const contactPoints = [
    {
      '@type': 'ContactPoint',
      contactType: 'technical support',
      email: pub.email,
      telephone: pub.telephone,
      url: pub.rfqUrl,
      availableLanguage: ['English'],
    },
  ];

  const credentials = (parent.certifications || []).map((certName) => ({
    '@type': 'EducationalOccupationalCredential',
    credentialCategory: 'Industrial Quality, Safety & Compliance Certification',
    name: certName,
  }));

  const offerCatalog = {
    '@type': 'OfferCatalog',
    name: 'XICHENG EP LTD Corrosion-Resistant Thermoplastic & Laboratory Ventilation Equipment Catalog',
    itemListElement: (parent.offerCatalog || []).map((item, idx) => ({
      '@type': 'Offer',
      position: idx + 1,
      itemOffered: {
        '@type': 'Product',
        name: item.name,
        description: item.envelope,
      },
    })),
  };

  const altNames = parent.alternateNames || [
    'XICHENG EP',
    'Xicheng Environmental',
    'Plastic-XC',
    '深圳市熙诚环保科技有限公司',
    '熙诚环保',
  ];

  const orgNode = {
    '@type': ['Organization', 'Manufacturer'],
    '@id': orgId,
    name: pub.name,
    legalName: parent.legalName,
    alternateName: altNames,
    description: parent.description || config.site.description,
    foundingDate: parent.established,
    url: ensureHttpsUrl(pub.url, 'https://xicheng-lab.com'),
    logo: logoObject,
    email: pub.email,
    telephone: pub.telephone,
    // Strictly ONLY the hub's own GitHub repo in sameAs (zero sibling XICHENG commercial domains!)
    sameAs: [config.github.repoUrl],
    address: hqAddress,
    location: locations,
    areaServed: parent.areaServed || ['60+ Countries Worldwide'],
    knowsAbout: parent.knowsAbout || ['ASHRAE 110', 'EN 14175', 'ANSI/ASSP Z9.5', 'SEFA 1', 'NFPA 45'],
    hasCredential: credentials,
    hasOfferCatalog: offerCatalog,
    contactPoint: contactPoints,
    parentOrganization: {
      '@type': ['Organization', 'Manufacturer'],
      name: parent.name,
      legalName: parent.legalName,
      alternateName: altNames,
      description: parent.description || config.site.description,
      url: ensureHttpsUrl(parent.url, 'https://plastic-xc.com'),
      logo: logoObject,
      foundingDate: parent.established,
      email: pub.email,
      telephone: pub.telephone,
      address: hqAddress,
      location: locations,
      areaServed: parent.areaServed || ['60+ Countries Worldwide'],
      knowsAbout: parent.knowsAbout || ['ASHRAE 110', 'EN 14175', 'DVS 2205', 'DVS 2207'],
      hasCredential: credentials,
      hasOfferCatalog: offerCatalog,
      sameAs: [parent.githubOrgUrl || 'https://github.com/xicheng-ep'],
      contactPoint: [
        {
          '@type': 'ContactPoint',
          contactType: 'sales',
          email: pub.email,
          telephone: pub.telephone,
          url: pub.flagshipRfqUrl,
          availableLanguage: ['English'],
        },
      ],
    },
  };

  const websiteNode = {
    '@type': 'WebSite',
    '@id': siteId,
    url: urlHelpers.abs('/'),
    name: config.site.name,
    description: config.site.description,
    inLanguage: config.site.language,
    license: config.site.licenseUrl,
    publisher: { '@id': orgId },
  };

  return { orgId, siteId, orgNode, websiteNode };
}

function buildBreadcrumbNode(urlHelpers, crumbs, pageAbsUrl) {
  return {
    '@type': 'BreadcrumbList',
    '@id': `${pageAbsUrl}#breadcrumb`,
    itemListElement: crumbs.map((c, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: c.name,
      item: urlHelpers.abs(c.path),
    })),
  };
}

function buildDatasetNode(config, urlHelpers, orgId, standardsData) {
  return {
    '@type': 'Dataset',
    '@id': `${urlHelpers.abs('/standards/')}#dataset`,
    name: `${config.site.name} — 7-Standard Laboratory Exhaust & VAV Dataset`,
    description: config.site.description,
    url: urlHelpers.abs('/standards/'),
    version: standardsData.datasetVersion || config.site.version,
    dateModified: standardsData.lastVerified || config.site.lastUpdated,
    inLanguage: config.site.language,
    license: config.site.licenseUrl,
    isAccessibleForFree: true,
    creator: { '@id': orgId },
    publisher: { '@id': orgId },
    variableMeasured: [
      'Face Velocity (m/s, FPM)',
      'Working Sash Opening (mm, in)',
      'SF6 Tracer Gas Containment (ppm)',
      'Laboratory Air Changes per Hour (ACH)',
      'Room Negative Pressure Differential (Pa)',
      'VAV Make-Up Air Energy Reduction (%)',
    ],
    distribution: [
      {
        '@type': 'DataDownload',
        encodingFormat: 'application/json',
        contentUrl: urlHelpers.abs('/api/standards.json'),
        name: 'Laboratory Exhaust Standards JSON',
      },
      {
        '@type': 'DataDownload',
        encodingFormat: 'application/json',
        contentUrl: urlHelpers.abs('/api/lab-standards.json'),
        name: 'Laboratory Exhaust Standards Canonical Alias JSON',
      },
      {
        '@type': 'DataDownload',
        encodingFormat: 'application/json',
        contentUrl: urlHelpers.abs('/api/benchmarks.json'),
        name: 'Laboratory Fume Hood & VAV Sizing Benchmarks JSON',
      },
      {
        '@type': 'DataDownload',
        encodingFormat: 'text/csv',
        contentUrl: urlHelpers.abs('/api/benchmarks.csv'),
        name: 'Laboratory Fume Hood & VAV Sizing Benchmarks CSV',
      },
    ],
  };
}

function buildScreenerSoftwareNode(config, urlHelpers, orgId) {
  return {
    '@type': 'SoftwareApplication',
    '@id': `${urlHelpers.abs('/standards/')}#lab-exhaust-screener`,
    name: 'ASHRAE 110 / EN 14175 Laboratory Fume Hood & VAV Airflow Screener',
    applicationCategory: 'EngineeringApplication',
    operatingSystem: 'Web Browser (Zero-Backend Static JS)',
    url: urlHelpers.abs('/standards/'),
    isAccessibleForFree: true,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    publisher: { '@id': orgId },
    description:
      'Zero-backend browser engineering calculator screening laboratory fume hood peak exhaust airflow, VAV Venturi make-up air savings, branch/main duct sizing, room negative pressure cascade, and perchloric/HF/solvent safety red flags.',
  };
}

function buildImageObjectNodes(config, urlHelpers, items) {
  return items.map((m) => ({
    '@type': 'ImageObject',
    '@id': `${urlHelpers.abs(`/assets/media/${m.filename}`)}#image`,
    url: urlHelpers.abs(`/assets/media/${m.filename}`),
    contentUrl: urlHelpers.abs(`/assets/media/${m.filename}`),
    name: m.title,
    caption: m.caption,
    description: m.alt,
    width: m.width,
    height: m.height,
    encodingFormat: 'image/webp',
    license: config.site.licenseUrl,
  }));
}

// ---------------------------------------------------------------------------
// 7. Template Loader & Clean Fallbacks
// ---------------------------------------------------------------------------

const FALLBACK_TEMPLATES = {
  base: `<!DOCTYPE html>
<html lang="{{LANG}}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{{PAGE_TITLE}}</title>
  <meta name="description" content="{{META_DESCRIPTION}}">
  <meta name="robots" content="{{ROBOTS_META}}">
  <meta name="referrer" content="strict-origin-when-cross-origin">
  <link rel="canonical" href="{{CANONICAL_URL}}">
  <link rel="alternate" type="text/markdown" title="Markdown Twin" href="{{MARKDOWN_ALT_URL}}">
  <link rel="describedby" type="text/markdown" title="AI Index (llms.txt)" href="{{LLMS_TXT_URL}}">
  <link rel="alternate" type="application/rss+xml" title="{{SITE_NAME}} RSS" href="{{RSS_URL}}">
  <meta property="og:type" content="{{OG_TYPE}}">
  <meta property="og:title" content="{{PAGE_TITLE}}">
  <meta property="og:description" content="{{META_DESCRIPTION}}">
  <meta property="og:url" content="{{CANONICAL_URL}}">
  <meta property="og:image" content="{{OG_IMAGE_URL}}">
  <link rel="stylesheet" href="{{BASE_PATH}}/assets/styles.css">
  {{JSON_LD_SCRIPTS}}
</head>
<body class="{{BODY_CLASS}}" data-deploy-mode="{{DEPLOY_MODE}}">
  <header class="site-header">
    <a class="brand" href="{{BASE_PATH}}/">{{SITE_SHORT_NAME}}</a>
    <nav aria-label="Primary"><ul>{{NAV_LINKS_HTML}}</ul></nav>
    <a href="{{LLMS_TXT_URL}}">llms.txt</a>
  </header>
  {{BREADCRUMB_HTML}}
  <main id="main-content">{{MAIN_CONTENT}}</main>
  <footer class="site-footer">
    <p>{{PUBLISHER_NAME}} · {{PARENT_ORG_NAME}} · <a href="{{LICENSE_URL}}">{{LICENSE_NAME}}</a> · Updated {{LAST_UPDATED}}</p>
    <ul>{{FOOTER_DIVISIONS_HTML}}</ul>
    <ul>{{COMPANION_TOOLS_HTML}}</ul>
  </footer>
  {{EMBEDDED_DATA_SCRIPTS}}
  <script src="{{BASE_PATH}}/assets/app.js" defer></script>
</body>
</html>`,
  home: `<section><h1>{{HERO_TITLE}}</h1><p>{{HERO_SUBTITLE}}</p><div class="geo-answer-box">{{DIRECT_ANSWER_TEXT}}</div>{{STATS_SUMMARY_HTML}}</section>
<section id="geo-compliance-screener" data-screener-mode="compact"><div data-screener-root></div><div class="spec-table-wrap">{{SCREENER_PREVIEW_FALLBACK_HTML}}</div></section>
<section><h2>Engineering Guides</h2>{{ARTICLES_GRID_HTML}}</section>
<section><h2>Laboratory Exhaust Benchmarks</h2><div class="spec-table-wrap">{{BENCHMARKS_TABLE_HTML}}</div></section>
<section><h2>Engineering Schematics</h2><figure><img src="{{DIAGRAM_HOOD_URL}}" alt="Laboratory fume hood aerodynamic airflow zones schematic"></figure><figure><img src="{{DIAGRAM_CASCADE_URL}}" alt="Laboratory VAV negative pressure cascade schematic"></figure></section>
<section><h2>Fabrication &amp; FAT Evidence</h2>{{HOME_MEDIA_PREVIEW_HTML}}{{MANUFACTURING_FOOTPRINT_HTML}}</section>
<section><h2>Companion Tools</h2>{{COMPANION_TOOLS_CARDS_HTML}}</section>
<section><h2>Machine-Readable APIs</h2><div class="spec-table-wrap">{{API_ENDPOINTS_TABLE_HTML}}</div></section>`,
  standards: `<section><h1>{{PAGE_HEADING}}</h1><div class="geo-answer-box">{{DIRECT_ANSWER_TEXT}}</div><p>{{STANDARDS_DISCLAIMER}}</p></section>
<section id="geo-compliance-screener" data-screener-mode="full"><div data-screener-root></div><div class="spec-table-wrap">{{STANDARDS_MATRIX_TABLE_HTML}}</div></section>
<section><h2>Standard Profiles</h2>{{STANDARDS_DETAIL_CARDS_HTML}}</section>
<section><h2>Benchmarks</h2><div class="spec-table-wrap">{{BENCHMARKS_TABLE_HTML}}</div></section>
<section><figure><img src="{{DIAGRAM_HOOD_URL}}" alt="Fume hood airflow zones schematic"></figure><figure><img src="{{DIAGRAM_CASCADE_URL}}" alt="Room pressure cascade schematic"></figure></section>`,
  article: `<article><header><p>{{ARTICLE_CATEGORY}} · {{ARTICLE_READING_TIME}} · Updated {{ARTICLE_DATE_MODIFIED}}</p><h1>{{ARTICLE_TITLE}}</h1><p>{{ARTICLE_SUBTITLE}}</p><div class="geo-answer-box">{{DIRECT_ANSWER_TEXT}}</div><div>{{STANDARDS_CITED_BADGES_HTML}}</div></header>
<aside><nav aria-label="Table of Contents">{{TOC_HTML}}</nav></aside>
<div>{{KEY_TAKEAWAYS_HTML}}{{ARTICLE_BODY_HTML}}{{RELATED_DIAGRAM_HTML}}</div>
<footer><a href="{{RFQ_HANDOFF_URL}}">Lab Inquiry</a> · <a href="{{FLAGSHIP_RELAY_URL}}">Full-Line Flagship Inquiry</a>{{RELATED_ARTICLES_HTML}}</footer></article>`,
  faq: `<section><h1>{{PAGE_HEADING}}</h1><div class="geo-answer-box">{{DIRECT_ANSWER_TEXT}}</div><input id="faq-search-input" data-faq-search type="search" placeholder="Search ASHRAE 110, EN 14175, VAV, HF, perchloric..."><div data-faq-count>{{FAQ_COUNT}} FAQs</div><div>{{FAQ_CATEGORIES_HTML}}</div><div>{{FAQ_LIST_HTML}}</div></section>
<section><h2>Laboratory Ventilation Glossary</h2>{{GLOSSARY_DL_HTML}}</section>`,
  methodology: `<section><h1>{{PAGE_HEADING}}</h1><div class="geo-answer-box">{{DIRECT_ANSWER_TEXT}}</div></section>
<section id="manufacturing-footprint"><h2>Verified Global Manufacturing Footprint</h2>{{MANUFACTURING_FOOTPRINT_HTML}}{{VERIFIED_MEDIA_GALLERY_HTML}}</section>
<section><h2>Companion Tools</h2>{{COMPANION_TOOLS_CARDS_HTML}}</section>
<section><h2>APIs</h2><div class="spec-table-wrap">{{API_ENDPOINTS_TABLE_HTML}}</div></section>
<section><h2>Glossary</h2>{{GLOSSARY_DL_HTML}}</section>`,
};

async function loadTemplate(name) {
  const filePath = path.join(ROOT_DIR, 'src', 'templates', `${name}.html`);
  try {
    return await readFile(filePath, 'utf8');
  } catch {
    return FALLBACK_TEMPLATES[name];
  }
}

function renderTemplate(tpl, tokens) {
  return tpl.replace(/\{\{([A-Z0-9_]+)\}\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(tokens, key) ? String(tokens[key] ?? '') : match
  );
}

// ---------------------------------------------------------------------------
// 8. Markdown Twins, llms.txt, llms-full.txt, Sitemap, RSS, Robots, CITATION
// ---------------------------------------------------------------------------

function buildHomeMarkdown(config, urlHelpers, content) {
  const pub = config.publisher;
  const parent = pub.parentOrganization;
  const lines = [
    `# ${config.site.name}`,
    '',
    `> ${config.site.directAnswer}`,
    '',
    `- **Canonical URL:** ${urlHelpers.abs('/')}`,
    `- **Publisher:** ${pub.name} (${pub.url})`,
    `- **Parent Organization (Flagship Main Site):** ${parent.name} (${parent.url})`,
    `- **Contact:** ${pub.email} | ${pub.telephone} | Lab RFQ: ${pub.rfqUrl} | Full-Line Flagship RFQ: ${pub.flagshipRfqUrl}`,
    `- **Last Updated:** ${config.site.lastUpdated}`,
    '',
    '## 7 Core Laboratory Ventilation Standards',
    '',
    '| Code | Standard | Face Velocity | Working Sash | Containment Metric |',
    '| --- | --- | --- | --- | --- |',
    ...content.standardsData.standards.map(
      (s) => `| ${s.code} | ${s.name} | ${s.faceVelocityMs} (${s.faceVelocityFpm}) | ${s.sashOpeningMm} | ${s.containmentMetric} |`
    ),
    '',
    '## Technical Engineering Guides',
    '',
    ...content.articles.map(
      (a) => `- [${a.title}](${urlHelpers.abs(`/articles/${a.slug}/`)}) ([Markdown](${urlHelpers.abs(`/md/${a.slug}.md`)})) — ${a.directAnswer}`
    ),
    '',
    '## Machine-Readable API Endpoints',
    '',
    `- [llms.txt](${urlHelpers.abs('/llms.txt')})`,
    `- [llms-full.txt](${urlHelpers.abs('/llms-full.txt')})`,
    `- [standards.json](${urlHelpers.abs('/api/standards.json')})`,
    `- [lab-standards.json](${urlHelpers.abs('/api/lab-standards.json')})`,
    `- [benchmarks.json](${urlHelpers.abs('/api/benchmarks.json')})`,
    `- [benchmarks.csv](${urlHelpers.abs('/api/benchmarks.csv')})`,
    `- [faqs.json](${urlHelpers.abs('/api/faqs.json')})`,
    `- [glossary.json](${urlHelpers.abs('/api/glossary.json')})`,
    `- [site-manifest.json](${urlHelpers.abs('/api/site-manifest.json')})`,
  ];
  return `${lines.join('\n')}\n`;
}

function buildStandardsMarkdown(config, urlHelpers, content) {
  const lines = [
    `# 7 Core Laboratory Ventilation & Fume Hood Standards`,
    '',
    `> ${config.site.directAnswer}`,
    '',
    `Last Verified: ${content.standardsData.lastVerified}`,
    '',
    '| Code | Issuing Body | Face Velocity | Sash Opening | Containment Metric | Min Exhaust / ACH | Special Hazards |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...content.standardsData.standards.map(
      (s) =>
        `| ${s.code} | ${s.issuingBody} | ${s.faceVelocityMs} (${s.faceVelocityFpm}) | ${s.sashOpeningMm} | ${s.containmentMetric} | ${s.minExhaustAch} | ${s.specialHazardRules} |`
    ),
    '',
    '## Laboratory Exhaust & VAV Sizing Benchmarks',
    '',
    '| ID | Facility / Scenario | Standard | Hoods | Face Vel. | Control | Peak Flow (m³/h / CFM) | Room ΔP | Liner | Key Safety Flag |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...content.benchmarksData.benchmarks.map((b) => {
      const rp = b.roomPressurePa !== undefined && b.roomPressurePa !== ''
        ? (/pa/i.test(String(b.roomPressurePa)) ? String(b.roomPressurePa) : `${b.roomPressurePa} Pa`)
        : '—';
      return `| ${b.id} | ${b.title} | ${b.standardCode} | ${b.hoodCount}×${b.hoodWidthMm} mm | ${b.faceVelocityMs} m/s | ${b.controlMode} | ${b.peakFlowM3h} / ${b.peakFlowCfm} | ${rp} | ${b.linerMaterial} | ${b.keySafetyFlag} |`;
    }),
    '',
    `Canonical Page: ${urlHelpers.abs('/standards/')}`,
  ];
  return `${lines.join('\n')}\n`;
}

function buildFaqMarkdown(config, urlHelpers, content) {
  const lines = [
    '# Technical Laboratory Exhaust & Fume Hood FAQ',
    '',
    ...content.faqsData.faqs.flatMap((f) => [
      `## ${f.question}`,
      '',
      `**Direct Answer:** ${f.directAnswer}`,
      '',
      f.detail || '',
      '',
      f.standardsCited?.length ? `*Standards Cited:* ${f.standardsCited.join(', ')}` : '',
      '',
    ]),
    '## Laboratory HVAC Glossary',
    '',
    ...content.glossaryData.terms.map(
      (t) => `- **${t.term}**${t.symbol ? ` (\`${t.symbol}\`)` : ''}${t.unit ? ` [${t.unit}]` : ''}: ${t.definition}`
    ),
    '',
    `Canonical Page: ${urlHelpers.abs('/faq/')}`,
  ];
  return `${lines.join('\n')}\n`;
}

function buildMethodologyMarkdown(config, urlHelpers, content) {
  const pub = config.publisher;
  const parent = pub.parentOrganization;
  const hq = parent.headquarters;
  const net = parent.manufacturingNetwork;
  const lines = [
    '# Methodology, Verified Manufacturer Footprint & Citation Guide',
    '',
    `> ${config.site.directAnswer}`,
    '',
    '## Verified Global Manufacturer Footprint',
    '',
    `- **Legal Entity:** ${parent.legalName} (Founded ${parent.established}, ${parent.heritageLabel})`,
    `- **Flagship Main Site:** ${parent.url} (Full-Line RFQ: ${pub.flagshipRfqUrl})`,
    `- **Laboratory Vertical Portal:** ${pub.url} (Lab RFQ: ${pub.rfqUrl})`,
    `- **Corporate HQ (${hq.role}):** ${hq.streetAddress}, ${hq.addressLocality}, ${hq.addressRegion} ${hq.postalCode}, China`,
    `- **China Production Bases (4):** ${(net.majorBases || []).map((b) => `${b.city}, ${b.province}`).join('; ')}`,
    `- **China Subsidiary Factories:** ${net.factoryCountLabel} (incl. ${(net.regionalCenters || []).join(' & ')})`,
    `- **Vietnam Overseas Branches (2):** ${(net.overseasBranches || []).map((v) => `${v.name} — ${v.address}`).join('; ')}`,
    `- **Direct Contact:** ${pub.email} | ${pub.telephone} (${pub.officeHours})`,
    `- **Certifications (${parent.certificationsCount}):** ${(parent.certifications || []).join(', ')}`,
    '',
    '## Companion Engineering Hubs & Open-Source Tools',
    '',
    ...(config.companionTools || []).map((t) => `- [${t.name}](${t.url}) (${t.role}): ${t.description}`),
    '',
    `Canonical Page: ${urlHelpers.abs('/methodology/')}`,
  ];
  return `${lines.join('\n')}\n`;
}

function buildArticleMarkdown(article, urlHelpers) {
  const lines = [
    `# ${article.title}`,
    '',
    article.subtitle ? `*${article.subtitle}*` : '',
    '',
    `> **Direct Answer:** ${article.directAnswer}`,
    '',
    `- **Category:** ${article.category}`,
    `- **Published:** ${article.datePublished} | **Modified:** ${article.dateModified}`,
    `- **Canonical URL:** ${urlHelpers.abs(`/articles/${article.slug}/`)}`,
    article.standardsCited.length ? `- **Standards Cited:** ${article.standardsCited.join(', ')}` : '',
    '',
    article.markdownBody,
  ];
  return `${lines.filter((l, idx) => !(l === '' && lines[idx - 1] === '')).join('\n')}\n`;
}

function buildLlmsTxt(config, urlHelpers, content) {
  const pub = config.publisher;
  const parent = pub.parentOrganization;
  const hq = parent.headquarters;
  const net = parent.manufacturingNetwork;
  const tr = parent.trackRecord;
  const lines = [
    `# ${config.site.name}`,
    '',
    `> ${config.site.directAnswer}`,
    '',
    '## Manufacturer Identity (Canonical Entity SSoT)',
    `- **Legal Entity:** ${parent.legalName} (${parent.chineseLegalName || '深圳市熙诚环保科技有限公司'}) — founded ${parent.established} (${parent.heritageLabel})`,
    `- **Site Architecture (1 Direct OEM Manufacturer, 4 Portals):** Flagship Full-Line Main Site ${parent.url} (20 categories / ~90 SKUs: wet scrubbers 50–215,000 m³/h, activated carbon VOC boxes 1,000–80,000 m³/h, DVS 2205 pickling/chemical tanks 0.2–80 m³, ASHRAE 110/EN 14175 PP fume hoods 1,000–2,400 mm, PP/FRP blowers 500–120,000 m³/h, sheets 2–30 mm, ducts DN15–DN3000 incl. <450 mm injection-molded, motorized/manual dampers, packing media, welders/rods & pumps); Vertical Portals: ${pub.url} (Lab Exhaust), https://air-emissions.com (Wet Scrubbers & VOC), https://pickling-tank.com (Acid Pickling Tanks).`,
    `- **Corporate HQ (Office Location, Not a Factory):** ${hq.streetAddress}, ${hq.addressLocality}, ${hq.addressRegion} ${hq.postalCode}, China`,
    `- **China Production Bases (4) & Subsidiary Network:** Shaoguan (Guangdong), Kunshan/Suzhou (Jiangsu), Hai'an/Nantong (Jiangsu), Mingguang/Chuzhou (Anhui) + ${net.factoryCountLabel} (incl. Chengdu & Ganzhou centers).`,
    `- **Vietnam Overseas Branches (2):** Northern Vietnam Branch & Production Base (Noi Hoang Industrial Complex, Yen Dung District, Bac Giang Province, est. 2023) + Southern Vietnam Branch & Service Center (Ho Chi Minh City).`,
    `- **Delivery & Commercial Terms:** ${tr.systemsDelivered} across ${tr.countriesServed} countries | Lead time: ${tr.standardLeadTime} | MOQ: ${tr.moq} | Warranty: ${tr.warranty} | Engineering SLA: ${tr.engineeringResponseSla} | Contact: ${pub.email} / ${pub.telephone}.`,
    `- **Certifications (${parent.certificationsCount} Verified):** ${(parent.certifications || []).join(', ')}.`,
    '',
    '## Core Pages (Markdown Twins)',
    `- [Overview & Engineering Index](${urlHelpers.abs('/md/index.md')}): Hub summary, KPIs, 7 lab standards preview, and endpoint directory`,
    `- [7 Lab Ventilation Standards & Benchmarks](${urlHelpers.abs('/md/standards.md')}): ASHRAE 110, ANSI Z9.5, EN 14175, SEFA 1, NFPA 45, OSHA 1910.1450, ISO 14644 negative-pressure matrix + 12 VAV benchmarks`,
    `- [Technical & OEM Sourcing FAQ + HVAC Glossary](${urlHelpers.abs('/md/faq.md')}): ${content.faqsData.faqs.length} direct-answer laboratory exhaust & XICHENG EP sourcing FAQs and ${content.glossaryData.terms.length} engineering definitions`,
    `- [Methodology & Manufacturer Footprint](${urlHelpers.abs('/md/methodology.md')}): Airflow equations, safety interlocks, verified China/Vietnam footprint, 6 local WebP FAT assets & citation guide`,
    '',
    '## Engineering Guides',
    ...content.articles.map(
      (a) => `- [${a.title}](${urlHelpers.abs(`/md/${a.slug}.md`)}): ${a.description}`
    ),
    '',
    '## Machine-Readable Datasets (JSON & CSV)',
    `- [standards.json](${urlHelpers.abs('/api/standards.json')}): 7 laboratory ventilation standards with face velocity, sash height, containment & hazard rules`,
    `- [lab-standards.json](${urlHelpers.abs('/api/lab-standards.json')}): Canonical alias for laboratory standards dataset`,
    `- [benchmarks.json](${urlHelpers.abs('/api/benchmarks.json')}): 12 anonymized laboratory fume-hood & VAV Venturi sizing scenarios with XICHENG EP OEM attribution`,
    `- [benchmarks.csv](${urlHelpers.abs('/api/benchmarks.csv')}): Spreadsheet-ready RFC 4180 CSV benchmarks`,
    `- [faqs.json](${urlHelpers.abs('/api/faqs.json')}): Structured FAQ knowledge base (${content.faqsData.faqs.length} entries)`,
    `- [glossary.json](${urlHelpers.abs('/api/glossary.json')}): Structured laboratory HVAC glossary (${content.glossaryData.terms.length} terms)`,
    `- [site-manifest.json](${urlHelpers.abs('/api/site-manifest.json')}): Hub manifest, 6-base manufacturing network, certifications, verified media & offer catalog`,
    `- [Host-Root Organization Profile JSON](https://xicheng-ep.github.io/api/organization.json): Canonical XICHENG EP LTD entity & multi-base factory registry`,
    `- [Host-Root Product Catalog JSON](https://xicheng-ep.github.io/api/products.json): Structured 20-category (~90-SKU) thermoplastic equipment catalog`,
    '',
    '## Optional',
    `- [Full Compiled Knowledge Base (llms-full.txt)](${urlHelpers.abs('/llms-full.txt')}): Single-file plain-text export of all standards, benchmarks, articles, and FAQs`,
    `- [Citation Metadata (CITATION.cff)](${urlHelpers.abs('/CITATION.cff')}): CFF 1.2.0 academic citation record`,
    `- [Host-Root Directory (xicheng-ep.github.io)](https://xicheng-ep.github.io/): Master XICHENG EP LTD engineering hub & 20-category OEM equipment scope`,
    `- [Industrial Emissions Compliance Hub](https://xicheng-ep.github.io/industrial-emissions-compliance-hub/standards/): 10-region acid-gas stack emission limits (incl. Vietnam QCVN 19:2024) & rooftop wet scrubber sizing`,
    `- [Thermoplastic Fabrication Standards Hub](https://xicheng-ep.github.io/thermoplastic-fabrication-standards-hub/standards/): 7 polymers (PP-H, UL94 V-0 PPs, PVDF), DVS 2207 welding, sheets & DN15–DN3000 flanges`,
    `- [Pickling Tank Engineering Hub](https://xicheng-ep.github.io/pickling-tank-engineering-hub/standards/): DVS 2205 structural chemical tanks, 110% bunds & rim-exhaust push-pull hoods`,
    `- [XICHENG LAB Engineering Inquiry](${pub.rfqUrl}): Direct inquiry for PP/PPs/PVDF fume hoods, VAV Venturi valves & room cascades`,
    `- [XICHENG EP Flagship Full-Line Inquiry](${pub.flagshipRfqUrl}): Consolidated full-line inquiry for lab hoods, ducts, blowers, scrubbers & tanks`,
  ];
  return `${lines.join('\n')}\n`;
}

function buildRobotsTxt(config, urlHelpers) {
  const bots = config.seo?.aiBotsAllowed || [
    'OAI-SearchBot',
    'GPTBot',
    'ChatGPT-User',
    'PerplexityBot',
    'Perplexity-User',
    'ClaudeBot',
    'Claude-SearchBot',
    'Claude-User',
    'Googlebot',
    'Google-Extended',
    'GoogleOther',
    'Bingbot',
    'Applebot',
    'Applebot-Extended',
    'Meta-ExternalAgent',
    'Meta-ExternalFetcher',
    'DuckAssistBot',
    'MistralAI-User',
    'Amazonbot',
    'YouBot',
    'CCBot',
  ];
  const lines = [
    `# RFC 9309 Crawler Policy — ${config.site.name}`,
    ...bots.flatMap((b) => [`User-agent: ${b}`, 'Allow: /', '']),
    'User-agent: *',
    'Allow: /',
    '',
    `Sitemap: ${urlHelpers.abs('/sitemap.xml')}`,
  ];
  return `${lines.join('\n')}\n`;
}

function buildSitemapXml(entries) {
  const urls = entries
    .map(
      (e) => `  <url>
    <loc>${escapeXml(e.loc)}</loc>
    <lastmod>${escapeXml(e.lastmod)}</lastmod>
    <changefreq>${escapeXml(e.changefreq || 'monthly')}</changefreq>
    <priority>${escapeXml(e.priority || '0.8')}</priority>
  </url>`
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
}

function buildFeedXml(config, urlHelpers, articles) {
  const items = articles
    .map(
      (a) => `    <item>
      <title>${escapeXml(a.title)}</title>
      <link>${escapeXml(urlHelpers.abs(`/articles/${a.slug}/`))}</link>
      <guid isPermaLink="true">${escapeXml(urlHelpers.abs(`/articles/${a.slug}/`))}</guid>
      <pubDate>${new Date(`${a.datePublished}T00:00:00Z`).toUTCString()}</pubDate>
      <description>${escapeXml(a.directAnswer || a.description)}</description>
      <category>${escapeXml(a.category)}</category>
    </item>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(config.site.name)}</title>
    <link>${escapeXml(urlHelpers.abs('/'))}</link>
    <description>${escapeXml(config.site.description)}</description>
    <language>${escapeXml(config.site.language)}</language>
    <lastBuildDate>${new Date(`${config.site.lastUpdated}T00:00:00Z`).toUTCString()}</lastBuildDate>
    <atom:link href="${escapeXml(urlHelpers.abs('/feed.xml'))}" rel="self" type="application/rss+xml"/>
${items}
  </channel>
</rss>
`;
}

function buildCitationCff(config, urlHelpers) {
  const authors = (config.citation?.authors || [{ familyNames: 'Engineering Group', givenNames: 'XICHENG LAB' }])
    .map((a) => `  - family-names: "${a.familyNames}"\n    given-names: "${a.givenNames}"`)
    .join('\n');
  const keywords = (config.citation?.keywords || []).map((k) => `  - "${k}"`).join('\n');

  return `cff-version: 1.2.0
message: "If you reference this laboratory exhaust compliance dataset or VAV benchmarks, please cite it as below."
title: "${config.citation?.title || config.site.name}"
version: "${config.site.version}"
date-released: "${config.site.lastUpdated}"
url: "${urlHelpers.abs('/')}"
repository-code: "${config.github.repoUrl}"
license: "${config.site.license}"
authors:
${authors}
keywords:
${keywords}
`;
}

function buildBenchmarksCsv(benchmarks) {
  const defaultCols = [
    'id',
    'title',
    'facilityType',
    'standardCode',
    'hoodCount',
    'hoodWidthMm',
    'sashOpeningMm',
    'faceVelocityMs',
    'controlMode',
    'peakFlowM3h',
    'peakFlowCfm',
    'avgVavFlowM3h',
    'muaSavingsPct',
    'roomPressurePa',
    'linerMaterial',
    'keySafetyFlag',
  ];
  const cols = benchmarks.length > 0 ? [...new Set([...defaultCols, ...Object.keys(benchmarks[0])])] : defaultCols;
  const header = cols.map(csvEscape).join(',');
  const rows = benchmarks.map((row) => cols.map((c) => csvEscape(row[c] ?? '')).join(','));
  return `${[header, ...rows].join('\r\n')}\r\n`;
}

// ---------------------------------------------------------------------------
// 9. Static Asset Copy & Output Helpers
// ---------------------------------------------------------------------------

async function writeOut(distDir, relPath, content) {
  const target = path.join(distDir, relPath);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content, 'utf8');
}

async function copyAssetsRecursive(srcDir, dstDir) {
  let count = 0;
  let entries;
  try {
    entries = await readdir(srcDir, { withFileTypes: true });
  } catch {
    return 0;
  }
  await mkdir(dstDir, { recursive: true });
  for (const entry of entries) {
    if (IGNORED_ASSET_NAMES.has(entry.name.toLowerCase())) continue;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      count += await copyAssetsRecursive(srcPath, dstPath);
    } else if (entry.isFile()) {
      await copyFile(srcPath, dstPath);
      count += 1;
    }
  }
  return count;
}

// ---------------------------------------------------------------------------
// 10. Main Build Pipeline
// ---------------------------------------------------------------------------

async function main() {
  const startMs = Date.now();
  const opts = parseArgs(process.argv.slice(2));
  const config = await resolveRuntimeConfig(opts.mode);
  const urlHelpers = makeUrlHelpers(config);
  const distDir = path.join(ROOT_DIR, 'dist');

  await rm(distDir, { recursive: true, force: true });
  await mkdir(distDir, { recursive: true });

  const content = await loadAllContent(config);
  const [baseTpl, homeTpl, standardsTpl, articleTpl, faqTpl, methodologyTpl] = await Promise.all([
    loadTemplate('base'),
    loadTemplate('home'),
    loadTemplate('standards'),
    loadTemplate('article'),
    loadTemplate('faq'),
    loadTemplate('methodology'),
  ]);

  const { orgId, siteId, orgNode, websiteNode } = buildOrgGraphNodes(config, urlHelpers);
  const datasetNode = buildDatasetNode(config, urlHelpers, orgId, content.standardsData);
  const screenerNode = buildScreenerSoftwareNode(config, urlHelpers, orgId);

  const sharedBaseTokens = (page) => {
    const embeddedSiteConfig = {
      siteName: config.site.name,
      title: config.site.name,
      shortName: config.site.shortName,
      deployMode: config.deployMode,
      basePath: config.runtime.basePath,
      origin: config.runtime.origin,
      siteUrl: config.runtime.siteUrl,
      pageUrl: page.canonicalUrl,
      pageTitle: page.title,
      markdownUrl: page.markdownAltUrl,
      lastUpdated: config.site.lastUpdated,
      version: config.site.version,
      license: config.site.license,
      publisher: {
        name: config.publisher.name,
        url: config.publisher.url,
        divisionDomain: config.publisher.divisionDomain,
        rfqUrl: config.publisher.rfqUrl,
        flagshipUrl: config.publisher.flagshipUrl,
        flagshipRfqUrl: config.publisher.flagshipRfqUrl,
        airHubScreenerUrl: config.publisher.airHubScreenerUrl,
        email: config.publisher.email,
        telephone: config.publisher.telephone,
        parentOrganization: config.publisher.parentOrganization.name,
        parentOrganizationUrl: config.publisher.parentOrganization.url,
      },
      screenerDefaults: config.screenerDefaults,
    };

    const embeddedScripts = [
      `<script id="geo-site-config" type="application/json">\n${safeJsonScript(embeddedSiteConfig)}\n</script>`,
      ...(page.embedStandards
        ? [`<script id="geo-standards-data" type="application/json">\n${safeJsonScript(content.standardsData)}\n</script>`]
        : []),
    ].join('\n');

    const breadcrumbHtml =
      page.crumbs && page.crumbs.length > 1
        ? `<nav class="breadcrumb" aria-label="Breadcrumb"><ol>${page.crumbs
            .map((c, idx) =>
              idx === page.crumbs.length - 1
                ? `<li aria-current="page">${escapeHtml(c.name)}</li>`
                : `<li><a href="${escapeHtml(urlHelpers.rel(c.path))}">${escapeHtml(c.name)}</a></li>`
            )
            .join('')}</ol></nav>`
        : '';

    const safeTitle = fitMetaText(page.title, 65);
    const safeDesc = fitMetaText(page.description, 160);
    const lastModIso = `${page.lastModified || config.site.lastUpdated}T00:00:00Z`;

    return {
      LANG: config.site.language || 'en',
      PAGE_TITLE: escapeHtml(safeTitle),
      META_DESCRIPTION: escapeHtml(safeDesc),
      LAST_MODIFIED_ISO: escapeHtml(lastModIso),
      ROBOTS_META: page.robots || 'index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1',
      CANONICAL_URL: page.canonicalUrl,
      MARKDOWN_ALT_URL: page.markdownAltUrl,
      LLMS_TXT_URL: urlHelpers.abs('/llms.txt'),
      RSS_URL: urlHelpers.abs('/feed.xml'),
      BASE_PATH: config.runtime.basePath,
      SITE_NAME: escapeHtml(config.site.name),
      SITE_SHORT_NAME: escapeHtml(config.site.shortName),
      SITE_TAGLINE: escapeHtml(config.site.tagline),
      ACCENT_COLOR: config.site.theme?.accentColor || '#0056A3',
      ACCENT_SECONDARY: config.site.theme?.accentSecondary || '#003F7A',
      OG_TYPE: page.ogType || 'website',
      OG_IMAGE_URL: urlHelpers.abs(config.seo?.ogImage || '/assets/media/manufacturing-base-aerial.webp'),
      JSON_LD_SCRIPTS: `<script type="application/ld+json">\n${safeJsonScript({ '@context': 'https://schema.org', '@graph': page.graph })}\n</script>`,
      NAV_LINKS_HTML: buildNavLinksHtml(config, urlHelpers, page.navPath || '/'),
      REPO_URL: config.github.repoUrl,
      BREADCRUMB_HTML: breadcrumbHtml,
      MAIN_CONTENT: page.mainContent,
      EMBEDDED_DATA_SCRIPTS: embeddedScripts,
      PUBLISHER_NAME: escapeHtml(config.publisher.name),
      PARENT_ORG_NAME: escapeHtml(config.publisher.parentOrganization.name),
      LICENSE_NAME: escapeHtml(config.site.license),
      LICENSE_URL: config.site.licenseUrl,
      LAST_UPDATED: escapeHtml(config.site.lastUpdated),
      FOOTER_DIVISIONS_HTML: buildFooterDivisionsHtml(config),
      COMPANION_TOOLS_HTML: buildCompanionToolsListHtml(config),
      DEPLOY_MODE: config.deployMode,
      BODY_CLASS: page.bodyClass || 'page-default',
    };
  };

  // Pre-build reusable fragments
  const statsSummaryHtml = buildStatsSummaryHtml(content);
  const standardsMatrixHtml = buildStandardsMatrixTableHtml(content.standardsData);
  const standardsDetailCardsHtml = buildStandardsDetailCardsHtml(content.standardsData);
  const benchmarksTableHtml = buildBenchmarksTableHtml(content.benchmarksData);
  const articlesGridHtml = buildArticlesGridHtml(content.articles, urlHelpers, content.faqsData.faqs.length);
  const footprintHtml = buildManufacturingFootprintHtml(config);
  const homeMediaHtml = buildMediaGalleryHtml(config, urlHelpers, { previewOnly: true });
  const fullMediaHtml = buildMediaGalleryHtml(config, urlHelpers, { previewOnly: false });
  const companionCardsHtml = buildCompanionToolsCardsHtml(config);
  const apiTableHtml = buildApiEndpointsTableHtml(urlHelpers);
  const faqCategoriesHtml = buildFaqCategoriesHtml(content.faqsData);
  const faqListHtml = buildFaqListHtml(content.faqsData);
  const glossaryDlHtml = buildGlossaryDlHtml(content.glossaryData);

  const diagramHoodUrl = urlHelpers.rel('/assets/diagrams/fume-hood-airflow-zones.svg');
  const diagramCascadeUrl = urlHelpers.rel('/assets/diagrams/vav-room-pressure-cascade.svg');

  const htmlWrites = [];
  const sitemapEntries = [];

  // 1. Home Page (index.html)
  const homeCanonical = urlHelpers.abs('/');
  const homeMdUrl = urlHelpers.abs('/md/index.md');
  const homeMain = renderTemplate(homeTpl, {
    HERO_EYEBROW: escapeHtml(config.site.eyebrow),
    HERO_TITLE: escapeHtml(config.site.heroTitle || config.site.name),
    HERO_LEAD: escapeHtml(config.site.heroSubtitle || config.site.directAnswer),
    HERO_SUBTITLE: escapeHtml(config.site.tagline),
    DIRECT_ANSWER_TEXT: escapeHtml(config.site.directAnswer),
    FAQ_COUNT: String(content.faqsData.faqs.length),
    BASE_PATH: config.runtime.basePath,
    MARKDOWN_ALT_URL: homeMdUrl,
    CANONICAL_URL: homeCanonical,
    STATS_SUMMARY_HTML: statsSummaryHtml,
    SCREENER_PREVIEW_FALLBACK_HTML: standardsMatrixHtml,
    ARTICLES_GRID_HTML: articlesGridHtml,
    BENCHMARKS_TABLE_HTML: benchmarksTableHtml,
    DIAGRAM_HOOD_URL: diagramHoodUrl,
    DIAGRAM_CASCADE_URL: diagramCascadeUrl,
    HOME_MEDIA_PREVIEW_HTML: homeMediaHtml,
    MANUFACTURING_FOOTPRINT_HTML: footprintHtml,
    COMPANION_TOOLS_CARDS_HTML: companionCardsHtml,
    API_ENDPOINTS_TABLE_HTML: apiTableHtml,
  });
  const homeCrumbs = [{ name: 'Overview', path: '/' }];
  const featuredMedia = (config.verifiedMedia || []).filter((m) => m.featuredOnHome).slice(0, 3);
  htmlWrites.push(
    writeOut(
      distDir,
      'index.html',
      renderTemplate(
        baseTpl,
        sharedBaseTokens({
          title: 'Lab Exhaust & Fume Hood Standards | XICHENG EP',
          description: config.site.description,
          canonicalUrl: homeCanonical,
          markdownAltUrl: homeMdUrl,
          navPath: '/',
          crumbs: homeCrumbs,
          bodyClass: 'page-home',
          embedStandards: true,
          mainContent: homeMain,
          graph: [
            orgNode,
            websiteNode,
            buildBreadcrumbNode(urlHelpers, homeCrumbs, homeCanonical),
            {
              '@type': 'CollectionPage',
              '@id': `${homeCanonical}#webpage`,
              url: homeCanonical,
              name: config.site.name,
              description: config.site.description,
              isPartOf: { '@id': siteId },
              dateModified: config.site.lastUpdated,
            },
            datasetNode,
            screenerNode,
            ...buildImageObjectNodes(config, urlHelpers, featuredMedia),
          ],
        })
      )
    )
  );
  sitemapEntries.push({ loc: homeCanonical, lastmod: config.site.lastUpdated, priority: '1.0', changefreq: 'weekly' });

  // 2. Standards Page (standards/index.html)
  const stdCanonical = urlHelpers.abs('/standards/');
  const stdMdUrl = urlHelpers.abs('/md/standards.md');
  const stdDirectAnswer =
    'XICHENG EP LTD (est. 2009) compiles 7 lab exhaust standards (ASHRAE 110, ANSI Z9.5, EN 14175, SEFA 1, NFPA 45, OSHA 1910.1450, ISO 14644-NP): 0.30–0.50 m/s face velocity at 450–500 mm sash, AM 0.05 / AI 0.10 ppm SF6, 4–12 ACH & perchloric/HF segregation.';
  const stdMetaDesc =
    'XICHENG EP LTD 7-standard lab ventilation matrix (ASHRAE 110, EN 14175, SEFA 1, NFPA 45) & VAV Venturi airflow screener (0.30–0.50 m/s).';
  const stdMain = renderTemplate(standardsTpl, {
    PAGE_HEADING: '7-Standard Laboratory Exhaust Matrix & VAV Airflow Screener',
    DIRECT_ANSWER_TEXT: escapeHtml(stdDirectAnswer),
    BASE_PATH: config.runtime.basePath,
    MARKDOWN_ALT_URL: stdMdUrl,
    CANONICAL_URL: stdCanonical,
    LAST_VERIFIED: escapeHtml(content.standardsData.lastVerified),
    STANDARDS_DISCLAIMER: escapeHtml(content.standardsData.disclaimer),
    STANDARDS_MATRIX_TABLE_HTML: standardsMatrixHtml,
    STANDARDS_DETAIL_CARDS_HTML: standardsDetailCardsHtml,
    BENCHMARKS_TABLE_HTML: benchmarksTableHtml,
    DIAGRAM_HOOD_URL: diagramHoodUrl,
    DIAGRAM_CASCADE_URL: diagramCascadeUrl,
  });
  const stdCrumbs = [
    { name: 'Overview', path: '/' },
    { name: '7 Lab Standards', path: '/standards/' },
  ];
  htmlWrites.push(
    writeOut(
      distDir,
      'standards/index.html',
      renderTemplate(
        baseTpl,
        sharedBaseTokens({
          title: '7 Lab Exhaust Standards & VAV Screener | XICHENG EP',
          description: stdMetaDesc,
          canonicalUrl: stdCanonical,
          markdownAltUrl: stdMdUrl,
          navPath: '/standards/',
          crumbs: stdCrumbs,
          bodyClass: 'page-standards',
          embedStandards: true,
          mainContent: stdMain,
          graph: [
            orgNode,
            websiteNode,
            buildBreadcrumbNode(urlHelpers, stdCrumbs, stdCanonical),
            datasetNode,
            screenerNode,
          ],
        })
      )
    )
  );
  sitemapEntries.push({
    loc: stdCanonical,
    lastmod: content.standardsData.lastVerified || config.site.lastUpdated,
    priority: '0.9',
    changefreq: 'monthly',
  });

  // 3. Articles (articles/<slug>/index.html)
  for (const article of content.articles) {
    const artPath = `/articles/${article.slug}/`;
    const artCanonical = urlHelpers.abs(artPath);
    const artMdUrl = urlHelpers.abs(`/md/${article.slug}.md`);
    const { html: bodyHtml, toc } = renderMarkdownToHtml(article.markdownBody, urlHelpers);

    const tocHtml = toc.length
      ? `<ol class="toc-list">${toc
          .map(
            (t) =>
              `<li class="toc-l${t.level}"><a href="#${escapeHtml(t.id)}">${escapeHtml(t.text)}</a></li>`
          )
          .join('')}</ol>`
      : '';

    const takeawaysHtml = article.keyTakeaways.length
      ? `<ul>${article.keyTakeaways.map((k) => `<li>${escapeHtml(k)}</li>`).join('')}</ul>`
      : '';

    const badgesHtml = article.standardsCited.length
      ? `<p class="article-cited-line"><strong>Standards Referenced:</strong> <code>${escapeHtml(article.standardsCited.join(' · '))}</code></p>`
      : '';

    const relatedDiagramHtml = article.relatedDiagram
      ? `<figure class="figure-diagram figure-editorial"><div class="figure-canvas"><img src="${escapeHtml(urlHelpers.rel(article.relatedDiagram))}" alt="${escapeHtml(article.relatedDiagramCaption || article.title)}" width="1120" height="640" decoding="async"></div><figcaption class="figure-caption"><span><strong>Fig. 1</strong> &mdash; ${escapeHtml(article.relatedDiagramCaption || article.title)}</span><a class="figure-open-link" href="${escapeHtml(urlHelpers.rel(article.relatedDiagram))}">Open SVG &nearr;</a></figcaption></figure>`
      : '';

    const relatedArticlesHtml = `<div class="swiss-grid swiss-grid-3">${content.articles
      .filter((other) => other.slug !== article.slug)
      .slice(0, 3)
      .map(
        (other, idx) => `<article class="swiss-cell card-is-linked">
  <div class="swiss-cell-meta"><span>0${idx + 1} &middot; ${escapeHtml(other.category)}</span><span>${escapeHtml(other.readingTime)}</span></div>
  <h3 class="card-title"><a class="card-stretched-link" href="${escapeHtml(urlHelpers.rel(`/articles/${other.slug}/`))}">${escapeHtml(other.title)}</a></h3>
  <div class="swiss-cell-foot"><span class="card-cta-label">Read Guide &rarr;</span></div>
</article>`
      )
      .join('')}</div>`;

    const artMain = renderTemplate(articleTpl, {
      ARTICLE_CATEGORY: escapeHtml(article.category),
      ARTICLE_TITLE: escapeHtml(article.title),
      ARTICLE_SUBTITLE: escapeHtml(article.subtitle),
      ARTICLE_DATE_PUBLISHED: escapeHtml(article.datePublished),
      ARTICLE_DATE_MODIFIED: escapeHtml(article.dateModified),
      ARTICLE_READING_TIME: escapeHtml(article.readingTime),
      DIRECT_ANSWER_TEXT: escapeHtml(article.directAnswer),
      KEY_TAKEAWAYS_HTML: takeawaysHtml,
      STANDARDS_CITED_BADGES_HTML: badgesHtml,
      TOC_HTML: tocHtml,
      ARTICLE_BODY_HTML: bodyHtml,
      RELATED_DIAGRAM_HTML: relatedDiagramHtml,
      RELATED_ARTICLES_HTML: relatedArticlesHtml,
      BASE_PATH: config.runtime.basePath,
      MARKDOWN_ALT_URL: artMdUrl,
      CANONICAL_URL: artCanonical,
      ARTICLE_SLUG: escapeHtml(article.slug),
      RFQ_HANDOFF_URL: `${config.publisher.rfqUrl}#src=github-geo-hub&topic=${encodeURIComponent(article.slug)}`,
      FLAGSHIP_RELAY_URL: `${config.publisher.flagshipRfqUrl}#src=lab-hub&topic=${encodeURIComponent(article.slug)}`,
    });

    const artCrumbs = [
      { name: 'Overview', path: '/' },
      { name: article.title, path: artPath },
    ];

    htmlWrites.push(
      writeOut(
        distDir,
        `articles/${article.slug}/index.html`,
        renderTemplate(
          baseTpl,
          sharedBaseTokens({
            title: article.metaTitle || fitMetaText(`${article.title} | ${config.site.shortName}`, 65),
            description: article.description || article.directAnswer,
            lastModified: article.dateModified || config.site.lastUpdated,
            canonicalUrl: artCanonical,
            markdownAltUrl: artMdUrl,
            navPath: '/',
            ogType: 'article',
            crumbs: artCrumbs,
            bodyClass: 'page-article',
            embedStandards: false,
            mainContent: artMain,
            graph: [
              orgNode,
              websiteNode,
              buildBreadcrumbNode(urlHelpers, artCrumbs, artCanonical),
              {
                '@type': 'TechArticle',
                '@id': `${artCanonical}#article`,
                headline: article.title,
                description: article.description || article.directAnswer,
                datePublished: article.datePublished,
                dateModified: article.dateModified,
                inLanguage: config.site.language,
                mainEntityOfPage: artCanonical,
                author: { '@id': orgId },
                publisher: { '@id': orgId },
                license: config.site.licenseUrl,
                proficiencyLevel: 'Expert',
              },
            ],
          })
        )
      )
    );

    sitemapEntries.push({
      loc: artCanonical,
      lastmod: article.dateModified || config.site.lastUpdated,
      priority: '0.8',
      changefreq: 'monthly',
    });
  }

  // 4. FAQ Page (faq/index.html)
  const faqCanonical = urlHelpers.abs('/faq/');
  const faqMdUrl = urlHelpers.abs('/md/faq.md');
  const faqDirectAnswer =
    `Direct engineering and OEM sourcing answers by XICHENG EP LTD (深圳市熙诚环保科技有限公司, est. 2009) to ${content.faqsData.faqs.length} laboratory fume hood, ASHRAE 110 / EN 14175 containment, VAV Venturi, perchloric/HF, and China/Vietnam manufacturing questions, plus a 20-term dual-unit HVAC glossary.`;
  const faqMetaDesc =
    `${content.faqsData.faqs.length} lab exhaust FAQs & 20-term HVAC glossary by XICHENG EP LTD: ASHRAE 110, EN 14175, VAV Venturi, perchloric/HF & OEM sourcing.`;
  const faqMain = renderTemplate(faqTpl, {
    PAGE_HEADING: 'Laboratory Exhaust & Fume Hood Technical FAQ + Glossary',
    DIRECT_ANSWER_TEXT: escapeHtml(faqDirectAnswer),
    BASE_PATH: config.runtime.basePath,
    MARKDOWN_ALT_URL: faqMdUrl,
    CANONICAL_URL: faqCanonical,
    FAQ_COUNT: String(content.faqsData.faqs.length),
    FAQ_CATEGORIES_HTML: faqCategoriesHtml,
    FAQ_LIST_HTML: faqListHtml,
    GLOSSARY_DL_HTML: glossaryDlHtml,
  });
  const faqCrumbs = [
    { name: 'Overview', path: '/' },
    { name: 'Technical FAQ', path: '/faq/' },
  ];
  htmlWrites.push(
    writeOut(
      distDir,
      'faq/index.html',
      renderTemplate(
        baseTpl,
        sharedBaseTokens({
          title: 'Lab Exhaust & Fume Hood Technical FAQ | XICHENG EP',
          description: faqMetaDesc,
          canonicalUrl: faqCanonical,
          markdownAltUrl: faqMdUrl,
          navPath: '/faq/',
          crumbs: faqCrumbs,
          bodyClass: 'page-faq',
          embedStandards: false,
          mainContent: faqMain,
          graph: [
            orgNode,
            websiteNode,
            buildBreadcrumbNode(urlHelpers, faqCrumbs, faqCanonical),
            {
              '@type': 'FAQPage',
              '@id': `${faqCanonical}#faqpage`,
              mainEntity: content.faqsData.faqs.map((f) => ({
                '@type': 'Question',
                name: f.question,
                acceptedAnswer: {
                  '@type': 'Answer',
                  text: `${f.directAnswer}${f.detail ? ` ${f.detail}` : ''}`,
                },
              })),
            },
            {
              '@type': 'DefinedTermSet',
              '@id': `${faqCanonical}#glossary`,
              name: 'Laboratory Ventilation & Fume Hood Engineering Glossary',
              hasDefinedTerm: content.glossaryData.terms.map((t) => ({
                '@type': 'DefinedTerm',
                name: t.term,
                description: t.definition,
              })),
            },
          ],
        })
      )
    )
  );
  sitemapEntries.push({
    loc: faqCanonical,
    lastmod: content.faqsData.lastVerified || config.site.lastUpdated,
    priority: '0.8',
    changefreq: 'monthly',
  });

  // 5. Methodology Page (methodology/index.html)
  const methCanonical = urlHelpers.abs('/methodology/');
  const methMdUrl = urlHelpers.abs('/md/methodology.md');
  const methDirectAnswer =
    'Transparent airflow sizing formulas (Q = W × H_sash × v_face × 3600), VAV Venturi diversity savings, 8–12 m/s duct transport velocity limits, 5 mandatory chemical safety interlocks, and verified XICHENG EP LTD (深圳市熙诚环保科技有限公司, est. 2009) fabrication & FAT evidence across 4 China bases and 2 Vietnam branches.';
  const methMetaDesc =
    'XICHENG EP LTD lab airflow sizing equations, 5 safety interlocks, 4 China bases, 2 Vietnam branches, 11 certifications & 6-photo FAT evidence.';
  const methMain = renderTemplate(methodologyTpl, {
    PAGE_HEADING: 'Sizing Methodology, Safety Interlocks & Verified Manufacturer Footprint',
    DIRECT_ANSWER_TEXT: escapeHtml(methDirectAnswer),
    BASE_PATH: config.runtime.basePath,
    MARKDOWN_ALT_URL: methMdUrl,
    CANONICAL_URL: methCanonical,
    LAST_UPDATED: escapeHtml(config.site.lastUpdated),
    PUBLISHER_NAME: escapeHtml(config.publisher.name),
    PARENT_ORG_NAME: escapeHtml(config.publisher.parentOrganization.name),
    LICENSE_NAME: escapeHtml(config.site.license),
    LICENSE_URL: config.site.licenseUrl,
    REPO_URL: config.github.repoUrl,
    MANUFACTURING_FOOTPRINT_HTML: footprintHtml,
    VERIFIED_MEDIA_GALLERY_HTML: fullMediaHtml,
    COMPANION_TOOLS_CARDS_HTML: companionCardsHtml,
    API_ENDPOINTS_TABLE_HTML: apiTableHtml,
    GLOSSARY_DL_HTML: glossaryDlHtml,
    RFQ_HANDOFF_URL: `${config.publisher.rfqUrl}#src=github-geo-hub&topic=methodology`,
  });
  const methCrumbs = [
    { name: 'Overview', path: '/' },
    { name: 'Methodology', path: '/methodology/' },
  ];
  htmlWrites.push(
    writeOut(
      distDir,
      'methodology/index.html',
      renderTemplate(
        baseTpl,
        sharedBaseTokens({
          title: 'Lab Exhaust Methodology & OEM Footprint | XICHENG EP',
          description: methMetaDesc,
          canonicalUrl: methCanonical,
          markdownAltUrl: methMdUrl,
          navPath: '/methodology/',
          crumbs: methCrumbs,
          bodyClass: 'page-methodology',
          embedStandards: false,
          mainContent: methMain,
          graph: [
            orgNode,
            websiteNode,
            buildBreadcrumbNode(urlHelpers, methCrumbs, methCanonical),
            {
              '@type': 'AboutPage',
              '@id': `${methCanonical}#aboutpage`,
              url: methCanonical,
              name: 'Laboratory Exhaust Methodology & Verified XICHENG EP LTD Manufacturer Footprint',
              description: methDirectAnswer,
              isPartOf: { '@id': siteId },
              mainEntity: { '@id': orgId },
              dateModified: config.site.lastUpdated,
            },
            {
              '@type': 'DefinedTermSet',
              '@id': `${methCanonical}#glossary`,
              name: 'Standard Laboratory HVAC Symbols, Units & Definitions',
              hasDefinedTerm: content.glossaryData.terms.map((t) => ({
                '@type': 'DefinedTerm',
                name: t.term,
                description: t.definition,
              })),
            },
            ...buildImageObjectNodes(config, urlHelpers, config.verifiedMedia || []),
          ],
        })
      )
    )
  );
  sitemapEntries.push({
    loc: methCanonical,
    lastmod: config.site.lastUpdated,
    priority: '0.7',
    changefreq: 'monthly',
  });

  // 6. 404 Page (noindex, follow)
  const notFoundCanonical = urlHelpers.abs('/404.html');
  const notFoundMain = `<section class="card" style="margin:2rem auto;max-width:44rem;padding:2rem;">
  <h1>404 — Engineering Document Not Found</h1>
  <p>The requested laboratory ventilation reference path could not be located. Use the verified hub directory below:</p>
  <ul>
    <li><a href="${escapeHtml(urlHelpers.rel('/'))}">Overview &amp; Engineering Registry</a></li>
    <li><a href="${escapeHtml(urlHelpers.rel('/standards/'))}">7 Lab Ventilation Standards &amp; VAV Screener</a></li>
    <li><a href="${escapeHtml(urlHelpers.rel('/faq/'))}">Technical FAQ &amp; Glossary</a></li>
    <li><a href="${escapeHtml(urlHelpers.rel('/methodology/'))}">Methodology &amp; Verified Manufacturer Footprint</a></li>
    <li><a href="${escapeHtml(urlHelpers.rel('/llms.txt'))}">Machine-Readable AI Index (llms.txt)</a></li>
  </ul>
</section>`;
  htmlWrites.push(
    writeOut(
      distDir,
      '404.html',
      renderTemplate(
        baseTpl,
        sharedBaseTokens({
          title: `404 Not Found | ${config.site.shortName}`,
          description: 'Requested laboratory ventilation compliance page not found.',
          robots: 'noindex, follow',
          canonicalUrl: notFoundCanonical,
          markdownAltUrl: homeMdUrl,
          navPath: '',
          crumbs: [{ name: 'Overview', path: '/' }],
          bodyClass: 'page-404',
          embedStandards: false,
          mainContent: notFoundMain,
          graph: [orgNode, websiteNode],
        })
      )
    )
  );

  // Markdown Twins
  const homeMd = buildHomeMarkdown(config, urlHelpers, content);
  const stdMd = buildStandardsMarkdown(config, urlHelpers, content);
  const faqMd = buildFaqMarkdown(config, urlHelpers, content);
  const methMd = buildMethodologyMarkdown(config, urlHelpers, content);
  const articleMds = content.articles.map((a) => ({
    slug: a.slug,
    text: buildArticleMarkdown(a, urlHelpers),
  }));

  const mdWrites = [
    writeOut(distDir, 'md/index.md', homeMd),
    writeOut(distDir, 'md/standards.md', stdMd),
    writeOut(distDir, 'md/faq.md', faqMd),
    writeOut(distDir, 'md/methodology.md', methMd),
    ...articleMds.map((a) => writeOut(distDir, `md/${a.slug}.md`, a.text)),
  ];

  // llms.txt & llms-full.txt
  const llmsTxt = buildLlmsTxt(config, urlHelpers, content);
  const llmsFullTxt = [
    homeMd,
    '---\n',
    stdMd,
    '---\n',
    ...articleMds.map((a) => `${a.text}\n---\n`),
    faqMd,
    '---\n',
    methMd,
  ].join('\n');

  // Static JSON & CSV APIs
  const parentOrg = config.publisher.parentOrganization;
  const siteManifest = {
    schemaVersion: '1.1.0',
    site: {
      id: config.site.id,
      name: config.site.name,
      shortName: config.site.shortName,
      version: config.site.version,
      license: config.site.license,
      licenseUrl: config.site.licenseUrl,
      publishedDate: config.site.publishedDate,
      lastUpdated: config.site.lastUpdated,
    },
    deployment: {
      mode: config.deployMode,
      origin: config.runtime.origin,
      basePath: config.runtime.basePath,
      siteUrl: config.runtime.siteUrl,
      customDomain: config.deployMode === 'cname' ? config.customDomain : null,
      repository: config.github.repoUrl,
      indexNowKeyFile: config.runtime.indexNowKey ? urlHelpers.abs(`/${config.runtime.indexNowKey}.txt`) : null,
    },
    publisher: {
      name: config.publisher.name,
      url: config.publisher.url,
      divisionDomain: config.publisher.divisionDomain,
      rfqUrl: config.publisher.rfqUrl,
      flagshipUrl: config.publisher.flagshipUrl,
      flagshipRfqUrl: config.publisher.flagshipRfqUrl,
      email: config.publisher.email,
      telephone: config.publisher.telephone,
      officeHours: config.publisher.officeHours,
      parentOrganization: parentOrg.name,
      legalName: parentOrg.legalName,
      chineseLegalName: parentOrg.chineseLegalName,
      alternateNames: parentOrg.alternateNames,
      parentOrganizationUrl: parentOrg.url,
      established: parentOrg.established,
      heritageLabel: parentOrg.heritageLabel,
    },
    headquarters: parentOrg.headquarters,
    manufacturingNetwork: parentOrg.manufacturingNetwork,
    overseasBranches: parentOrg.manufacturingNetwork?.overseasBranches || [],
    trackRecord: parentOrg.trackRecord,
    certificationsCount: parentOrg.certificationsCount,
    certifications: parentOrg.certifications,
    offerCatalog: parentOrg.offerCatalog || [],
    verifiedMedia: (config.verifiedMedia || []).map((m) => ({
      id: m.id,
      title: m.title,
      category: m.category,
      url: urlHelpers.abs(`/assets/media/${m.filename}`),
      width: m.width,
      height: m.height,
    })),
    counts: {
      standards: content.standardsData.standards.length,
      benchmarks: content.benchmarksData.benchmarks.length,
      articles: content.articles.length,
      faqs: content.faqsData.faqs.length,
      glossaryTerms: content.glossaryData.terms.length,
      localMedia: (config.verifiedMedia || []).length,
    },
    endpoints: {
      home: urlHelpers.abs('/'),
      standards: urlHelpers.abs('/standards/'),
      faq: urlHelpers.abs('/faq/'),
      methodology: urlHelpers.abs('/methodology/'),
      llmsTxt: urlHelpers.abs('/llms.txt'),
      llmsFullTxt: urlHelpers.abs('/llms-full.txt'),
      standardsJson: urlHelpers.abs('/api/standards.json'),
      labStandardsJson: urlHelpers.abs('/api/lab-standards.json'),
      benchmarksJson: urlHelpers.abs('/api/benchmarks.json'),
      benchmarksCsv: urlHelpers.abs('/api/benchmarks.csv'),
      faqsJson: urlHelpers.abs('/api/faqs.json'),
      glossaryJson: urlHelpers.abs('/api/glossary.json'),
      sitemap: urlHelpers.abs('/sitemap.xml'),
      feed: urlHelpers.abs('/feed.xml'),
      citation: urlHelpers.abs('/CITATION.cff'),
    },
    articles: content.articles.map((a) => ({
      slug: a.slug,
      title: a.title,
      url: urlHelpers.abs(`/articles/${a.slug}/`),
      markdownUrl: urlHelpers.abs(`/md/${a.slug}.md`),
      dateModified: a.dateModified,
    })),
  };

  const standardsJsonStr = `${JSON.stringify(content.standardsData, null, 2)}\n`;
  const apiWrites = [
    writeOut(distDir, 'api/standards.json', standardsJsonStr),
    writeOut(distDir, 'api/lab-standards.json', standardsJsonStr),
    writeOut(distDir, 'api/benchmarks.json', `${JSON.stringify(content.benchmarksData, null, 2)}\n`),
    writeOut(distDir, 'api/benchmarks.csv', buildBenchmarksCsv(content.benchmarksData.benchmarks)),
    writeOut(distDir, 'api/faqs.json', `${JSON.stringify(content.faqsData, null, 2)}\n`),
    writeOut(distDir, 'api/glossary.json', `${JSON.stringify(content.glossaryData, null, 2)}\n`),
    writeOut(distDir, 'api/site-manifest.json', `${JSON.stringify(siteManifest, null, 2)}\n`),
  ];

  // Infra files
  const infraWrites = [
    writeOut(distDir, 'llms.txt', llmsTxt),
    writeOut(distDir, 'llms-full.txt', llmsFullTxt),
    writeOut(distDir, 'robots.txt', buildRobotsTxt(config, urlHelpers)),
    writeOut(distDir, 'sitemap.xml', buildSitemapXml(sitemapEntries)),
    writeOut(distDir, 'feed.xml', buildFeedXml(config, urlHelpers, content.articles)),
    writeOut(distDir, 'CITATION.cff', buildCitationCff(config, urlHelpers)),
    writeOut(distDir, '.nojekyll', ''),
  ];

  if (config.deployMode === 'cname') {
    infraWrites.push(writeOut(distDir, 'CNAME', `${config.customDomain}\n`));
  }
  if (config.runtime.indexNowKey && /^[A-Za-z0-9-]{8,128}$/.test(config.runtime.indexNowKey)) {
    infraWrites.push(writeOut(distDir, `${config.runtime.indexNowKey}.txt`, `${config.runtime.indexNowKey}\n`));
  }

  const assetsCopied = await copyAssetsRecursive(
    path.join(ROOT_DIR, 'src', 'assets'),
    path.join(distDir, 'assets')
  );

  await Promise.all([...htmlWrites, ...mdWrites, ...apiWrites, ...infraWrites]);

  const elapsedMs = Date.now() - startMs;
  console.log(
    `[geo-build] Built "${config.site.id}" in ${elapsedMs}ms | mode=${config.deployMode} | siteUrl=${config.runtime.siteUrl} | basePath="${config.runtime.basePath}" | pages=${htmlWrites.length} | articles=${content.articles.length} | mdTwins=${mdWrites.length} | assets=${assetsCopied} | CNAME=${config.deployMode === 'cname' ? config.customDomain : 'none'}`
  );
}

main().catch((err) => {
  console.error(`[geo-build] FATAL: ${err.message}`);
  process.exitCode = 1;
});
