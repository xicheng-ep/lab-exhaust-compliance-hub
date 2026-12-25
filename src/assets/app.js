/**
 * hub-xicheng-lab — Zero-Backend Laboratory Exhaust & VAV Compliance Engine
 * Pure vanilla ES6+ (zero external dependencies, zero CDNs, zero backend calls).
 *
 * Modules:
 *  1. Interactive ASHRAE 110 / EN 14175 Laboratory Fume Hood & VAV Airflow Screener
 *     - Mounts into #geo-lab-screener or #geo-compliance-screener while preserving static fallback tables
 *     - Reads #geo-standards-data & #geo-site-config (fallback fetch: ${basePath}/api/standards.json)
 *     - Deterministic per-hood & total peak exhaust (m3/h & CFM), VAV diversity-adjusted average exhaust
 *       and conditioned make-up air (MUA) savings %, branch & main duct sizing at 8-12 m/s transport
 *       velocity, room negative-pressure offset (-5 to -15 Pa), and 5 lab safety/compliance red flags
 *     - Zero-login exports (Markdown copy, CSV download, JSON download, shareable #hash URL)
 *     - Clean #hash outbound handoff to xicheng-lab.com + rooftop scrubber relay to air-emissions & plastic-xc
 *  2. Instant table search/filter for [data-table-filter]
 *  3. One-click academic/engineering citation copy for [data-copy-citation]
 *  4. Accessible FAQ search & category filter on /faq/
 *  5. Print helper for [data-print-page]
 */
