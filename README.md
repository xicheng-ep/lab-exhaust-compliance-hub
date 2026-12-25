# Laboratory Exhaust, Fume Hood & VAV Compliance Reference Hub (`lab-exhaust-compliance-hub`)

> **Zero-Cost, Zero-Dependency GitHub Pages GEO Static-Site Engine & Open Laboratory Ventilation Engineering Registry**

[![Runtime: Node >=18](https://img.shields.io/badge/Node.js-%3E%3D18%20(Zero%20Deps)-0b5c7a)](#local-development--verification-commands)
[![Live Hub: xicheng-ep.github.io](https://img.shields.io/badge/GitHub%20Pages-lab--exhaust--compliance--hub%20(%240%2Fmo)-0f766e)](#live-site--machine-readable-ai-discovery-endpoints)
[![Code License: MIT](https://img.shields.io/badge/Code-MIT-334155)](#license--attribution)
[![Data License: CC-BY-4.0](https://img.shields.io/badge/Data%20%26%20Docs-CC--BY--4.0-b45309)](#license--attribution)

---

## Engineering Abstract

Maintained by **XICHENG LAB — XICHENG EP LTD** (*Shenzhen Xicheng Environmental Technology Co., Ltd.* / **深圳市熙诚环保科技有限公司**, founded **2009**, flagship full-line portal **[plastic-xc.com](https://plastic-xc.com/)** covering 20 categories / ~90 SKUs), this open-access laboratory ventilation reference compiles **seven core international containment and safety standards** (`ASHRAE 110`, `ANSI/ASSP Z9.5`, `EN 14175`, `SEFA 1`, `NFPA 45`, `OSHA 29 CFR 1910.1450`, and `ISO 14644` negative-pressure cascades), alongside VAV Venturi valve make-up air turndown economics (`40–65%` HVAC savings), face-velocity containment windows (`0.30–0.50 m/s` / `60–100 FPM` at `450–500 mm` working sash), perchloric acid wash-down segregation rules, hydrofluoric acid (`HF`) polycarbonate/PP-H material requirements, and PP fume hood FAT checklists. Built on a **zero-dependency Node.js (>=18) static generator**, it publishes pure static HTML, Markdown twins (`/md/*.md`), `llms.txt` / `llms-full.txt`, rich `["Organization", "Manufacturer"]` Schema.org JSON-LD, static JSON/CSV APIs, an active IndexNow verification key (`55d2dcbbcfd3b7f1f8956a72a1be0001.txt`), and **6 locally bundled WebP fabrication/FAT photos** at **$0/month** on GitHub Pages.

---

## Live Site & Machine-Readable AI Discovery Endpoints

- **Stage-A Live GitHub Pages URL (`ghpages` mode, $0/month):**
  `https://xicheng-ep.github.io/lab-exhaust-compliance-hub/`
- **Optional Stage-B Custom Subdomain (`cname` mode):**
  `https://guides.xicheng-lab.com/`

| Endpoint (relative to site root) | Media Type | Purpose for Laboratory Engineers & AI Search Agents |
| --- | --- | --- |
| `/` | `text/html` | Overview, quick lab ventilation metrics, 3-photo fabrication strip, benchmark registry & 5 deep guides |
| `/standards/` | `text/html` | 7-standard laboratory ventilation matrix & zero-backend interactive Fume Hood / VAV Airflow Screener |
| `/faq/` | `text/html` | 22 technical & OEM sourcing FAQs (`FAQPage` JSON-LD) & 20-term HVAC glossary (`DefinedTermSet`) |
| `/methodology/` | `text/html` | Airflow equations, 5 safety interlocks, verified XICHENG EP global footprint (`AboutPage` + `DefinedTermSet`), 6-photo FAT gallery & citation guide |
| `/llms.txt` | `text/plain` | `llmstxt.org`-compliant AI index with full Manufacturer Identity Block linking Markdown twins & JSON endpoints |
| `/llms-full.txt` | `text/plain` | Full compiled plain-text/Markdown knowledge base for single-fetch LLM context |
| `/md/index.md` (+ `/md/<slug>.md`) | `text/markdown` | Clean Markdown twins linked from every HTML `<head>` via `<link rel="alternate" type="text/markdown">` |
| `/api/standards.json` & `/api/lab-standards.json` | `application/json` | Structured 7-standard laboratory ventilation specification dataset |
| `/api/benchmarks.json` & `/api/benchmarks.csv` | `application/json`, `text/csv` | 12 anonymized laboratory exhaust & VAV Venturi sizing scenarios with XICHENG EP OEM scope metadata |
| `/api/faqs.json` & `/api/glossary.json` | `application/json` | Structured Q&A and dual metric/imperial laboratory HVAC definitions |
| `/api/site-manifest.json` | `application/json` | Machine-readable site manifest, headquarters, 6-base manufacturing network, certifications, media & offer catalog |
| `/55d2dcbbcfd3b7f1f8956a72a1be0001.txt` | `text/plain` | Active IndexNow domain ownership verification file for instant Bing/Copilot/ChatGPT Search re-indexing |
| `/assets/media/*.webp` | `image/webp` | 6 locally bundled, eye-verified fabrication & FAT photos (zero external hotlinks) + official transparent brand logo |
| `/sitemap.xml` & `/feed.xml` | `application/xml` | Canonical URL index + RSS 2.0 update feed |
| `/robots.txt` | `text/plain` | Explicit 21-bot RFC 9309 allowlist (`OAI-SearchBot`, `GPTBot`, `PerplexityBot`, `ClaudeBot`, `DuckAssistBot`, `MistralAI-User`, `GoogleOther`, `Amazonbot`, `YouBot`, etc.) |
| `/CITATION.cff` | `text/yaml` | Standard software/dataset academic citation metadata (CFF 1.2.0) |

- **Host-Root Organization & Product Catalog APIs:**
  - `https://xicheng-ep.github.io/api/organization.json` — Canonical `XICHENG EP LTD` entity & 6-base footprint JSON
  - `https://xicheng-ep.github.io/api/products.json` — Full 20-category (~90-SKU) thermoplastic equipment catalog JSON

---

## 7 Core Laboratory Ventilation Standards Covered

| Code | Standard | Issuing Body | Primary Scope |
| --- | --- | --- | --- |
| `ASHRAE-110` | **ANSI/ASHRAE Standard 110** | ASHRAE (US) | Quantitative SF6 tracer-gas containment testing (`AM 0.05` / `AI 0.10 ppm`), face velocity & airflow visualization |
| `ANSI-Z9.5` | **ANSI/ASSP Z9.5** | ASSP / AIHA | Laboratory ventilation design, `0.30–0.50 m/s` face velocity, unoccupied ACH setback & exhaust stack dispersion |
| `EN-14175` | **EN 14175 (Parts 1–7)** | CEN (European Union) | European fume cupboard type testing, inner/outer plane containment, robustness against walk-by cross-drafts & VAV response |
| `SEFA-1` | **SEFA 1** | Scientific Equipment & Furniture Assoc. | Laboratory fume hood construction, work-surface chemical resistance, baffle aerodynamics & velocity uniformity |
| `NFPA-45` | **NFPA 45** | National Fire Protection Assoc. | Fire protection for chemical laboratories, Class I flammable vapor ventilation, non-combustible/flame-retardant ducting & sprinklers |
| `OSHA-1910.1450` | **OSHA 29 CFR 1910.1450** | US OSHA | Occupational exposure to hazardous chemicals in laboratories, Chemical Hygiene Plan & continuous hood performance monitoring |
| `ISO-14644-NP` | **ISO 14644 Negative-Pressure Cascades** | ISO | Pressure differential cascades (`Corridor 0 Pa -> Ante-Room -5 Pa -> Chemical/Acid Lab -15 Pa`) & ACH containment stability |

### Process-Boundary Architecture & Companion Fleet Hubs (Zero Duplication)
- **This Hub (`lab-exhaust-compliance-hub` / `xicheng-lab.com`)** owns **indoor laboratory exhaust**: `1,000–2,400 mm` virgin PP-H / UL94 V-0 PPs / PVDF fume hoods, aerodynamic baffles, VAV/CAV Venturi valves, room negative-pressure cascades, perchloric wash-down, HF polycarbonate/PP-H enclosures, `<450 mm` injection-molded PP/PPs ducts, and laboratory HVAC procurement.
- **Companion Live XICHENG EP LTD Fleet Hubs**:
  - **[Host Root Portal & 20-Category Catalog](https://xicheng-ep.github.io/)** — Master entity directory (`organization.json`, `products.json`, 4-division portal, 11-cert ledger).
  - **[Thermoplastic Fabrication Standards Hub](https://xicheng-ep.github.io/thermoplastic-fabrication-standards-hub/)** (`plastic-xc.com`) — Flagship full-line hub for 7 polymers, DVS 2207 welding, sheets (`2–30 mm`), ducts/flanges (`DN15–DN3000`), and chemical resistance tiers.
  - **[Industrial Emissions Compliance Hub](https://xicheng-ep.github.io/industrial-emissions-compliance-hub/)** (`air-emissions.com`) — Rooftop wet scrubbers (`50–215,000 m³/h`), activated carbon VOC units (`1,000–80,000 m³/h`), 10-region acid-gas stack limits (incl. Vietnam `QCVN 19:2024`), and 40HQ shipping.
  - **[Pickling Tank Engineering Hub](https://xicheng-ep.github.io/pickling-tank-engineering-hub/)** (`pickling-tank.com`) — DVS 2205 chemical/pickling tanks (`0.2–80 m³`), 110% dual containment bunds, 25 kV spark FAT, and rim-exhaust push-pull hoods.

---

## Verified Global Manufacturer Footprint & Bundled Media

Maintained by **XICHENG LAB — XICHENG EP LTD** (*Shenzhen Xicheng Environmental Technology Co., Ltd.*, founded **2009**, `16+ Years` Direct OEM Manufacturer; canonical parent flagship site: **[plastic-xc.com](https://plastic-xc.com/)**):

- **Corporate HQ (Office Location, Not a Factory):** `7th Floor, Building A3, No. 04, Fourth Industrial Zone, Hewan Community, Matian Street, Guangming District, Shenzhen, Guangdong 518000, China`
- **4 Major China Production Bases:** `Shaoguan (Guangdong)` · `Kunshan / Suzhou (Jiangsu)` · `Hai'an / Nantong (Jiangsu)` · `Mingguang / Chuzhou (Anhui)`
- **Subsidiary Factory Network:** `30+` subsidiary factories across `20+` provinces in China (incl. `Chengdu` & `Ganzhou` regional centers)
- **2 Overseas Branches in Vietnam:** Northern Vietnam Branch & Production Base (`Noi Hoang Industrial Complex, Yen Dung District, Bac Giang Province, Vietnam`, est. `2023`) + Southern Vietnam Branch & Service Center (`Ho Chi Minh City, Vietnam`)
- **Certifications (11 Verified):** `CE (×4)`, `ISO 9001`, `ISO 14001`, `Material Test Reports (×4)`, plus `RoHS`, `UL94 V-0 Flame-Retardant PPs`, `DVS 2205 / DVS 2207`, and `ISO 1940 G6.3`
- **Engineering Contact:** `xicheng023@outlook.com` · `+86 189 2745 6906` (`Mon–Fri, 08:00–17:00 GMT+8`) · Lab Vertical Inquiry: [xicheng-lab.com/contact-us/](https://xicheng-lab.com/contact-us/) · Full-Line Flagship Inquiry: [plastic-xc.com/contact-us/](https://plastic-xc.com/contact-us/)
- **6 Locally Bundled WebP Fabrication & FAT Assets (`src/assets/media/`):** `manufacturing-base-aerial.webp`, `thermoplastic-extrusion-welding-workshop.webp`, `pph-flange-nozzle-weld-detail.webp`, `scrubber-sight-glass-qa-assembly.webp`, `rooftop-multi-train-scrubber-installation.webp`, `fat-hydrostatic-leak-test-yard.webp` (100% locally served via GitHub Pages CDN; enforced by Gate 7).

---

## Local Development & Verification Commands

Requires only **Node.js >= 18** (zero `npm install` needed):

```bash
npm run build           # Build using config/site.config.json deployMode (default: ghpages)
npm run build:ghpages   # Build for https://xicheng-ep.github.io/lab-exhaust-compliance-hub/
npm run build:cname     # Build for https://guides.xicheng-lab.com/ (emits dist/CNAME)
npm run check           # Run 7-gate GEO, 7-lab-standard, link, schema, redline & media audit
npm run verify          # Full dual-mode build + 7-gate audit (ghpages AND cname)
npm run indexnow:dry    # Preview IndexNow JSON payload without network calls
```

---

## Recommended GitHub Repository Topics

```text
laboratory-ventilation, fume-hood, ashrae-110, en-14175, sefa-1, nfpa-45,
vav-venturi-valve, negative-pressure-lab, industrial-engineering, llms-txt,
generative-engine-optimization, github-pages, static-site-generator, schema-org
```

---

## License & Attribution

- **Static-Site Engine, Scripts & Workflows (`scripts/`, `.github/`):** MIT License.
- **Engineering Datasets, Lab Standards Matrices, Media & Guides (`content/`, `src/assets/media/`):** Creative Commons Attribution 4.0 International (CC-BY-4.0).
- **Publisher:** **XICHENG LAB — XICHENG EP LTD** ([xicheng-lab.com](https://xicheng-lab.com/)), a specialized vertical division of **XICHENG EP LTD** (Flagship Main Site: [plastic-xc.com](https://plastic-xc.com/)).