(() => {
  "use strict";

  const CFM_PER_M3H = 0.588577779; // (35.3146667 ft^3/m^3) / 60 min/h
  const FPM_PER_MS = 196.850394; // 1 m/s = 196.850394 ft/min
  const VAV_CLOSED_SASH_FLOOR = 0.3; // 30% minimum safe closed-sash box exhaust floor
  const DUCT_VEL_MIN_MS = 8.0;
  const DUCT_VEL_NOM_MS = 10.0;
  const DUCT_VEL_MAX_MS = 12.0;

  // Standard industrial circular thermoplastic (PP/PPs/PVDF) duct nominal diameters (mm)
  const STANDARD_DUCT_DN_MM = [
    160, 200, 250, 280, 315, 355, 400, 450, 500, 560, 630, 710, 800, 900, 1000, 1120, 1250, 1400,
    1600, 1800, 2000,
  ];

  const STANDARD_ORDER = [
    "ASHRAE-110",
    "ANSI-Z9.5",
    "EN-14175",
    "SEFA-1",
    "NFPA-45",
    "OSHA-1910.1450",
    "ISO-14644-NP",
  ];

  // Minimal verified fallback metadata used ONLY if a field is absent from #geo-standards-data
  const FALLBACK_STANDARDS = Object.freeze([
    {
      code: "ASHRAE-110",
      name: "ANSI/ASHRAE Standard 110 — Method of Testing Performance of Laboratory Fume Hoods",
      issuingBody: "ASHRAE (USA)",
      scope: "Tracer gas (SF6) containment testing (AM / AU / AI), face velocity uniformity & smoke visualization",
      faceVelocity: "0.30–0.50 m/s (60–100 FPM typical tested operating range)",
      sashOpening: "450–500 mm (18–20 in) working sash height",
      containmentMetric: "AM <= 0.05 ppm / AI <= 0.10 ppm SF6 (ANSI/AIHA Z9.5 acceptance benchmarks)",
      achRequirement: "Performance-based via tracer containment; coordinate room ACH with ANSI/ASSP Z9.5",
      noisePressureDrop: "Low-turbulence airfoil sill; typical hood collar static loss 40–100 Pa",
      specialHazards: "Requires As-Installed (AI) verification for cross-drafts (>0.15 m/s) and high-hazard hoods",
      sourceUrl: "https://www.ashrae.org/",
      permitCaveat: "ASHRAE 110 defines the test method; pass/fail limits are specified by ANSI/ASSP Z9.5 or project EHS specs.",
    },
    {
      code: "ANSI-Z9.5",
      name: "ANSI/ASSP Z9.5 — Laboratory Ventilation",
      issuingBody: "ASSP / AIHA (USA)",
      scope: "Comprehensive lab exhaust design, VAV Venturi turndown, room negative pressure & stack dispersion",
      faceVelocity: "0.40–0.50 m/s (80–100 FPM); 0.30–0.40 m/s (60–80 FPM) for certified high-performance hoods",
      sashOpening: "450 mm (18 in) design working height with mechanical sash stop",
      containmentMetric: "ASHRAE 110 AM <= 0.05 ppm; AU/AI <= 0.10 ppm SF6",
      achRequirement: "Risk-assessed occupied 4–8 ACH (up to 8–12 ACH high-hazard); unoccupied setback 2–4 ACH",
      noisePressureDrop: "Maintain duct transport velocity 8–12 m/s (1,600–2,400 FPM); VAV response < 1–3 s",
      specialHazards: "Dedicated non-manifolded wash-down exhaust for perchloric acid; separate incompatible reactive streams",
      sourceUrl: "https://www.assp.org/",
      permitCaveat: "Confirm local institutional EHS risk assessment before turning down occupied ACH below 6.",
    },
    {
      code: "EN-14175",
      name: "EN 14175 (Parts 1–7) — Fume Cupboards",
      issuingBody: "CEN (European Union)",
      scope: "European safety, containment, robustness (moving plate), airflow & VAV response standard for fume cupboards",
      faceVelocity: "0.30–0.50 m/s (60–100 FPM; no single hard velocity mandate — containment test governs)",
      sashOpening: "500 mm nominal test opening (EN 14175-3)",
      containmentMetric: "SF6 inner-plane <= 0.10 ppm, outer-plane <= 0.05 ppm, robustness <= 0.10 ppm (typical EHS spec)",
      achRequirement: "Room supply air velocity near hood face <= 0.20 m/s to prevent cross-draft disturbance",
      noisePressureDrop: "EN 14175-6 VAV valve response <= 3 s; acoustic level typically <= 55–65 dB(A)",
      specialHazards: "EN 14175-7 covers high heat/acid load fume cupboards (HF / perchloric dedicated corrosion construction)",
      sourceUrl: "https://standards.cencenelec.eu/",
      permitCaveat: "National guidance (e.g. DIN 1946-7, BG RCI) sets binding SF6 acceptance thresholds per country.",
    },
    {
      code: "SEFA-1",
      name: "SEFA 1 — Laboratory Fume Hoods Recommended Practices",
      issuingBody: "SEFA (Scientific Equipment & Furniture Association)",
      scope: "Design, construction, corrosion liner selection, sash stops, airflow monitors & performance classes",
      faceVelocity: "0.30–0.50 m/s (60–100 FPM); high-performance low-flow hoods 0.30–0.40 m/s (60–80 FPM)",
      sashOpening: "457 mm (18 in) working height with audible/visual sash alarm & mechanical stop",
      containmentMetric: "ASHRAE 110 AM 0.05 ppm (4.0 L/min SF6 release)",
      achRequirement: "Minimum closed-sash box exhaust >= 25 CFM/ft² (or >= 150–375 ACH inside hood enclosure)",
      noisePressureDrop: "Recommended hood pressure drop <= 100 Pa (0.4 in. WG) at design flow to control blower noise",
      specialHazards: "Specifies welded PP/PVDF liners for HF & dedicated stainless/PVC/PP wash-down for perchloric acid",
      sourceUrl: "https://www.sefalabs.com/",
      permitCaveat: "SEFA 1 is an industry recommended practice widely adopted in international EPC laboratory tender specs.",
    },
    {
      code: "NFPA-45",
      name: "NFPA 45 — Standard on Fire Protection for Laboratories Using Chemicals",
      issuingBody: "NFPA (USA / International)",
      scope: "Fire-rated lab enclosures, flammable solvent hood construction, duct fire resistance & electrical classification",
      faceVelocity: "0.40–0.50 m/s (80–100 FPM typical); continuous airflow monitoring required",
      sashOpening: "450–500 mm (18–20 in) working opening; self-closing/laminated safety sash where applicable",
      containmentMetric: "Prevent flammable vapor concentration from reaching 25% of LEL inside hood & ductwork",
      achRequirement: "Continuous negative-pressure exhaust; zero recirculation of chemical fume hood exhaust",
      noisePressureDrop: "Keep exhaust fans outside fire-rated lab boundary (rooftop/penthouse) so interior ducts stay negative",
      specialHazards: "Class I Div 1/2 electrical, AMCA Type B/C spark-resistant fans, grounded conductive ducts, dedicated perchloric wash-down",
      sourceUrl: "https://www.nfpa.org/",
      permitCaveat: "Verify local fire marshal Class I/ATEX hazardous-area zoning and flame-spread rating (FM 4910 / UL 94 V-0 / ASTM E84).",
    },
    {
      code: "OSHA-1910.1450",
      name: "OSHA 29 CFR 1910.1450 — Occupational Exposure to Hazardous Chemicals in Laboratories",
      issuingBody: "US OSHA",
      scope: "Chemical Hygiene Plan (CHP), PEL compliance, periodic fume hood verification & employee exposure protection",
      faceVelocity: "0.30–0.50 m/s (60–100 FPM Appendix A guidance; avoid > 0.60 m/s eddy rollback)",
      sashOpening: "450 mm (18 in) clearly marked working sash position",
      containmentMetric: "Maintain airborne exposures below OSHA PELs / ACGIH TLVs; continuous airflow indicator required",
      achRequirement: "4–12 room ACH typical (Appendix A); continuous negative pressure relative to corridors",
      noisePressureDrop: "Documented quarterly/annual face velocity & quantitative containment verification records",
      specialHazards: "Requires dedicated safety SOPs & engineered controls for HF, perchloric acid, carcinogens & acutely toxic gases",
      sourceUrl: "https://www.osha.gov/",
      permitCaveat: "Appendix A provides non-mandatory engineering benchmarks enforced alongside the facility Chemical Hygiene Plan.",
    },
    {
      code: "ISO-14644-NP",
      name: "ISO 14644-4 / Negative-Pressure Laboratory Containment Cascade",
      issuingBody: "ISO (International Organization for Standardization)",
      scope: "Controlled cleanroom & hazardous wet-bench negative-pressure cascade, airlock differentials & exhaust balance",
      faceVelocity: "0.30–0.50 m/s (60–100 FPM) coordinated with laminar cleanroom airflow to prevent cross-draft disruption",
      sashOpening: "450–500 mm (18–20 in) low-turbulence sash stop",
      containmentMetric: "Minimum >= 5 Pa step differential per zone (Corridor 0 Pa -> Ante-Room -5 Pa -> Process Lab -15 Pa)",
      achRequirement: "High-stability VAV supply/exhaust tracking offset (typically 10–15% exhaust excess or >= 250 m³/h)",
      noisePressureDrop: "Fast-response Venturi VAV valves (< 1 s) prevent pressure reversals during rapid sash opening",
      specialHazards: "Semiconductor HF/acid wet benches require virgin PP-H/PVDF (FM 4910) + dedicated rooftop acid scrubber",
      sourceUrl: "https://www.iso.org/",
      permitCaveat: "Confirm ISO cleanliness class (ISO 5–8) vs containment differential priority with facility cleanroom designer.",
    },
  ]);

  const WIDTH_OPTIONS = Object.freeze([
    { mm: 1200, ft: 4, label: "1,200 mm (4 ft)" },
    { mm: 1500, ft: 5, label: "1,500 mm (5 ft)" },
    { mm: 1800, ft: 6, label: "1,800 mm (6 ft)" },
    { mm: 2400, ft: 8, label: "2,400 mm (8 ft)" },
  ]);

  const SASH_OPTIONS = Object.freeze([
    { mm: 450, inches: "17.7 in", label: "450 mm (18 in — ANSI/SEFA working stop)" },
    { mm: 500, inches: "19.7 in", label: "500 mm (20 in — EN 14175 nominal stop)" },
    { mm: 600, inches: "23.6 in", label: "600 mm (24 in — high opening / extra flow)" },
  ]);

  const DUTY_META = Object.freeze({
    general: {
      code: "general",
      label: "General Chemical (Standard Lab Reagents)",
      shortLabel: "General Chemical",
      scrubberGas: "HCl",
      pressureOffsetPa: "-5 to -10 Pa",
      pressureCascade: "Corridor 0 Pa → Chemical Lab -5 to -10 Pa (min. 10–15% exhaust tracking offset)",
      linerGuidance: "Virgin PP-H (homopolymer polypropylene) or chemical-grade phenolic/epoxy liner; PP round duct",
      sashGuidance: "Laminated safety tempered glass sash with 450–500 mm mechanical working stop",
    },
    acid_hf: {
      code: "acid_hf",
      label: "Strong Acid / HF Digestion (Hydrofluoric / Aqua Regia)",
      shortLabel: "Strong Acid / HF Digestion",
      scrubberGas: "HF",
      pressureOffsetPa: "-10 to -15 Pa",
      pressureCascade: "Corridor 0 Pa → Ante-Room -5 Pa → Acid/HF Digestion Lab -10 to -15 Pa",
      linerGuidance: "Seamless extrusion-welded Virgin PP-H or PVDF interior liner & PP/PVDF duct (ZERO glass-fiber FRP)",
      sashGuidance: "Clear polycarbonate or cast acrylic sash (NO tempered glass — HF etches silica immediately)",
    },
    perchloric: {
      code: "perchloric",
      label: "Perchloric Acid Wash-Down (HClO4 Heated Digestion)",
      shortLabel: "Perchloric Acid Wash-Down",
      scrubberGas: "HCl",
      pressureOffsetPa: "-15 Pa",
      pressureCascade: "Corridor 0 Pa → Ante-Room -5 Pa → Dedicated Perchloric Room -15 Pa (strict isolation)",
      linerGuidance: "Dedicated integral wash-down hood (316L SS / welded PVC-U / PP-H per temp), sloped seamless drain duct, ZERO organic sealants",
      sashGuidance: "Wash-down compatible safety sash with integral rear-baffle & duct spray-ring manifold",
    },
    flammable: {
      code: "flammable",
      label: "Flammable Solvents (NFPA 45 / ATEX / LEL Vapor)",
      shortLabel: "Flammable Solvents",
      scrubberGas: "VOC",
      pressureOffsetPa: "-10 to -15 Pa",
      pressureCascade: "Corridor 0 Pa → Ante-Room -5 Pa → Solvent R&D Lab -10 to -15 Pa (zero recirculation)",
      linerGuidance: "Flame-retardant PPs / electrically conductive grounded PPs-el or coated metal duct (avoid ungrounded static buildup)",
      sashGuidance: "Laminated safety sash + NFPA 45 Class I Div 1/2 (or ATEX) electricals & AMCA Type B/C spark-resistant fan",
    },
  });

  const CONTROL_META = Object.freeze({
    vav: {
      code: "vav",
      label: "VAV Venturi Valve (Fast-Response Variable Air Volume)",
      shortLabel: "VAV Venturi Valve",
    },
    cav: {
      code: "cav",
      label: "CAV Constant Volume (Fixed Exhaust Airflow)",
      shortLabel: "CAV Constant Volume",
    },
  });

  const MONTH_NAMES = [
    "Jan.",
    "Feb.",
    "Mar.",
    "Apr.",
    "May",
    "Jun.",
    "Jul.",
    "Aug.",
    "Sep.",
    "Oct.",
    "Nov.",
    "Dec.",
  ];

  // =========================================================================
  // Shared Utilities
  // =========================================================================

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function csvEscape(value) {
    const str = String(value == null ? "" : value);
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function clampNumber(val, min, max, fallback) {
    const num = Number(val);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(max, Math.max(min, num));
  }

  function formatNumber(num, decimals = 0) {
    if (!Number.isFinite(num)) return "—";
    try {
      return num.toLocaleString("en-US", {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      });
    } catch {
      return num.toFixed(decimals);
    }
  }

  function normalizeBasePath(rawPath) {
    if (!rawPath || typeof rawPath !== "string") return "";
    const trimmed = rawPath.trim().replace(/\/+$/, "");
    if (!trimmed || trimmed === "/") return "";
    return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  }

  function readEmbeddedJson(elementId) {
    try {
      const el = document.getElementById(elementId);
      if (!el || !el.textContent) return null;
      const text = el.textContent.trim();
      if (!text) return null;
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  function getSiteConfig() {
    const embedded = readEmbeddedJson("geo-site-config");
    const docBasePath =
      (document.documentElement && document.documentElement.dataset.basePath) ||
      (document.body && document.body.dataset.basePath) ||
      "";
    const basePath = normalizeBasePath(
      embedded && typeof embedded.basePath === "string" ? embedded.basePath : docBasePath
    );

    const canonicalEl = document.querySelector('link[rel="canonical"]');
    const canonicalUrl =
      (canonicalEl && canonicalEl.getAttribute("href")) ||
      (embedded && embedded.pageUrl) ||
      (window.location.href ? window.location.href.split("#")[0].split("?")[0] : "");

    const publisher = (embedded && embedded.publisher) || {};
    const parentOrgObj =
      publisher.parentOrganization && typeof publisher.parentOrganization === "object"
        ? publisher.parentOrganization
        : {};
    const parentOrgName =
      typeof publisher.parentOrganization === "string"
        ? publisher.parentOrganization
        : parentOrgObj.name || "XICHENG EP LTD";
    const parentOrgUrl =
      publisher.parentOrganizationUrl ||
      publisher.flagshipUrl ||
      parentOrgObj.url ||
      "https://plastic-xc.com";
    const parentRfqUrl =
      publisher.flagshipRfqUrl ||
      parentOrgObj.rfqUrl ||
      `${String(parentOrgUrl).replace(/\/+$/, "")}/contact-us/`;

    const rawDefaults = (embedded && embedded.screenerDefaults) || {};

    return {
      siteName:
        (embedded && (embedded.siteName || embedded.title)) ||
        "Laboratory Exhaust, Fume Hood & VAV Compliance Reference Hub",
      shortName: (embedded && embedded.shortName) || "Lab-Exhaust Reference Hub",
      deployMode: (embedded && embedded.deployMode) || "ghpages",
      basePath,
      origin: (embedded && embedded.origin) || window.location.origin || "",
      siteUrl: (embedded && embedded.siteUrl) || "",
      pageUrl: canonicalUrl,
      pageTitle: (embedded && embedded.pageTitle) || document.title || "",
      markdownUrl: (embedded && embedded.markdownUrl) || "",
      lastUpdated: (embedded && embedded.lastUpdated) || new Date().toISOString().slice(0, 10),
      version: (embedded && embedded.version) || "1.0.0",
      license: (embedded && embedded.license) || "CC-BY-4.0",
      publisher: {
        name: publisher.name || "XICHENG LAB — XICHENG EP LTD",
        parentOrganization: parentOrgName,
        parentUrl: parentOrgUrl,
        parentRfqUrl,
        divisionDomain: publisher.divisionDomain || publisher.url || "https://xicheng-lab.com",
        rfqUrl: publisher.rfqUrl || "https://xicheng-lab.com/contact-us/",
      },
      rooftopScrubberHubUrl:
        publisher.airHubScreenerUrl ||
        (embedded && embedded.rooftopScrubberHubUrl) ||
        "https://xicheng-ep.github.io/industrial-emissions-compliance-hub/standards/",
      screenerDefaults: {
        std: rawDefaults.standard || rawDefaults.std || "ASHRAE-110",
        widthMm: rawDefaults.hoodWidthMm != null ? rawDefaults.hoodWidthMm : rawDefaults.widthMm != null ? rawDefaults.widthMm : 1500,
        sashMm: rawDefaults.sashOpeningMm != null ? rawDefaults.sashOpeningMm : rawDefaults.sashMm != null ? rawDefaults.sashMm : 450,
        faceVelMs: rawDefaults.faceVelocityMs != null ? rawDefaults.faceVelocityMs : rawDefaults.faceVelMs != null ? rawDefaults.faceVelMs : 0.4,
        hoods: rawDefaults.hoodCount != null ? rawDefaults.hoodCount : rawDefaults.hoods != null ? rawDefaults.hoods : 4,
        duty: rawDefaults.dutyType || rawDefaults.duty || "general",
        mode: rawDefaults.controlMode || rawDefaults.mode || "vav",
        idlePct: rawDefaults.sashClosedPct != null ? rawDefaults.sashClosedPct : rawDefaults.idlePct != null ? rawDefaults.idlePct : 60,
      },
    };
  }

  async function copyToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fall through to legacy textarea copy
      }
    }
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-9999px";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return Boolean(ok);
    } catch {
      return false;
    }
  }

  function downloadTextFile(filename, content, mimeType) {
    try {
      const blob = new Blob([content], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      return true;
    } catch {
      return false;
    }
  }

  function flashButtonFeedback(btn, copiedLabel) {
    if (!btn) return;
    if (!btn.dataset.originalLabel) {
      btn.dataset.originalLabel = btn.textContent.trim();
    }
    if (btn._copyTimer) {
      clearTimeout(btn._copyTimer);
    }
    btn.classList.add("is-copied");
    btn.textContent = copiedLabel;
    btn._copyTimer = setTimeout(() => {
      btn.classList.remove("is-copied");
      if (btn.dataset.originalLabel) {
        btn.textContent = btn.dataset.originalLabel;
      }
      btn._copyTimer = null;
    }, 2200);
  }

  function getOrCreateLiveRegion() {
    let region = document.getElementById("geo-a11y-live");
    if (!region) {
      region = document.createElement("div");
      region.id = "geo-a11y-live";
      region.className = "sr-only";
      region.setAttribute("role", "status");
      region.setAttribute("aria-live", "polite");
      region.setAttribute("aria-atomic", "true");
      document.body.appendChild(region);
    }
    return region;
  }

  function announceStatus(message) {
    try {
      const region = getOrCreateLiveRegion();
      region.textContent = "";
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          region.textContent = message;
        });
      } else {
        region.textContent = message;
      }
    } catch {
      // Ignore if DOM unavailable
    }
  }

  // =========================================================================
  // Standards Dataset Normalization (7 Lab Standards)
  // =========================================================================

  function firstNonEmptyString(values, fallback = "") {
    for (let i = 0; i < values.length; i += 1) {
      const v = values[i];
      if (typeof v === "string" && v.trim()) return v.trim();
      if (typeof v === "number" && Number.isFinite(v)) return String(v);
    }
    return fallback;
  }

  function formatFaceVelocityField(item, fallbackStr) {
    const direct = firstNonEmptyString([
      item.faceVelocityDisplay,
      typeof item.faceVelocity === "string" ? item.faceVelocity : "",
      typeof item.recommendedFaceVelocity === "string" ? item.recommendedFaceVelocity : "",
    ]);
    if (direct) return direct;

    const fvObj =
      (item.faceVelocity && typeof item.faceVelocity === "object" && item.faceVelocity) ||
      (item.recommendedFaceVelocity &&
        typeof item.recommendedFaceVelocity === "object" &&
        item.recommendedFaceVelocity) ||
      null;

    if (fvObj) {
      const d = firstNonEmptyString([fvObj.display, fvObj.text, fvObj.range, fvObj.recommended]);
      if (d) return d;
      const ms = firstNonEmptyString([fvObj.ms, fvObj.m_s, fvObj.metric]);
      const fpm = firstNonEmptyString([fvObj.fpm, fvObj.imperial]);
      if (ms && fpm) return `${ms} (${fpm})`;
      if (ms) return ms;
    }

    const msDirect = firstNonEmptyString([item.faceVelocityMs, item.faceVelocity_ms]);
    const fpmDirect = firstNonEmptyString([item.faceVelocityFpm, item.faceVelocity_fpm]);
    if (msDirect && fpmDirect) return `${msDirect} · ${fpmDirect}`;
    if (msDirect) return msDirect;

    return fallbackStr;
  }

  function formatSashField(item, fallbackStr) {
    const direct = firstNonEmptyString([
      item.sashOpeningDisplay,
      typeof item.sashOpening === "string" ? item.sashOpening : "",
      typeof item.designSashOpening === "string" ? item.designSashOpening : "",
    ]);
    if (direct) return direct;

    const sashObj =
      (item.sashOpening && typeof item.sashOpening === "object" && item.sashOpening) ||
      (item.designSashOpening && typeof item.designSashOpening === "object" && item.designSashOpening) ||
      null;

    if (sashObj) {
      const d = firstNonEmptyString([sashObj.display, sashObj.text, sashObj.range]);
      if (d) return d;
      const mm = firstNonEmptyString([sashObj.mm, sashObj.metric]);
      const inc = firstNonEmptyString([sashObj.in, sashObj.inches, sashObj.imperial]);
      if (mm && inc) return `${mm} (${inc})`;
      if (mm) return mm;
    }

    const mmDirect = firstNonEmptyString([item.sashOpeningMm, item.designSashOpeningMm]);
    if (mmDirect) {
      return /^\d+(?:\.\d+)?$/.test(mmDirect) ? `${mmDirect} mm` : mmDirect;
    }
    return fallbackStr;
  }

  function normalizeStandardItem(rawItem) {
    const rawCode = String(rawItem.code || rawItem.id || rawItem.standardId || "")
      .trim()
      .toUpperCase();
    const fallback =
      FALLBACK_STANDARDS.find((s) => s.code.toUpperCase() === rawCode) || FALLBACK_STANDARDS[0];

    const code = rawCode || fallback.code;
    const hazardsVal = Array.isArray(rawItem.specialHazards)
      ? rawItem.specialHazards.join("; ")
      : Array.isArray(rawItem.specialHazardRules)
      ? rawItem.specialHazardRules.join("; ")
      : firstNonEmptyString([
          rawItem.specialHazardRules,
          rawItem.specialHazards,
          rawItem.hazardRules,
          fallback.specialHazards,
        ]);

    const minFaceVelocityMs =
      typeof rawItem.minFaceVelocityMs === "number" && Number.isFinite(rawItem.minFaceVelocityMs)
        ? rawItem.minFaceVelocityMs
        : 0.3;
    const maxFaceVelocityMs =
      typeof rawItem.maxFaceVelocityMs === "number" && Number.isFinite(rawItem.maxFaceVelocityMs)
        ? rawItem.maxFaceVelocityMs
        : 0.6;

    return {
      code,
      name: firstNonEmptyString([rawItem.name, rawItem.title, rawItem.standard, fallback.name]),
      issuingBody: firstNonEmptyString([
        rawItem.issuingBody,
        rawItem.authority,
        rawItem.issuer,
        rawItem.organization,
        fallback.issuingBody,
      ]),
      region: firstNonEmptyString([
        rawItem.regionScope,
        rawItem.region,
        rawItem.jurisdiction,
        "International",
      ]),
      scope: firstNonEmptyString([rawItem.scope, rawItem.summary, rawItem.description, fallback.scope]),
      faceVelocity: formatFaceVelocityField(rawItem, fallback.faceVelocity),
      minFaceVelocityMs,
      maxFaceVelocityMs,
      sashOpening: formatSashField(rawItem, fallback.sashOpening),
      containmentMetric: firstNonEmptyString([
        rawItem.containmentMetric,
        rawItem.containment,
        rawItem.tracerGasLimit,
        rawItem.performanceMetric,
        fallback.containmentMetric,
      ]),
      achRequirement: firstNonEmptyString([
        rawItem.minExhaustAch,
        rawItem.achRequirement,
        rawItem.minimumExhaust,
        rawItem.ach,
        rawItem.exhaustRequirement,
        fallback.achRequirement,
      ]),
      noisePressureDrop: firstNonEmptyString([
        rawItem.noisePressureNote,
        rawItem.noisePressureDrop,
        rawItem.noiseAndPressureDrop,
        rawItem.pressureDropNote,
        rawItem.noiseNote,
        fallback.noisePressureDrop,
      ]),
      specialHazards: hazardsVal,
      sourceTitle: firstNonEmptyString([rawItem.sourceTitle, rawItem.name, code]),
      sourceUrl: firstNonEmptyString([rawItem.sourceUrl, rawItem.url, fallback.sourceUrl]),
      permitCaveat: firstNonEmptyString([
        rawItem.permitCaveat,
        rawItem.caveat,
        rawItem.permitNote,
        rawItem.note,
        fallback.permitCaveat,
      ]),
    };
  }

  function normalizeLabStandardsDataset(raw) {
    let rawList = [];
    if (Array.isArray(raw)) {
      rawList = raw;
    } else if (raw && typeof raw === "object") {
      if (Array.isArray(raw.standards)) rawList = raw.standards;
      else if (Array.isArray(raw.labStandards)) rawList = raw.labStandards;
      else if (Array.isArray(raw.items)) rawList = raw.items;
      else if (Array.isArray(raw.regions)) rawList = raw.regions;
    }

    const standards = rawList.length
      ? rawList.map(normalizeStandardItem)
      : FALLBACK_STANDARDS.map(normalizeStandardItem);

    // Order canonically when standard codes match STANDARD_ORDER
    standards.sort((a, b) => {
      const ia = STANDARD_ORDER.indexOf(a.code);
      const ib = STANDARD_ORDER.indexOf(b.code);
      if (ia === -1 && ib === -1) return a.code.localeCompare(b.code);
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    });

    return {
      datasetVersion: String((raw && raw.datasetVersion) || "1.0.0"),
      lastVerified: String((raw && raw.lastVerified) || ""),
      disclaimer: String(
        (raw && raw.disclaimer) ||
          "Engineering pre-screening reference only. Final fume hood containment, VAV balance, and room pressure cascades must be verified via ASHRAE 110 / EN 14175 As-Installed commissioning."
      ),
      standards,
    };
  }

  async function loadLabStandardsDataset(siteConfig) {
    const embedded = readEmbeddedJson("geo-standards-data");
    if (embedded) {
      const normalized = normalizeLabStandardsDataset(embedded);
      if (normalized && normalized.standards.length) return normalized;
    }

    if (typeof fetch === "function") {
      const candidateUrls = [
        `${siteConfig.basePath}/api/standards.json`,
        `${siteConfig.basePath}/api/lab-standards.json`,
      ];
      for (let i = 0; i < candidateUrls.length; i += 1) {
        try {
          const resp = await fetch(candidateUrls[i], { headers: { Accept: "application/json" } });
          if (resp.ok) {
            const json = await resp.json();
            const normalized = normalizeLabStandardsDataset(json);
            if (normalized && normalized.standards.length) return normalized;
          }
        } catch {
          // Try next endpoint
        }
      }
    }

    return normalizeLabStandardsDataset(FALLBACK_STANDARDS);
  }

  // =========================================================================
  // 1. Laboratory Fume Hood & VAV Airflow Screener Logic
  // =========================================================================

  function parseHashParams(hashString) {
    if (!hashString || typeof hashString !== "string") return null;
    const raw = hashString.replace(/^#/, "").trim();
    if (!raw || !raw.includes("=")) return null;

    const params = new URLSearchParams(raw);
    const recognizedKeys = [
      "std",
      "standard",
      "width",
      "sash",
      "vel",
      "velocity",
      "hoods",
      "duty",
      "mode",
      "control",
      "idle",
    ];
    if (!recognizedKeys.some((k) => params.has(k))) return null;

    return {
      std: params.get("std") || params.get("standard") || undefined,
      widthMm: params.has("width") ? Number(params.get("width")) : undefined,
      sashMm: params.has("sash") ? Number(params.get("sash")) : undefined,
      faceVelMs: params.has("vel")
        ? Number(params.get("vel"))
        : params.has("velocity")
        ? Number(params.get("velocity"))
        : undefined,
      hoods: params.has("hoods") ? Number(params.get("hoods")) : undefined,
      duty: params.get("duty") || undefined,
      mode: params.get("mode") || params.get("control") || undefined,
      idlePct: params.has("idle") ? Number(params.get("idle")) : undefined,
    };
  }

  function normalizeDutyCode(rawDuty) {
    const d = String(rawDuty || "")
      .trim()
      .toLowerCase();
    if (DUTY_META[d]) return d;
    if (d.includes("perchloric") || d.includes("hclo4")) return "perchloric";
    if (d.includes("hf") || d.includes("acid")) return "acid_hf";
    if (d.includes("flam") || d.includes("solvent") || d.includes("atex")) return "flammable";
    return "general";
  }

  function normalizeControlMode(rawMode) {
    const m = String(rawMode || "")
      .trim()
      .toLowerCase();
    if (CONTROL_META[m]) return m;
    if (m.startsWith("cav") || m.includes("constant")) return "cav";
    return "vav";
  }

  function sanitizeScreenerState(candidate, dataset, defaults) {
    const validStdCodes = dataset.standards.map((s) => s.code);
    const defaultStd = validStdCodes.includes(String(defaults.std || "").toUpperCase())
      ? String(defaults.std).toUpperCase()
      : validStdCodes[0];

    const stdRaw = String((candidate && (candidate.std || candidate.standard)) || defaultStd)
      .trim()
      .toUpperCase();
    const std = validStdCodes.includes(stdRaw) ? stdRaw : defaultStd;

    const validWidths = WIDTH_OPTIONS.map((w) => w.mm);
    const widthNum = Number(
      candidate && (candidate.widthMm != null ? candidate.widthMm : candidate.hoodWidthMm)
    );
    const widthMm = validWidths.includes(widthNum) ? widthNum : defaults.widthMm || 1500;

    const validSashes = SASH_OPTIONS.map((s) => s.mm);
    const sashNum = Number(
      candidate && (candidate.sashMm != null ? candidate.sashMm : candidate.sashOpeningMm)
    );
    const sashMm = validSashes.includes(sashNum) ? sashNum : defaults.sashMm || 450;

    // Allow 0.15-0.90 m/s so engineers can actively test <0.30 and >0.60 m/s red flags
    const rawVel =
      candidate && (candidate.faceVelMs != null ? candidate.faceVelMs : candidate.faceVelocityMs);
    const faceVelMs = Number(
      clampNumber(rawVel, 0.15, 0.9, defaults.faceVelMs != null ? defaults.faceVelMs : 0.4).toFixed(2)
    );

    const rawHoods =
      candidate && (candidate.hoods != null ? candidate.hoods : candidate.hoodCount);
    const hoods = Math.round(clampNumber(rawHoods, 1, 20, defaults.hoods || 4));

    const duty = normalizeDutyCode(
      (candidate && (candidate.duty || candidate.dutyType)) || defaults.duty || "general"
    );

    const mode = normalizeControlMode(
      (candidate && (candidate.mode || candidate.controlMode)) || defaults.mode || "vav"
    );

    const rawIdle =
      candidate && (candidate.idlePct != null ? candidate.idlePct : candidate.sashClosedPct);
    const idlePct = Math.round(
      clampNumber(rawIdle, 0, 80, defaults.idlePct != null ? defaults.idlePct : 60)
    );

    return {
      std,
      widthMm,
      sashMm,
      faceVelMs,
      hoods,
      duty,
      mode,
      idlePct,
    };
  }

  function sizeRoundDuct(flowM3h) {
    const flowM3s = flowM3h / 3600;
    if (!Number.isFinite(flowM3s) || flowM3s <= 0) {
      return { exactMm: 0, nominalDnMm: 160, velocityMs: 0, inBand: true };
    }
    const exactMm = Math.sqrt((4 * flowM3s) / (Math.PI * DUCT_VEL_NOM_MS)) * 1000;

    let bestDn = STANDARD_DUCT_DN_MM[STANDARD_DUCT_DN_MM.length - 1];
    let bestScore = Infinity;

    for (let i = 0; i < STANDARD_DUCT_DN_MM.length; i += 1) {
      const dn = STANDARD_DUCT_DN_MM[i];
      const area = (Math.PI * Math.pow(dn / 1000, 2)) / 4;
      const vel = flowM3s / area;
      const inBand = vel >= DUCT_VEL_MIN_MS && vel <= DUCT_VEL_MAX_MS;
      const penalty = inBand ? 0 : 100;
      const score = penalty + Math.abs(vel - DUCT_VEL_NOM_MS);
      if (score < bestScore) {
        bestScore = score;
        bestDn = dn;
      }
    }

    const chosenArea = (Math.PI * Math.pow(bestDn / 1000, 2)) / 4;
    const velocityMs = flowM3s / chosenArea;
    return {
      exactMm: Math.round(exactMm),
      nominalDnMm: bestDn,
      velocityMs,
      inBand: velocityMs >= DUCT_VEL_MIN_MS && velocityMs <= DUCT_VEL_MAX_MS,
    };
  }

  function getHeaderDiversityFactor(hoods, mode, duty) {
    if (mode !== "vav" || duty === "perchloric" || hoods <= 1) return 1.0;
    if (hoods <= 3) return 0.85;
    if (hoods <= 7) return 0.75;
    if (hoods <= 12) return 0.7;
    return 0.65;
  }

  function evaluateLabScreening(state, dataset, siteConfig) {
    const stdObj =
      dataset.standards.find((s) => s.code === state.std) || dataset.standards[0];
    const dutyMeta = DUTY_META[state.duty] || DUTY_META.general;
    const controlMeta = CONTROL_META[state.mode] || CONTROL_META.vav;
    const widthMeta = WIDTH_OPTIONS.find((w) => w.mm === state.widthMm) || WIDTH_OPTIONS[1];
    const sashMeta = SASH_OPTIONS.find((s) => s.mm === state.sashMm) || SASH_OPTIONS[1];

    // 1. Face Velocity & Per-Hood Peak Exhaust (conservative gross face aperture A = W * H_sash)
    const faceVelFpm = state.faceVelMs * FPM_PER_MS;
    const faceAreaM2 = (state.widthMm / 1000) * (state.sashMm / 1000);
    const perHoodPeakM3h = faceAreaM2 * state.faceVelMs * 3600;
    const perHoodPeakCfm = perHoodPeakM3h * CFM_PER_M3H;
    const perHoodIdleM3h =
      state.mode === "vav" && state.duty !== "perchloric"
        ? perHoodPeakM3h * VAV_CLOSED_SASH_FLOOR
        : perHoodPeakM3h;

    // 2. Total Connected Peak & Diversity-Adjusted VAV Average Exhaust
    const totalPeakM3h = perHoodPeakM3h * state.hoods;
    const totalPeakCfm = totalPeakM3h * CFM_PER_M3H;

    const idleShare = state.idlePct / 100;
    const theoreticalVavAvgFraction = 1 - idleShare + idleShare * VAV_CLOSED_SASH_FLOOR;
    const isEffectiveVav = state.mode === "vav" && state.duty !== "perchloric";

    const avgFraction = isEffectiveVav ? theoreticalVavAvgFraction : 1.0;
    const avgExhaustM3h = totalPeakM3h * avgFraction;
    const avgExhaustCfm = avgExhaustM3h * CFM_PER_M3H;

    const muaReductionPct = isEffectiveVav ? (1 - avgFraction) * 100 : 0;
    const potentialVavSavingsPct =
      state.duty === "perchloric" ? 0 : (1 - theoreticalVavAvgFraction) * 100;

    // 3. Duct Sizing (Branch per hood + Main Header at 8-12 m/s transport velocity)
    const headerDiversity = getHeaderDiversityFactor(state.hoods, state.mode, state.duty);
    const mainHeaderDesignM3h =
      state.duty === "perchloric" ? perHoodPeakM3h : totalPeakM3h * headerDiversity;
    const branchDuct = sizeRoundDuct(perHoodPeakM3h);
    const mainDuct = sizeRoundDuct(mainHeaderDesignM3h);

    // 4. Room Negative-Pressure Offset (-5 to -15 Pa)
    let pressureOffsetPa = dutyMeta.pressureOffsetPa;
    let pressureCascadeNote = dutyMeta.pressureCascade;
    if (state.std === "ISO-14644-NP") {
      pressureOffsetPa = "-15 Pa (Cascade -5/-15 Pa)";
      pressureCascadeNote =
        "ISO 14644-4 negative-pressure containment cascade: Corridor 0 Pa → Ante-Room -5 Pa → Wet-Bench / Chemical Lab -15 Pa (>= 5 Pa step differential per door).";
    }

    // 5. Five Mandatory Lab Safety & Compliance Red-Flag Alerts + Advisories
    const alerts = [];

    if (state.duty === "perchloric") {
      alerts.push({
        code: "PERCHLORIC_WASH_DOWN_DEDICATED",
        severity: "danger",
        title: "SAFETY RED FLAG — Perchloric Acid Wash-Down Dedicated System Mandatory",
        detail:
          "Heated perchloric acid (HClO4) deposits shock-sensitive explosive metallic perchlorate crystals on dry joints. A dedicated non-reactive wash-down hood, seamlessly welded sloped duct with integral spray nozzles, and dedicated wash-down fan are mandatory. ZERO organic sealants/gaskets/mastics permitted, and NEVER manifold a perchloric hood with any other fume hood.",
      });
    }

    if (state.duty === "acid_hf") {
      alerts.push({
        code: "HF_BANS_GLASS_AND_FRP",
        severity: "danger",
        title: "MATERIAL RED FLAG — HF Bans Tempered Glass Sash & Glass-Fiber FRP",
        detail:
          "Hydrofluoric acid (HF) vapor rapidly etches silica (SiO2) in tempered glass sashes and exposed glass-fiber FRP reinforcement, causing fogging, embrittlement, and structural failure. Specify clear polycarbonate or cast acrylic sash + seamless welded Virgin PP-H or PVDF interior liner and thermoplastic exhaust ductwork.",
      });
    }

    if (state.faceVelMs < 0.3) {
      alerts.push({
        code: "FACE_VELOCITY_LOW_BREACH",
        severity: "danger",
        title: `CONTAINMENT RED FLAG — Face Velocity ${state.faceVelMs.toFixed(2)} m/s (${Math.round(
          faceVelFpm
        )} FPM) < 0.30 m/s`,
        detail:
          "Face velocity below 0.30 m/s (60 FPM) creates severe containment breach risk against normal laboratory cross-drafts (> 0.15 m/s from supply diffusers, doors, or operator walk-by). Raise target velocity into 0.30–0.50 m/s (60–100 FPM) and validate via ASHRAE 110 / EN 14175 As-Installed SF6 tracer testing.",
      });
    }

    if (state.faceVelMs > 0.6) {
      alerts.push({
        code: "FACE_VELOCITY_HIGH_ROLLBACK",
        severity: "warn",
        title: `TURBULENCE & ENERGY RED FLAG — Face Velocity ${state.faceVelMs.toFixed(2)} m/s (${Math.round(
          faceVelFpm
        )} FPM) > 0.60 m/s`,
        detail:
          "Face velocities exceeding 0.60 m/s (120 FPM) create low-pressure eddy wakes in front of the operator's chest that pull hazardous fumes back into the breathing zone (turbulence rollback) while dramatically wasting conditioned make-up air (MUA) energy. Target 0.30–0.50 m/s (60–100 FPM).",
      });
    }

    if (state.duty === "flammable") {
      alerts.push({
        code: "FLAMMABLE_NFPA45_ATEX_GROUNDING",
        severity: "warn",
        title: "HAZARDOUS AREA RED FLAG — Flammable Solvents (NFPA 45 / ATEX & Grounded Ducts)",
        detail:
          "Flammable solvent duty requires NFPA 45 Class I Div 1/2 (or ATEX Zone 1/2) explosion-proof fixtures/controls, AMCA Type B/C spark-resistant blower construction, zero exhaust recirculation, and electrically conductive grounded PPs-el or metallic ductwork to eliminate electrostatic discharge hazards.",
      });
    }

    // Secondary engineering advisories
    if (state.duty === "perchloric" && state.mode === "vav") {
      alerts.push({
        code: "PERCHLORIC_NO_SHARED_VAV",
        severity: "warn",
        title: "CONTROL ADVISORY — Avoid Shared Multi-Hood VAV Turndown on Perchloric Duty",
        detail:
          "Perchloric wash-down systems require dedicated constant/high-velocity exhaust to keep duct walls swept and isolated. VAV turndown savings have been zeroed (0% MUA reduction) in this screening calculation.",
      });
    }

    if (state.sashMm >= 600) {
      alerts.push({
        code: "HIGH_SASH_OPENING_600MM",
        severity: "info",
        title: "ENERGY ADVISORY — 600 mm Working Sash Exceeds 450–500 mm Standard Stop",
        detail:
          "Operating continuously at 600 mm sash height increases exhaust volume and HVAC cooling/heating load by 20% vs 500 mm (and 33% vs 450 mm). Install a mechanical sash stop at 450–500 mm with temporary override for setup.",
      });
    }

    if (state.mode === "cav" && state.duty !== "perchloric" && state.hoods >= 2 && state.idlePct >= 30) {
      alerts.push({
        code: "CAV_ENERGY_OPPORTUNITY",
        severity: "info",
        title: `ENERGY OPPORTUNITY — Switching ${state.hoods} Hoods from CAV to VAV Venturi Saves ~${Math.round(
          potentialVavSavingsPct
        )}% Conditioned MUA`,
        detail: `At ${state.idlePct}% closed-sash idle time (30% minimum safe box turndown), pressure-independent VAV Venturi valves would reduce average exhaust from ${formatNumber(
          totalPeakM3h,
          0
        )} m³/h to ~${formatNumber(totalPeakM3h * theoreticalVavAvgFraction, 0)} m³/h.`,
      });
    }

    // 6. Clean #hash State URL & Outbound Handoff URLs (ZERO ?query params!)
    const roundedTotalPeakM3h = Math.round(totalPeakM3h);
    const roundedMainDesignM3h = Math.round(
      state.duty === "perchloric" ? totalPeakM3h : mainHeaderDesignM3h
    );

    const stateHash = [
      `std=${encodeURIComponent(stdObj.code)}`,
      `width=${encodeURIComponent(String(state.widthMm))}`,
      `sash=${encodeURIComponent(String(state.sashMm))}`,
      `vel=${encodeURIComponent(state.faceVelMs.toFixed(2))}`,
      `hoods=${encodeURIComponent(String(state.hoods))}`,
      `duty=${encodeURIComponent(state.duty)}`,
      `mode=${encodeURIComponent(state.mode)}`,
      `idle=${encodeURIComponent(String(state.idlePct))}`,
    ].join("&");

    const basePageUrl = window.location.href
      ? window.location.href.split("#")[0].split("?")[0]
      : siteConfig.pageUrl || "";
    const shareableUrl = `${basePageUrl}#${stateHash}`;

    const rfqBase = String(siteConfig.publisher.rfqUrl || "https://xicheng-lab.com/contact-us/")
      .split("#")[0]
      .split("?")[0];
    const rfqHashParts = [
      `hoods=${encodeURIComponent(String(state.hoods))}`,
      `flow=${encodeURIComponent(String(roundedTotalPeakM3h))}`,
      `std=${encodeURIComponent(stdObj.code)}`,
      `duty=${encodeURIComponent(state.duty)}`,
      `mode=${encodeURIComponent(state.mode)}`,
      `width=${encodeURIComponent(String(state.widthMm))}`,
      `sash=${encodeURIComponent(String(state.sashMm))}`,
      `vel=${encodeURIComponent(state.faceVelMs.toFixed(2))}`,
      `src=github-geo-hub`,
    ];
    const rfqHandoffUrl = `${rfqBase}#${rfqHashParts.join("&")}`;

    const rooftopScrubberBase = String(
      siteConfig.rooftopScrubberHubUrl ||
        "https://xicheng-ep.github.io/industrial-emissions-compliance-hub/standards/"
    )
      .split("#")[0]
      .split("?")[0];
    const rooftopScrubberUrl = `${rooftopScrubberBase}#flow=${encodeURIComponent(
      String(roundedMainDesignM3h)
    )}&unit=m3h&gas=${encodeURIComponent(dutyMeta.scrubberGas)}&src=lab-hub`;

    const flagshipRfqBase = String(
      siteConfig.publisher.parentRfqUrl || "https://plastic-xc.com/contact-us/"
    )
      .split("#")[0]
      .split("?")[0];
    const flagshipRfqUrl = `${flagshipRfqBase}#hoods=${encodeURIComponent(
      String(state.hoods)
    )}&flow=${encodeURIComponent(String(roundedMainDesignM3h))}&std=${encodeURIComponent(
      stdObj.code
    )}&duty=${encodeURIComponent(state.duty)}&mode=${encodeURIComponent(state.mode)}&src=lab-hub`;

    return {
      state,
      stdObj,
      dutyMeta,
      controlMeta,
      widthMeta,
      sashMeta,
      faceVelFpm,
      faceAreaM2,
      perHoodPeakM3h,
      perHoodPeakCfm,
      perHoodIdleM3h,
      totalPeakM3h,
      totalPeakCfm,
      isEffectiveVav,
      avgExhaustM3h,
      avgExhaustCfm,
      muaReductionPct,
      potentialVavSavingsPct,
      headerDiversity,
      mainHeaderDesignM3h,
      branchDuct,
      mainDuct,
      pressureOffsetPa,
      pressureCascadeNote,
      alerts,
      stateHash,
      shareableUrl,
      rfqHandoffUrl,
      rooftopScrubberUrl,
      flagshipRfqUrl,
      timestamp: new Date().toISOString(),
    };
  }

  function buildMarkdownExport(result, siteConfig) {
    const {
      state,
      stdObj,
      dutyMeta,
      controlMeta,
      widthMeta,
      sashMeta,
      faceVelFpm,
      perHoodPeakM3h,
      perHoodPeakCfm,
      totalPeakM3h,
      totalPeakCfm,
      avgExhaustM3h,
      avgExhaustCfm,
      muaReductionPct,
      headerDiversity,
      branchDuct,
      mainDuct,
      pressureOffsetPa,
      pressureCascadeNote,
      alerts,
      shareableUrl,
      rfqHandoffUrl,
      rooftopScrubberUrl,
    } = result;

    const alertLines = alerts.length
      ? alerts.map((a) => `- **[${a.severity.toUpperCase()}] ${a.title}**: ${a.detail}`).join("\n")
      : "- **[CLEAR]** No critical perchloric, HF-vs-glass/FRP, face-velocity, or flammable red flags triggered.";

    const mainDuctSummary =
      state.duty === "perchloric"
        ? `Dedicated DN ${branchDuct.nominalDnMm} mm per hood (${branchDuct.velocityMs.toFixed(
            1
          )} m/s) — NO manifold permitted`
        : `DN ${mainDuct.nominalDnMm} mm (${mainDuct.velocityMs.toFixed(
            1
          )} m/s at ${Math.round(headerDiversity * 100)}% diversity)`;

    return [
      `# Laboratory Fume Hood & VAV Exhaust Pre-Screening Brief`,
      ``,
      `- **Source Hub**: ${siteConfig.siteName} (${siteConfig.publisher.parentOrganization})`,
      `- **Generated (UTC)**: ${result.timestamp}`,
      `- **Governing Standard**: \`${stdObj.code}\` — ${stdObj.name} (${stdObj.issuingBody})`,
      `- **Containment Benchmark**: ${stdObj.containmentMetric}`,
      ``,
      `## Input Parameters`,
      `| Parameter | Value | Notes |`,
      `| :--- | :--- | :--- |`,
      `| Hood Dimensions | ${widthMeta.label} × ${sashMeta.label} | Conservative gross face aperture ${result.faceAreaM2.toFixed(2)} m² |`,
      `| Target Face Velocity | ${state.faceVelMs.toFixed(2)} m/s (${Math.round(faceVelFpm)} FPM) | Recommended window: 0.30–0.50 m/s (60–100 FPM) |`,
      `| Number of Hoods | ${state.hoods} | — |`,
      `| Chemical Duty | ${dutyMeta.label} | — |`,
      `| Airflow Control | ${controlMeta.label} | Sash-closed idle share: ${state.idlePct}% |`,
      ``,
      `## Deterministic Sizing & HVAC Output`,
      `- **Per-Hood Peak Exhaust**: **${formatNumber(perHoodPeakM3h, 0)} m³/h** (${formatNumber(perHoodPeakCfm, 0)} CFM)`,
      `- **Total Connected Peak (100% Open)**: **${formatNumber(totalPeakM3h, 0)} m³/h** (${formatNumber(totalPeakCfm, 0)} CFM)`,
      `- **Diversity-Adjusted VAV Average Exhaust**: **${formatNumber(avgExhaustM3h, 0)} m³/h** (${formatNumber(avgExhaustCfm, 0)} CFM) — **${muaReductionPct.toFixed(0)}% conditioned MUA reduction vs CAV**`,
      `- **Recommended Branch Duct (8–12 m/s)**: **DN ${branchDuct.nominalDnMm} mm** (${branchDuct.velocityMs.toFixed(1)} m/s transport velocity)`,
      `- **Recommended Main Header Duct (8–12 m/s)**: **${mainDuctSummary}**`,
      `- **Room Negative-Pressure Offset**: **${pressureOffsetPa}** (${pressureCascadeNote})`,
      `- **Interior Liner & Duct Guidance**: ${dutyMeta.linerGuidance}`,
      `- **Sash Specification**: ${dutyMeta.sashGuidance}`,
      ``,
      `## Safety & Compliance Alerts`,
      alertLines,
      ``,
      `## Reference & Engineering Handoff Links`,
      `- Shareable Specification Link: ${shareableUrl}`,
      `- Lab Fume Hood & VAV Review (\`xicheng-lab.com\`): ${rfqHandoffUrl}`,
      `- Rooftop Exhaust Scrubber Compliance Relay: ${rooftopScrubberUrl}`,
      ``,
      `> *Disclaimer: Pre-screening estimate for engineering coordination. Final laboratory ventilation systems must undergo ASHRAE 110 / EN 14175 As-Installed (AI) commissioning and local EHS sign-off.*`,
    ].join("\n");
  }

  function buildCsvExport(result, siteConfig) {
    const {
      state,
      stdObj,
      dutyMeta,
      controlMeta,
      faceVelFpm,
      perHoodPeakM3h,
      perHoodPeakCfm,
      totalPeakM3h,
      totalPeakCfm,
      avgExhaustM3h,
      avgExhaustCfm,
      muaReductionPct,
      headerDiversity,
      branchDuct,
      mainDuct,
      pressureOffsetPa,
      pressureCascadeNote,
      alerts,
      shareableUrl,
      rfqHandoffUrl,
      rooftopScrubberUrl,
    } = result;

    const rows = [
      ["Parameter", "Value", "Unit / Engineering Note"],
      ["Hub", siteConfig.siteName, siteConfig.publisher.parentOrganization],
      ["Generated_UTC", result.timestamp, "Client-side deterministic lab HVAC screening"],
      ["Governing_Standard", stdObj.code, `${stdObj.name} (${stdObj.issuingBody})`],
      ["Standard_Face_Velocity", stdObj.faceVelocity, stdObj.containmentMetric],
      ["Hood_Width_mm", state.widthMm, `${result.widthMeta.ft} ft nominal width`],
      ["Working_Sash_mm", state.sashMm, result.sashMeta.inches],
      ["Target_Face_Velocity_ms", state.faceVelMs.toFixed(2), `${Math.round(faceVelFpm)} FPM`],
      ["Number_of_Hoods", state.hoods, "units"],
      ["Chemical_Duty", state.duty, dutyMeta.label],
      ["Airflow_Control_Mode", state.mode, controlMeta.label],
      ["Sash_Closed_Idle_Share_pct", state.idlePct, "% time sash closed (30% VAV box floor)"],
      ["Per_Hood_Peak_m3h", Math.round(perHoodPeakM3h), `${Math.round(perHoodPeakCfm)} CFM`],
      ["Total_Connected_Peak_m3h", Math.round(totalPeakM3h), `${Math.round(totalPeakCfm)} CFM (100% open)`],
      ["VAV_Average_Exhaust_m3h", Math.round(avgExhaustM3h), `${Math.round(avgExhaustCfm)} CFM`],
      ["Conditioned_MUA_Reduction_pct", muaReductionPct.toFixed(1), "% vs CAV constant volume"],
      ["Branch_Duct_DN_mm", branchDuct.nominalDnMm, `${branchDuct.velocityMs.toFixed(1)} m/s (target 8-12 m/s)`],
      [
        "Main_Header_Duct_DN_mm",
        state.duty === "perchloric" ? `DEDICATED_${branchDuct.nominalDnMm}` : mainDuct.nominalDnMm,
        state.duty === "perchloric"
          ? "Dedicated duct per hood — NEVER manifold perchloric acid"
          : `${mainDuct.velocityMs.toFixed(1)} m/s at ${Math.round(headerDiversity * 100)}% diversity`,
      ],
      ["Room_Pressure_Offset", pressureOffsetPa, pressureCascadeNote],
      ["Liner_and_Duct_Guidance", dutyMeta.linerGuidance, dutyMeta.sashGuidance],
      [
        "Active_Flags",
        alerts.length ? alerts.map((a) => `${a.severity.toUpperCase()}:${a.code}`).join(" | ") : "NONE",
        alerts.length ? alerts.map((a) => a.title).join(" ; ") : "No active red flags",
      ],
      ["Shareable_State_URL", shareableUrl, "Prefilled specification link (zero query params)"],
      ["Lab_Engineering_Handoff_URL", rfqHandoffUrl, "Prefilled laboratory engineering review link (xicheng-lab.com)"],
      ["Rooftop_Scrubber_Relay_URL", rooftopScrubberUrl, "Process-boundary relay to industrial-emissions hub"],
    ];

    return rows.map((row) => row.map(csvEscape).join(",")).join("\r\n");
  }

  function buildJsonExport(result, siteConfig) {
    const payload = {
      schema: "hub-xicheng-lab.exhaust-vav-screening.v1",
      generatedAt: result.timestamp,
      source: {
        hub: siteConfig.siteName,
        version: siteConfig.version,
        publisher: siteConfig.publisher.name,
        parentOrganization: siteConfig.publisher.parentOrganization,
        license: siteConfig.license,
      },
      inputs: {
        standard: result.stdObj.code,
        hoodWidthMm: result.state.widthMm,
        sashOpeningMm: result.state.sashMm,
        faceVelocityMs: result.state.faceVelMs,
        faceVelocityFpm: Math.round(result.faceVelFpm),
        hoodCount: result.state.hoods,
        duty: result.state.duty,
        controlMode: result.state.mode,
        sashClosedIdlePct: result.state.idlePct,
      },
      standardReference: {
        code: result.stdObj.code,
        name: result.stdObj.name,
        issuingBody: result.stdObj.issuingBody,
        faceVelocity: result.stdObj.faceVelocity,
        sashOpening: result.stdObj.sashOpening,
        containmentMetric: result.stdObj.containmentMetric,
        achRequirement: result.stdObj.achRequirement,
        permitCaveat: result.stdObj.permitCaveat,
      },
      airflowSizing: {
        faceAreaM2: Number(result.faceAreaM2.toFixed(3)),
        perHoodPeakM3h: Math.round(result.perHoodPeakM3h),
        perHoodPeakCfm: Math.round(result.perHoodPeakCfm),
        totalConnectedPeakM3h: Math.round(result.totalPeakM3h),
        totalConnectedPeakCfm: Math.round(result.totalPeakCfm),
        vavDiversityAdjustedAvgM3h: Math.round(result.avgExhaustM3h),
        vavDiversityAdjustedAvgCfm: Math.round(result.avgExhaustCfm),
        conditionedMuaReductionPct: Number(result.muaReductionPct.toFixed(1)),
        headerDiversityFactor: result.headerDiversity,
        branchDuct: {
          nominalDnMm: result.branchDuct.nominalDnMm,
          exactMm: result.branchDuct.exactMm,
          transportVelocityMs: Number(result.branchDuct.velocityMs.toFixed(2)),
          targetRangeMs: [DUCT_VEL_MIN_MS, DUCT_VEL_MAX_MS],
        },
        mainHeaderDuct: {
          manifoldPermitted: result.state.duty !== "perchloric",
          nominalDnMm:
            result.state.duty === "perchloric"
              ? result.branchDuct.nominalDnMm
              : result.mainDuct.nominalDnMm,
          transportVelocityMs: Number(
            (result.state.duty === "perchloric"
              ? result.branchDuct.velocityMs
              : result.mainDuct.velocityMs
            ).toFixed(2)
          ),
          targetRangeMs: [DUCT_VEL_MIN_MS, DUCT_VEL_MAX_MS],
        },
        roomNegativePressureOffset: result.pressureOffsetPa,
        roomCascadeNote: result.pressureCascadeNote,
        linerGuidance: result.dutyMeta.linerGuidance,
        sashGuidance: result.dutyMeta.sashGuidance,
      },
      alerts: result.alerts,
      links: {
        shareableStateUrl: result.shareableUrl,
        labEngineeringHandoffUrl: result.rfqHandoffUrl,
        rooftopScrubberRelayUrl: result.rooftopScrubberUrl,
        flagshipContactUrl: result.flagshipRfqUrl,
      },
    };
    return JSON.stringify(payload, null, 2);
  }

  function renderScreenerShell(container, dataset, mode) {
    const existingMount =
      container.querySelector("[data-screener-root]") ||
      container.querySelector("[data-screener-mount]") ||
      container.querySelector(".screener-interactive-mount");

    let mountEl = existingMount;
    if (!mountEl) {
      mountEl = document.createElement("div");
      mountEl.className = "screener-interactive-mount";
      mountEl.setAttribute("data-screener-root", "");
      container.insertBefore(mountEl, container.firstChild);
    }

    const stdOptions = dataset.standards
      .map(
        (s) =>
          `<option value="${escapeHtml(s.code)}">${escapeHtml(s.code)} — ${escapeHtml(
            s.issuingBody
          )}</option>`
      )
      .join("");

    const widthOptions = WIDTH_OPTIONS.map(
      (w) => `<option value="${w.mm}">${escapeHtml(w.label)}</option>`
    ).join("");

    const sashOptions = SASH_OPTIONS.map(
      (s) => `<option value="${s.mm}">${escapeHtml(s.label)}</option>`
    ).join("");

    const dutyOptions = Object.keys(DUTY_META)
      .map(
        (key) =>
          `<option value="${escapeHtml(key)}">${escapeHtml(DUTY_META[key].label)}</option>`
      )
      .join("");

    const controlOptions = Object.keys(CONTROL_META)
      .map(
        (key) =>
          `<option value="${escapeHtml(key)}">${escapeHtml(CONTROL_META[key].label)}</option>`
      )
      .join("");

    mountEl.innerHTML = `
      <div class="calc-shell" data-mode="${escapeHtml(mode)}">
        <div class="calc-tabbar no-print">
          <div class="calc-tabs" role="tablist" aria-label="Laboratory airflow control mode">
            <button type="button" class="calc-tab is-active" role="tab" data-mode-tab="vav" aria-selected="true">VAV Venturi Valve</button>
            <button type="button" class="calc-tab" role="tab" data-mode-tab="cav" aria-selected="false">CAV Constant Volume</button>
          </div>
          <button type="button" class="calc-reset-link" id="ls-reset-btn">Reset Defaults</button>
        </div>

        <div class="screener-workbench" data-mode="${escapeHtml(mode)}">
          <form class="screener-inputs" id="geo-lab-screener-form" novalidate aria-label="Laboratory fume hood and VAV exhaust screening parameters">
            <fieldset class="calc-group">
              <legend class="calc-group-title">01 &middot; Standards &amp; Hood Geometry</legend>
              <div class="screener-field">
                <label for="ls-std">Governing Standard (${dataset.standards.length} Standards)</label>
                <select id="ls-std" name="std">${stdOptions}</select>
              </div>
              <div class="screener-field-row2">
                <div class="screener-field">
                  <label for="ls-width">Hood Width</label>
                  <select id="ls-width" name="width">${widthOptions}</select>
                </div>
                <div class="screener-field">
                  <label for="ls-sash">Working Sash</label>
                  <select id="ls-sash" name="sash">${sashOptions}</select>
                </div>
              </div>
            </fieldset>

            <fieldset class="calc-group">
              <legend class="calc-group-title">02 &middot; Airflow &amp; Face Velocity</legend>
              <div class="screener-field-row2">
                <div class="screener-field">
                  <label for="ls-vel">Face Velocity <span id="ls-vel-fpm" class="mono calc-inline-readout"></span></label>
                  <div class="input-with-unit">
                    <input id="ls-vel" name="vel" type="number" min="0.15" max="0.90" step="0.01" inputmode="decimal" required>
                    <span class="input-unit" aria-hidden="true">m/s</span>
                  </div>
                  <span id="ls-vel-clamp-note" class="screener-clamp-note" role="alert" aria-live="polite" hidden></span>
                </div>
                <div class="screener-field">
                  <label for="ls-hoods">Hood Count</label>
                  <div class="input-with-unit">
                    <input id="ls-hoods" name="hoods" type="number" min="1" max="20" step="1" inputmode="numeric" required>
                    <span class="input-unit" aria-hidden="true">units</span>
                  </div>
                  <span id="ls-hoods-clamp-note" class="screener-clamp-note" role="alert" aria-live="polite" hidden></span>
                </div>
              </div>
            </fieldset>

            <fieldset class="calc-group">
              <legend class="calc-group-title">03 &middot; Duty &amp; VAV Turndown</legend>
              <div class="screener-field">
                <label for="ls-duty">Chemical Duty &amp; Hazard Class</label>
                <select id="ls-duty" name="duty">${dutyOptions}</select>
              </div>
              <div class="screener-field">
                <label for="ls-mode">Airflow Control Strategy</label>
                <select id="ls-mode" name="mode">${controlOptions}</select>
              </div>
              <div class="screener-field">
                <label for="ls-idle">Sash-Closed Idle Share: <strong id="ls-idle-val" class="mono">60%</strong> <span class="calc-field-note">(30% box floor)</span></label>
                <div class="screener-input-row">
                  <input id="ls-idle-range" type="range" min="0" max="80" step="5" value="60" aria-label="Sash-closed idle percentage slider">
                  <div class="input-with-unit input-with-unit-compact">
                    <input id="ls-idle" name="idle" type="number" min="0" max="80" step="5" inputmode="numeric" required>
                    <span class="input-unit" aria-hidden="true">%</span>
                  </div>
                </div>
                <span id="ls-idle-clamp-note" class="screener-clamp-note" role="alert" aria-live="polite" hidden></span>
              </div>
            </fieldset>

            <div class="screener-form-footer">
              <span class="screener-hint">Safe band: 0.30&ndash;0.50 m/s (60&ndash;100 FPM) &middot; Duct: 8&ndash;12 m/s</span>
            </div>
          </form>

          <div class="screener-outputs" id="ls-outputs" aria-live="polite">
            <div class="calc-sheet-head">
              <span class="calc-sheet-title">CALCULATION SHEET &middot; LAB EXHAUST &amp; VAV</span>
              <span class="calc-sheet-basis mono" id="ls-sheet-basis">BASIS: ASHRAE-110 &middot; VAV</span>
            </div>

            <div class="calc-sheet-strip" id="ls-kpi-grid"></div>
            <div class="calc-ledger-wrap" id="ls-spec-summary"></div>
            <div class="calc-gate-list" id="ls-alerts"></div>

            <div class="calc-handoff-bar no-print" id="ls-handoff-shell">
              <div class="calc-handoff-primary">
                <a class="btn btn-primary btn-sm" id="ls-primary-cta" href="#" target="_blank" rel="noopener">Request Lab Hood &amp; VAV Review &rarr;</a>
                <details class="export-dropdown" id="ls-exports">
                  <summary class="btn btn-outline btn-sm">Export Spec &#9662;</summary>
                  <div class="export-dropdown-menu" role="group" aria-label="Export laboratory exhaust screening results">
                    <button type="button" class="popover-item" data-gs-export="markdown">Copy Markdown Brief</button>
                    <button type="button" class="popover-item" data-gs-export="csv">Download CSV Spec</button>
                    <button type="button" class="popover-item" data-gs-export="json">Download JSON Spec</button>
                    <button type="button" class="popover-item" data-gs-export="hash">Copy Shareable Link</button>
                  </div>
                </details>
              </div>
              <div class="calc-handoff-relays" id="ls-handoff"></div>
            </div>
          </div>
        </div>
      </div>
    `;

    const noJsHints = container.querySelectorAll("[data-screener-noscript-notice]");
    noJsHints.forEach((node) => {
      node.hidden = true;
    });

    return mountEl;
  }

  function updateScreenerView(mountEl, result, siteConfig, mode) {
    const {
      state,
      stdObj,
      dutyMeta,
      controlMeta,
      faceVelFpm,
      faceAreaM2,
      perHoodPeakM3h,
      perHoodPeakCfm,
      totalPeakM3h,
      totalPeakCfm,
      isEffectiveVav,
      avgExhaustM3h,
      avgExhaustCfm,
      muaReductionPct,
      potentialVavSavingsPct,
      headerDiversity,
      mainHeaderDesignM3h,
      branchDuct,
      mainDuct,
      pressureOffsetPa,
      pressureCascadeNote,
      alerts,
      stateHash,
      rfqHandoffUrl,
      rooftopScrubberUrl,
      flagshipRfqUrl,
    } = result;

    const velFpmEl = mountEl.querySelector("#ls-vel-fpm");
    if (velFpmEl) {
      velFpmEl.textContent = `(${Math.round(faceVelFpm)} FPM)`;
    }

    const idleValEl = mountEl.querySelector("#ls-idle-val");
    if (idleValEl) {
      idleValEl.textContent = `${state.idlePct}%`;
    }

    const sheetBasisEl = mountEl.querySelector("#ls-sheet-basis");
    if (sheetBasisEl) {
      sheetBasisEl.textContent = `BASIS: ${stdObj.code} · ${state.mode.toUpperCase()} · ${state.hoods}×${state.widthMm}mm`;
    }

    const kpiGrid = mountEl.querySelector("#ls-kpi-grid");
    const specSummary = mountEl.querySelector("#ls-spec-summary");
    const alertsBox = mountEl.querySelector("#ls-alerts");
    const handoffBox = mountEl.querySelector("#ls-handoff");

    if (kpiGrid) {
      const muaDotCls =
        muaReductionPct >= 30 ? "dot-ok" : muaReductionPct > 0 ? "dot-info" : "dot-warn";
      const muaStatusText = isEffectiveVav
        ? `-${Math.round(muaReductionPct)}% MUA (${formatNumber(avgExhaustCfm, 0)} CFM)`
        : state.duty === "perchloric"
        ? `0% turndown (dedicated wash-down)`
        : `0% CAV (VAV saves ~${Math.round(potentialVavSavingsPct)}%)`;

      const mainDuctVal =
        state.duty === "perchloric"
          ? `DN ${branchDuct.nominalDnMm} × ${state.hoods}`
          : `DN ${branchDuct.nominalDnMm} / DN ${mainDuct.nominalDnMm}`;

      const mainDuctSub =
        state.duty === "perchloric"
          ? `${branchDuct.velocityMs.toFixed(1)} m/s dedicated (no manifold)`
          : `${branchDuct.velocityMs.toFixed(1)} / ${mainDuct.velocityMs.toFixed(1)} m/s (${Math.round(
              headerDiversity * 100
            )}% div.)`;

      const shortOffset =
        state.std === "ISO-14644-NP" ? "-15 Pa" : pressureOffsetPa;

      kpiGrid.innerHTML = `
        <div class="calc-metric">
          <span class="calc-metric-label">Total Peak Exhaust</span>
          <strong class="calc-metric-val">${escapeHtml(formatNumber(totalPeakM3h, 0))} m³/h</strong>
          <span class="calc-metric-sub">${escapeHtml(formatNumber(perHoodPeakM3h, 0))} m³/h/hood &middot; ${escapeHtml(
        formatNumber(totalPeakCfm, 0)
      )} CFM</span>
        </div>

        <div class="calc-metric">
          <span class="calc-metric-label">VAV Avg Exhaust</span>
          <strong class="calc-metric-val">${escapeHtml(formatNumber(avgExhaustM3h, 0))} m³/h</strong>
          <span class="calc-metric-sub"><span class="status-dot ${muaDotCls}" aria-hidden="true"></span>${escapeHtml(
        muaStatusText
      )}</span>
        </div>

        <div class="calc-metric">
          <span class="calc-metric-label">Branch / Main Duct</span>
          <strong class="calc-metric-val">${escapeHtml(mainDuctVal)}</strong>
          <span class="calc-metric-sub">${escapeHtml(mainDuctSub)}</span>
        </div>

        <div class="calc-metric">
          <span class="calc-metric-label">Room Pressure Offset</span>
          <strong class="calc-metric-val">${escapeHtml(shortOffset)}</strong>
          <span class="calc-metric-sub">${escapeHtml(
            state.std === "ISO-14644-NP"
              ? "Cascade 0 -> -5 -> -15 Pa"
              : `${dutyMeta.shortLabel} cascade`
          )}</span>
        </div>
      `;
    }

    if (specSummary) {
      let velDot = "dot-ok";
      let velBasis = "PASS — Within 0.30–0.50 m/s laminar containment band";
      if (state.faceVelMs < 0.3) {
        velDot = "dot-danger";
        velBasis = "BREACH — Below 0.30 m/s (60 FPM) cross-draft threshold";
      } else if (state.faceVelMs > 0.6) {
        velDot = "dot-warn";
        velBasis = "ROLLBACK — Exceeds 0.60 m/s (120 FPM) eddy wake threshold";
      } else if (state.faceVelMs > 0.5) {
        velDot = "dot-info";
        velBasis = "ELEVATED — Above 0.50 m/s standard window; review MUA energy";
      }

      const ductLedgerVal =
        state.duty === "perchloric"
          ? `DN ${branchDuct.nominalDnMm} mm × ${state.hoods}`
          : `DN ${branchDuct.nominalDnMm} / DN ${mainDuct.nominalDnMm} mm`;
      const ductLedgerBasis =
        state.duty === "perchloric"
          ? `${branchDuct.velocityMs.toFixed(1)} m/s per dedicated sloped wash-down duct — NEVER manifold`
          : `Branch ${branchDuct.velocityMs.toFixed(1)} m/s · Main ${mainDuct.velocityMs.toFixed(
              1
            )} m/s (${Math.round(headerDiversity * 100)}% diversity, target 8–12 m/s)`;

      const muaLedgerVal = isEffectiveVav
        ? `-${muaReductionPct.toFixed(0)}% MUA (${formatNumber(avgExhaustM3h, 0)} m³/h)`
        : `0% (${controlMeta.shortLabel})`;
      const muaLedgerBasis = isEffectiveVav
        ? `${state.idlePct}% sash-closed idle share at 30% minimum closed-sash box floor`
        : state.duty === "perchloric"
        ? "Constant high-velocity dedicated wash-down; shared VAV turndown prohibited"
        : `Constant volume; switching to VAV Venturi saves ~${Math.round(
            potentialVavSavingsPct
          )}% MUA at ${state.idlePct}% idle`;

      const linerShort =
        state.duty === "acid_hf"
          ? "PP-H / PVDF + Polycarb"
          : state.duty === "perchloric"
          ? "316L / PVC-U Wash-Down"
          : state.duty === "flammable"
          ? "PPs-el Grounded (NFPA 45)"
          : "Virgin PP-H + Laminated";

      specSummary.innerHTML = `
        <table class="calc-ledger" aria-label="Laboratory exhaust engineering specification ledger">
          <thead>
            <tr>
              <th scope="col">Parameter</th>
              <th scope="col" data-num>Calculated Value</th>
              <th scope="col">Engineering Basis</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Per-Hood Peak Exhaust</th>
              <td data-num class="mono">${escapeHtml(formatNumber(perHoodPeakM3h, 0))} m³/h (${escapeHtml(
        formatNumber(perHoodPeakCfm, 0)
      )} CFM)</td>
              <td>Gross aperture ${escapeHtml(faceAreaM2.toFixed(2))} m² (${escapeHtml(
        String(state.widthMm)
      )} × ${escapeHtml(String(state.sashMm))} mm) &times; ${escapeHtml(state.faceVelMs.toFixed(2))} m/s</td>
            </tr>
            <tr>
              <th scope="row">Face Velocity Status</th>
              <td data-num class="mono">${escapeHtml(state.faceVelMs.toFixed(2))} m/s (${escapeHtml(
        String(Math.round(faceVelFpm))
      )} FPM)</td>
              <td><span class="status-dot ${velDot}" aria-hidden="true"></span>${escapeHtml(velBasis)}</td>
            </tr>
            <tr>
              <th scope="row">VAV Diversity &amp; MUA</th>
              <td data-num class="mono">${escapeHtml(muaLedgerVal)}</td>
              <td>${escapeHtml(muaLedgerBasis)}</td>
            </tr>
            <tr>
              <th scope="row">Duct Transport Sizing</th>
              <td data-num class="mono">${escapeHtml(ductLedgerVal)}</td>
              <td>${escapeHtml(ductLedgerBasis)}</td>
            </tr>
            <tr>
              <th scope="row">Room Pressure Cascade</th>
              <td data-num class="mono">${escapeHtml(pressureOffsetPa)}</td>
              <td>${escapeHtml(pressureCascadeNote)}</td>
            </tr>
            <tr>
              <th scope="row">Liner &amp; Sash Spec</th>
              <td data-num class="mono">${escapeHtml(linerShort)}</td>
              <td>${escapeHtml(dutyMeta.linerGuidance)}. ${escapeHtml(dutyMeta.sashGuidance)}.</td>
            </tr>
            <tr>
              <th scope="row">Governing Standard</th>
              <td data-num class="mono">${escapeHtml(stdObj.code)}</td>
              <td>${escapeHtml(stdObj.issuingBody)} &mdash; ${escapeHtml(stdObj.containmentMetric)}. ${escapeHtml(
        stdObj.achRequirement
      )}.</td>
            </tr>
          </tbody>
        </table>
      `;
    }

    if (alertsBox) {
      if (!alerts.length) {
        alertsBox.innerHTML = `
          <div class="calc-gate-row gate-ok">
            <span class="status-dot dot-ok" aria-hidden="true"></span>
            <div><strong>All 5 Laboratory Safety Gates Clear</strong> &mdash; Face velocity (${escapeHtml(
              state.faceVelMs.toFixed(2)
            )} m/s / ${escapeHtml(String(Math.round(faceVelFpm)))} FPM), ${escapeHtml(
          String(state.sashMm)
        )} mm sash, and ${escapeHtml(
          dutyMeta.shortLabel
        )} duty triggered zero perchloric, HF-vs-glass/FRP, velocity, or NFPA 45 flags. Verify As-Installed cross-drafts (&lt; 0.15 m/s).</div>
          </div>
        `;
      } else {
        alertsBox.innerHTML = alerts
          .map((alert) => {
            const rowCls =
              alert.severity === "danger"
                ? "gate-danger"
                : alert.severity === "warn"
                ? "gate-warn"
                : "gate-info";
            const dotCls =
              alert.severity === "danger"
                ? "dot-danger"
                : alert.severity === "warn"
                ? "dot-warn"
                : "dot-info";
            return `
              <div class="calc-gate-row ${rowCls}">
                <span class="status-dot ${dotCls}" aria-hidden="true"></span>
                <div><strong>${escapeHtml(alert.title)}</strong> &mdash; ${escapeHtml(alert.detail)}</div>
              </div>
            `;
          })
          .join("");
      }
    }

    const primaryCta = mountEl.querySelector("#ls-primary-cta");
    if (primaryCta) {
      primaryCta.setAttribute("href", rfqHandoffUrl);
    }

    if (handoffBox) {
      const compactFullLink =
        mode === "compact"
          ? `<a class="relay-link" href="${escapeHtml(
              `${siteConfig.basePath}/standards/#${stateHash}`
            )}">Full 7-Standard Matrix &rarr;</a><span class="relay-sep" aria-hidden="true">&middot;</span>`
          : "";

      const scrubberFlowLabel = formatNumber(
        Math.round(state.duty === "perchloric" ? totalPeakM3h : mainHeaderDesignM3h),
        0
      );

      handoffBox.innerHTML = `
        ${compactFullLink}
        <a class="relay-link" href="${escapeHtml(
          rooftopScrubberUrl
        )}" target="_blank" rel="noopener">Size ${escapeHtml(scrubberFlowLabel)} m³/h Rooftop Scrubber &rarr;</a>
        <span class="relay-sep" aria-hidden="true">&middot;</span>
        <a class="relay-link" href="${escapeHtml(
          flagshipRfqUrl
        )}" target="_blank" rel="noopener">plastic-xc.com &rarr;</a>
      `;
    }
  }

  async function initLabComplianceScreener(siteConfig) {
    const container =
      document.getElementById("geo-lab-screener") ||
      document.getElementById("geo-compliance-screener");
    if (!container) return;

    const dataset = await loadLabStandardsDataset(siteConfig);
    if (!dataset || !dataset.standards.length) return;

    const mode = (container.dataset.screenerMode || "full").toLowerCase();
    const mountEl = renderScreenerShell(container, dataset, mode);

    const stdEl = mountEl.querySelector("#ls-std");
    const widthEl = mountEl.querySelector("#ls-width");
    const sashEl = mountEl.querySelector("#ls-sash");
    const velEl = mountEl.querySelector("#ls-vel");
    const velClampNote = mountEl.querySelector("#ls-vel-clamp-note");
    const hoodsEl = mountEl.querySelector("#ls-hoods");
    const hoodsClampNote = mountEl.querySelector("#ls-hoods-clamp-note");
    const dutyEl = mountEl.querySelector("#ls-duty");
    const modeEl = mountEl.querySelector("#ls-mode");
    const idleRangeEl = mountEl.querySelector("#ls-idle-range");
    const idleNumEl = mountEl.querySelector("#ls-idle");
    const idleClampNote = mountEl.querySelector("#ls-idle-clamp-note");
    const resetBtn = mountEl.querySelector("#ls-reset-btn");
    const modeTabs = Array.from(mountEl.querySelectorAll("[data-mode-tab]"));

    let currentResult = null;

    function syncModeTabs(activeMode) {
      const normalized = normalizeControlMode(activeMode);
      modeTabs.forEach((tab) => {
        const isCurrent = tab.getAttribute("data-mode-tab") === normalized;
        tab.setAttribute("aria-selected", isCurrent ? "true" : "false");
        tab.classList.toggle("is-active", isCurrent);
      });
    }

    function setClampNotice(inputEl, noteEl, msg) {
      if (!noteEl) return;
      if (msg) {
        noteEl.textContent = msg;
        noteEl.hidden = false;
        if (inputEl) {
          inputEl.classList.add("is-clamped");
          inputEl.setAttribute("aria-invalid", "true");
        }
      } else {
        noteEl.textContent = "";
        noteEl.hidden = true;
        if (inputEl) {
          inputEl.classList.remove("is-clamped");
          inputEl.removeAttribute("aria-invalid");
        }
      }
    }

    function clearAllClampNotices() {
      setClampNotice(velEl, velClampNote, "");
      setClampNotice(hoodsEl, hoodsClampNote, "");
      setClampNotice(idleNumEl, idleClampNote, "");
    }

    function evaluateClampNotice(inputEl, noteEl, min, max, unit, decimals, syncInput) {
      if (!inputEl) return;
      const rawStr = String(inputEl.value == null ? "" : inputEl.value).trim();
      if (rawStr === "") {
        if (syncInput) {
          const fallbackVal = decimals > 0 ? Number(min).toFixed(decimals) : String(min);
          inputEl.value = fallbackVal;
          setClampNotice(inputEl, noteEl, `Reset empty input to ${fallbackVal} ${unit} min screening limit`);
        }
        return;
      }
      const rawNum = Number(rawStr);
      if (!Number.isFinite(rawNum)) {
        if (syncInput) {
          const fallbackVal = decimals > 0 ? Number(min).toFixed(decimals) : String(min);
          inputEl.value = fallbackVal;
          setClampNotice(inputEl, noteEl, `Reset invalid input to ${fallbackVal} ${unit}`);
        }
        return;
      }
      if (rawNum > max) {
        const clampedStr = decimals > 0 ? max.toFixed(decimals) : String(max);
        const msg = `Clamped to ${clampedStr} ${unit} max screening limit (entered ${rawStr})`;
        if (syncInput) inputEl.value = clampedStr;
        setClampNotice(inputEl, noteEl, msg);
        announceStatus(msg);
      } else if (rawNum < min) {
        const clampedStr = decimals > 0 ? min.toFixed(decimals) : String(min);
        const msg = `Clamped to ${clampedStr} ${unit} min screening limit (entered ${rawStr})`;
        if (syncInput) inputEl.value = clampedStr;
        setClampNotice(inputEl, noteEl, msg);
        announceStatus(msg);
      } else {
        if (syncInput && decimals > 0) {
          inputEl.value = rawNum.toFixed(decimals);
        } else if (syncInput) {
          inputEl.value = String(Math.round(rawNum));
        }
        // Only clear notice on live typing or valid value commit (not when already synced from out-of-range)
        if (!syncInput) {
          setClampNotice(inputEl, noteEl, "");
        }
      }
    }

    function applyStateToInputs(state) {
      if (stdEl) stdEl.value = state.std;
      if (widthEl) widthEl.value = String(state.widthMm);
      if (sashEl) sashEl.value = String(state.sashMm);
      if (velEl) velEl.value = state.faceVelMs.toFixed(2);
      if (hoodsEl) hoodsEl.value = String(state.hoods);
      if (dutyEl) dutyEl.value = state.duty;
      if (modeEl) modeEl.value = state.mode;
      syncModeTabs(state.mode);
      if (idleRangeEl) idleRangeEl.value = String(state.idlePct);
      if (idleNumEl) idleNumEl.value = String(state.idlePct);
    }

    function readStateFromInputs() {
      return sanitizeScreenerState(
        {
          std: stdEl ? stdEl.value : siteConfig.screenerDefaults.std,
          widthMm: widthEl ? widthEl.value : siteConfig.screenerDefaults.widthMm,
          sashMm: sashEl ? sashEl.value : siteConfig.screenerDefaults.sashMm,
          faceVelMs: velEl ? velEl.value : siteConfig.screenerDefaults.faceVelMs,
          hoods: hoodsEl ? hoodsEl.value : siteConfig.screenerDefaults.hoods,
          duty: dutyEl ? dutyEl.value : siteConfig.screenerDefaults.duty,
          mode: modeEl ? modeEl.value : siteConfig.screenerDefaults.mode,
          idlePct: idleNumEl ? idleNumEl.value : siteConfig.screenerDefaults.idlePct,
        },
        dataset,
        siteConfig.screenerDefaults
      );
    }

    function recompute() {
      const state = readStateFromInputs();
      syncModeTabs(state.mode);
      currentResult = evaluateLabScreening(state, dataset, siteConfig);
      updateScreenerView(mountEl, currentResult, siteConfig, mode);
    }

    modeTabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        const nextMode = tab.getAttribute("data-mode-tab") || "vav";
        if (modeEl) modeEl.value = nextMode;
        syncModeTabs(nextMode);
        recompute();
        announceStatus(`Airflow control mode set to ${nextMode.toUpperCase()}.`);
      });
    });

    const initialHash = parseHashParams(window.location.hash);
    const initialState = sanitizeScreenerState(
      initialHash || siteConfig.screenerDefaults,
      dataset,
      siteConfig.screenerDefaults
    );
    applyStateToInputs(initialState);
    clearAllClampNotices();
    recompute();

    if (initialHash && typeof container.scrollIntoView === "function") {
      try {
        container.scrollIntoView({ behavior: "auto", block: "start" });
      } catch {
        // Ignore scroll errors
      }
    }

    // Inline clamping feedback & change/blur value synchronization
    if (velEl) {
      velEl.addEventListener("input", () =>
        evaluateClampNotice(velEl, velClampNote, 0.15, 0.9, "m/s", 2, false)
      );
      const syncVel = () => {
        evaluateClampNotice(velEl, velClampNote, 0.15, 0.9, "m/s", 2, true);
        recompute();
      };
      velEl.addEventListener("change", syncVel);
      velEl.addEventListener("blur", syncVel);
    }

    if (hoodsEl) {
      hoodsEl.addEventListener("input", () =>
        evaluateClampNotice(hoodsEl, hoodsClampNote, 1, 20, "hoods", 0, false)
      );
      const syncHoods = () => {
        evaluateClampNotice(hoodsEl, hoodsClampNote, 1, 20, "hoods", 0, true);
        recompute();
      };
      hoodsEl.addEventListener("change", syncHoods);
      hoodsEl.addEventListener("blur", syncHoods);
    }

    // Keep idle range slider and numeric box synchronized + clamped
    if (idleRangeEl && idleNumEl) {
      idleRangeEl.addEventListener("input", () => {
        idleNumEl.value = idleRangeEl.value;
        setClampNotice(idleNumEl, idleClampNote, "");
      });
      idleNumEl.addEventListener("input", () => {
        evaluateClampNotice(idleNumEl, idleClampNote, 0, 80, "%", 0, false);
        idleRangeEl.value = String(clampNumber(idleNumEl.value, 0, 80, 60));
      });
      const syncIdle = () => {
        evaluateClampNotice(idleNumEl, idleClampNote, 0, 80, "%", 0, true);
        idleRangeEl.value = String(clampNumber(idleNumEl.value, 0, 80, 60));
        recompute();
      };
      idleNumEl.addEventListener("change", syncIdle);
      idleNumEl.addEventListener("blur", syncIdle);
    }

    const form = mountEl.querySelector("#geo-lab-screener-form");
    if (form) {
      form.addEventListener("input", recompute);
      form.addEventListener("change", recompute);
      form.addEventListener("submit", (evt) => {
        evt.preventDefault();
        if (velEl) evaluateClampNotice(velEl, velClampNote, 0.15, 0.9, "m/s", 2, true);
        if (hoodsEl) evaluateClampNotice(hoodsEl, hoodsClampNote, 1, 20, "hoods", 0, true);
        if (idleNumEl) evaluateClampNotice(idleNumEl, idleClampNote, 0, 80, "%", 0, true);
        recompute();
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        const defaultState = sanitizeScreenerState(
          siteConfig.screenerDefaults,
          dataset,
          siteConfig.screenerDefaults
        );
        applyStateToInputs(defaultState);
        clearAllClampNotices();
        recompute();
        announceStatus("Laboratory exhaust screener inputs reset to defaults.");
      });
    }

    window.addEventListener("hashchange", () => {
      const parsed = parseHashParams(window.location.hash);
      if (!parsed) return;
      const nextState = sanitizeScreenerState(parsed, dataset, siteConfig.screenerDefaults);
      applyStateToInputs(nextState);
      clearAllClampNotices();
      recompute();
      announceStatus("Laboratory exhaust parameters restored from URL hash.");
    });

    const exportsWrap = mountEl.querySelector("#ls-exports");
    if (exportsWrap) {
      exportsWrap.addEventListener("click", async (evt) => {
        const btn = evt.target && evt.target.closest("[data-gs-export]");
        if (!btn || !currentResult) return;

        const kind = btn.getAttribute("data-gs-export");
        const safeStd = currentResult.stdObj.code.toLowerCase().replace(/[^a-z0-9]+/g, "-");
        const safeDuty = currentResult.state.duty.toLowerCase().replace(/[^a-z0-9]+/g, "-");

        if (kind === "markdown") {
          const md = buildMarkdownExport(currentResult, siteConfig);
          const ok = await copyToClipboard(md);
          if (ok) {
            flashButtonFeedback(btn, "Copied Markdown!");
            announceStatus("Copied Markdown laboratory exhaust brief to clipboard.");
          }
        } else if (kind === "csv") {
          const csv = buildCsvExport(currentResult, siteConfig);
          downloadTextFile(
            `lab-exhaust-screening-${safeStd}-${safeDuty}.csv`,
            csv,
            "text/csv;charset=utf-8"
          );
          flashButtonFeedback(btn, "CSV Downloaded");
          announceStatus("Downloaded CSV laboratory exhaust specification.");
        } else if (kind === "json") {
          const json = buildJsonExport(currentResult, siteConfig);
          downloadTextFile(
            `lab-exhaust-screening-${safeStd}-${safeDuty}.json`,
            json,
            "application/json;charset=utf-8"
          );
          flashButtonFeedback(btn, "JSON Downloaded");
          announceStatus("Downloaded JSON laboratory exhaust specification.");
        } else if (kind === "hash") {
          try {
            if (window.history && typeof window.history.replaceState === "function") {
              window.history.replaceState(null, "", `#${currentResult.stateHash}`);
            }
          } catch {
            // Safe ignore on restricted origins
          }
          const ok = await copyToClipboard(currentResult.shareableUrl);
          if (ok) {
            flashButtonFeedback(btn, "Link Copied!");
            announceStatus("Copied shareable specification link to clipboard.");
          }
        }
      });
    }
  }

  // =========================================================================
  // 2. Global Instant Table Filter ([data-table-filter])
  // =========================================================================

  function resolveTargetTable(inputEl) {
    const rawTarget = (inputEl.getAttribute("data-table-filter") || "").trim();
    if (rawTarget) {
      const byId = document.getElementById(rawTarget.replace(/^#/, ""));
      if (byId && byId.tagName === "TABLE") return byId;
      try {
        const bySelector = document.querySelector(rawTarget);
        if (bySelector && bySelector.tagName === "TABLE") return bySelector;
      } catch {
        // Ignore invalid CSS selector
      }
    }
    const scope = inputEl.closest("section, .section, main") || document;
    return scope.querySelector("table");
  }

  function initTableFilters() {
    const inputs = document.querySelectorAll("input[data-table-filter]");
    if (!inputs.length) return;

    inputs.forEach((input) => {
      const table = resolveTargetTable(input);
      if (!table || !table.tBodies || !table.tBodies.length) return;

      const tbody = table.tBodies[0];
      const dataRows = Array.from(tbody.querySelectorAll("tr")).filter(
        (tr) => !tr.classList.contains("table-filter-empty")
      );
      const total = dataRows.length;
      if (!total) return;

      const tableId = table.id || "";
      const escapedId =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(tableId)
          : tableId.replace(/["\\]/g, "\\$&");
      const countEl =
        (tableId && document.querySelector(`[data-table-count="${escapedId}"]`)) ||
        (input.closest(".table-filter-bar") &&
          input.closest(".table-filter-bar").querySelector("[data-table-count]")) ||
        null;

      const colCount =
        (table.tHead &&
          table.tHead.rows &&
          table.tHead.rows[0] &&
          table.tHead.rows[0].cells &&
          table.tHead.rows[0].cells.length) ||
        (dataRows[0] && dataRows[0].cells && dataRows[0].cells.length) ||
        1;

      let emptyRow = tbody.querySelector("tr.table-filter-empty");
      if (!emptyRow) {
        emptyRow = document.createElement("tr");
        emptyRow.className = "table-filter-empty";
        emptyRow.hidden = true;
        const td = document.createElement("td");
        td.colSpan = colCount;
        td.style.textAlign = "center";
        td.style.padding = "1.25rem";
        td.style.color = "var(--ink-muted)";
        td.textContent = "No matching rows found. Clear the filter to view all entries.";
        emptyRow.appendChild(td);
        tbody.appendChild(emptyRow);
      }

      const applyFilter = () => {
        const query = input.value.trim().toLowerCase();
        const tokens = query ? query.split(/\s+/).filter(Boolean) : [];
        let visibleCount = 0;

        dataRows.forEach((row) => {
          if (!tokens.length) {
            row.hidden = false;
            visibleCount += 1;
            return;
          }
          const haystack = `${row.getAttribute("data-search") || ""} ${
            row.textContent || ""
          }`.toLowerCase();
          const matched = tokens.every((tok) => haystack.includes(tok));
          row.hidden = !matched;
          if (matched) visibleCount += 1;
        });

        emptyRow.hidden = visibleCount > 0;
        if (countEl) {
          countEl.textContent =
            visibleCount === total
              ? `Showing all ${total} entries`
              : `Showing ${visibleCount} of ${total} entries`;
        }
      };

      input.addEventListener("input", applyFilter);
      input.addEventListener("search", applyFilter);
      input.addEventListener("keydown", (evt) => {
        if (evt.key === "Escape" && input.value) {
          input.value = "";
          applyFilter();
        }
      });

      applyFilter();
    });
  }

  // =========================================================================
  // 3. One-Click Citation Copy ([data-copy-citation])
  // =========================================================================

  function getPageCitationMeta(btn, siteConfig) {
    const h1 = document.querySelector("main h1, article h1, h1");
    const rawTitle =
      btn.getAttribute("data-citation-title") ||
      (h1 && h1.textContent.trim()) ||
      siteConfig.pageTitle ||
      document.title ||
      siteConfig.siteName;

    const url =
      btn.getAttribute("data-citation-url") ||
      siteConfig.pageUrl ||
      (window.location.href ? window.location.href.split("#")[0].split("?")[0] : "");

    const timeEl = document.querySelector("time[datetime]");
    const dateStr =
      btn.getAttribute("data-citation-date") ||
      (timeEl && timeEl.getAttribute("datetime")) ||
      siteConfig.lastUpdated ||
      new Date().toISOString().slice(0, 10);

    const parsedDate = new Date(dateStr);
    const validDate = !Number.isNaN(parsedDate.getTime());
    const year = validDate
      ? String(parsedDate.getUTCFullYear())
      : String(new Date().getUTCFullYear());
    const monthYear = validDate ? `${MONTH_NAMES[parsedDate.getUTCMonth()]} ${year}` : year;

    const org = siteConfig.publisher.parentOrganization || "XICHENG EP LTD";
    const division = siteConfig.publisher.name || "XICHENG LAB — XICHENG EP LTD";
    const siteName = siteConfig.siteName || "Laboratory Exhaust Compliance Hub";
    const version = siteConfig.version || "1.0.0";
    const license = siteConfig.license || "CC-BY-4.0";

    const slugSource =
      rawTitle
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 32) || "lab_reference";

    return {
      title: rawTitle.replace(/\s+/g, " ").trim(),
      url,
      dateStr,
      year,
      monthYear,
      org,
      division,
      siteName,
      version,
      license,
      bibtexKey: `xicheng_lab_${year}_${slugSource}`,
    };
  }

  function formatCitation(format, meta) {
    switch (format) {
      case "apa":
        return `${meta.org} (${meta.division}). (${meta.year}). ${meta.title} [Technical Reference]. ${meta.siteName}. ${meta.url}`;
      case "ieee":
        return `${meta.org}, "${meta.title}," ${meta.siteName}, ver. ${meta.version}, ${meta.monthYear}. [Online]. Available: ${meta.url}`;
      case "bibtex":
        return [
          `@misc{${meta.bibtexKey},`,
          `  author       = {{${meta.org}}},`,
          `  title        = {{${meta.title}}},`,
          `  howpublished = {${meta.siteName}},`,
          `  year         = {${meta.year}},`,
          `  note         = {Version ${meta.version}, updated ${meta.dateStr}, License: ${meta.license}},`,
          `  url          = {${meta.url}}`,
          `}`,
        ].join("\n");
      case "markdown":
      case "md":
        return `[${meta.title} — ${meta.siteName}](${meta.url})`;
      case "url":
        return meta.url;
      default:
        return `${meta.title} — ${meta.org} (${meta.url})`;
    }
  }

  function initCitationButtons(siteConfig) {
    const buttons = document.querySelectorAll("[data-copy-citation]");
    if (!buttons.length) return;

    buttons.forEach((btn) => {
      btn.addEventListener("click", async () => {
        const format = (btn.getAttribute("data-copy-citation") || "apa").trim().toLowerCase();
        const explicitText = btn.getAttribute("data-citation-text");
        const meta = getPageCitationMeta(btn, siteConfig);
        const text = explicitText || formatCitation(format, meta);

        const ok = await copyToClipboard(text);
        if (ok) {
          const labelMap = {
            apa: "Copied APA!",
            ieee: "Copied IEEE!",
            bibtex: "Copied BibTeX!",
            markdown: "Copied MD!",
            md: "Copied MD!",
            url: "Copied URL!",
          };
          flashButtonFeedback(btn, labelMap[format] || "Copied!");
          announceStatus(`Copied ${format.toUpperCase()} citation to clipboard.`);
        }

        const preview = document.querySelector("[data-citation-preview]");
        if (preview) {
          preview.textContent = text;
        }
      });
    });
  }

  // =========================================================================
  // 4. Accessible FAQ Search & Category Filter (/faq/)
  // =========================================================================

  function initFaqFilter() {
    const faqItems = Array.from(document.querySelectorAll(".faq-item, [data-faq-item]"));
    if (!faqItems.length) return;

    const searchInput =
      document.getElementById("faq-search-input") ||
      document.querySelector("input[data-faq-search]");

    const categoryButtons = Array.from(
      document.querySelectorAll("button[data-faq-category], a[data-faq-category]")
    ).filter((el) => !el.classList.contains("faq-item"));

    const countEl =
      document.getElementById("faq-result-count") ||
      document.querySelector("[data-faq-count]");

    const toggleAllBtn = document.querySelector("[data-faq-toggle-all]");

    const listContainer =
      document.getElementById("faq-list") ||
      document.querySelector(".faq-list") ||
      faqItems[0].parentElement;

    let emptyEl =
      document.getElementById("faq-empty-state") ||
      document.querySelector("[data-faq-empty]");

    if (!emptyEl && listContainer) {
      emptyEl = document.createElement("div");
      emptyEl.id = "faq-empty-state";
      emptyEl.className = "callout callout-info";
      emptyEl.hidden = true;
      emptyEl.innerHTML = `
        <span class="callout-title">No Matching Laboratory FAQs</span>
        <p style="margin-bottom: 0.6rem;">No FAQ entries matched your current search and category filter.</p>
        <button type="button" class="btn btn-sm" data-faq-reset>Reset FAQ Filters</button>
      `;
      listContainer.insertAdjacentElement("afterend", emptyEl);
    }

    let activeCategory = "all";
    const total = faqItems.length;

    function syncCategoryButtons() {
      categoryButtons.forEach((btn) => {
        const cat = (btn.getAttribute("data-faq-category") || "all").trim().toLowerCase();
        const isSelected = cat === activeCategory;
        btn.setAttribute("aria-pressed", isSelected ? "true" : "false");
        btn.classList.toggle("is-active", isSelected);
      });
    }

    function applyFaqFilter() {
      const query = searchInput ? searchInput.value.trim().toLowerCase() : "";
      const tokens = query ? query.split(/\s+/).filter(Boolean) : [];
      let visible = 0;

      faqItems.forEach((item) => {
        const itemCat = (
          item.getAttribute("data-faq-category") ||
          item.getAttribute("data-category") ||
          ""
        )
          .trim()
          .toLowerCase();

        const catOk =
          activeCategory === "all" || activeCategory === "" || itemCat === activeCategory;

        const haystack = `${item.getAttribute("data-search-text") || ""} ${
          item.getAttribute("data-faq-search") || ""
        } ${item.textContent || ""}`.toLowerCase();
        const queryOk = !tokens.length || tokens.every((tok) => haystack.includes(tok));

        const show = catOk && queryOk;
        item.hidden = !show;
        if (show) {
          visible += 1;
          if (tokens.length) {
            if (item.tagName === "DETAILS") item.open = true;
            const nestedDetails = item.querySelector("details");
            if (nestedDetails) nestedDetails.open = true;
          }
        }
      });

      if (countEl) {
        countEl.textContent =
          visible === total
            ? `Showing all ${total} technical FAQs`
            : `Showing ${visible} of ${total} technical FAQs`;
      }

      if (emptyEl) {
        emptyEl.hidden = visible > 0;
      }
    }

    if (searchInput) {
      searchInput.addEventListener("input", applyFaqFilter);
      searchInput.addEventListener("search", applyFaqFilter);
      searchInput.addEventListener("keydown", (evt) => {
        if (evt.key === "Escape" && searchInput.value) {
          searchInput.value = "";
          applyFaqFilter();
        }
      });
    }

    categoryButtons.forEach((btn) => {
      btn.addEventListener("click", (evt) => {
        if (btn.tagName === "A") evt.preventDefault();
        activeCategory =
          (btn.getAttribute("data-faq-category") || "all").trim().toLowerCase() || "all";
        syncCategoryButtons();
        applyFaqFilter();
      });
    });

    if (emptyEl) {
      emptyEl.addEventListener("click", (evt) => {
        if (!evt.target.closest("[data-faq-reset]")) return;
        activeCategory = "all";
        if (searchInput) searchInput.value = "";
        syncCategoryButtons();
        applyFaqFilter();
        if (searchInput) searchInput.focus();
      });
    }

    if (toggleAllBtn) {
      let expanded = false;
      toggleAllBtn.addEventListener("click", () => {
        expanded = !expanded;
        faqItems.forEach((item) => {
          if (item.hidden) return;
          if (item.tagName === "DETAILS") item.open = expanded;
          item.querySelectorAll("details").forEach((d) => {
            d.open = expanded;
          });
        });
        toggleAllBtn.textContent = expanded ? "Collapse All" : "Expand All";
        toggleAllBtn.setAttribute("aria-expanded", expanded ? "true" : "false");
      });
    }

    syncCategoryButtons();
    applyFaqFilter();
  }

  // =========================================================================
  // 5. Print Helper ([data-print-page]) & Click-Outside Popover Dismissal
  // =========================================================================

  function initPrintButtons() {
    const btns = document.querySelectorAll("[data-print-page]");
    btns.forEach((btn) => {
      btn.addEventListener("click", () => {
        try {
          window.print();
        } catch {
          // Ignore print errors
        }
      });
    });
  }

  function initPopoverDismiss() {
    if (typeof document.addEventListener !== "function") return;
    document.addEventListener("click", (evt) => {
      const popovers = document.querySelectorAll(
        "details.cite-popover[open], details.export-dropdown[open], details.mobile-nav-details[open]"
      );
      popovers.forEach((d) => {
        if (evt.target && typeof d.contains === "function" && !d.contains(evt.target)) {
          d.open = false;
        }
      });
    });
    document.addEventListener("keydown", (evt) => {
      if (evt.key !== "Escape") return;
      const popovers = document.querySelectorAll(
        "details.cite-popover[open], details.export-dropdown[open], details.mobile-nav-details[open]"
      );
      popovers.forEach((d) => {
        d.open = false;
      });
    });
  }

  function initTocScrollSpy() {
    const tocLinks = Array.from(document.querySelectorAll(".toc-nav a[href^='#']"));
    if (!tocLinks.length || typeof IntersectionObserver !== "function") return;

    const map = new Map();
    tocLinks.forEach((link) => {
      const id = (link.getAttribute("href") || "").slice(1);
      if (!id) return;
      const heading = document.getElementById(id);
      if (heading) map.set(heading, link);
    });
    if (!map.size) return;

    const setActive = (activeLink) => {
      tocLinks.forEach((l) => l.classList.toggle("is-active", l === activeLink));
    };
    setActive(tocLinks[0]);

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length) {
          const link = map.get(visible[0].target);
          if (link) setActive(link);
        }
      },
      { rootMargin: "-84px 0px -65% 0px", threshold: 0 }
    );

    map.forEach((_, heading) => observer.observe(heading));
  }

  // =========================================================================
  // Bootstrap
  // =========================================================================

  function bootstrap() {
    const siteConfig = getSiteConfig();

    try {
      initTableFilters();
    } catch {
      // Fail silently on non-standard pages
    }

    try {
      initCitationButtons(siteConfig);
    } catch {
      // Fail silently
    }

    try {
      initFaqFilter();
    } catch {
      // Fail silently
    }

    try {
      initPrintButtons();
    } catch {
      // Fail silently
    }

    try {
      initPopoverDismiss();
    } catch {
      // Fail silently
    }

    try {
      initTocScrollSpy();
    } catch {
      // Fail silently
    }

    try {
      initLabComplianceScreener(siteConfig);
    } catch {
      // Fail silently — static HTML fallback table remains 100% readable
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootstrap, { once: true });
  } else {
    bootstrap();
  }
})();
