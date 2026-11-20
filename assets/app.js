/* Federal Funding Newsboard: a hash-routed single page app.
   Data: data/board.json and data/um-policies.json (written by the refresh script).
   All data text is inserted with DOM text nodes (see util.js), never innerHTML. */
(function () {
  "use strict";

  var U = window.U, el = U.el, str = U.str, arr = U.arr;

  /* ---------- constants ---------- */

  var SECTION_ORDER = ["priorities", "whitehouse", "uniform-guidance", "agency-notices", "others"];
  var FEDERAL_SECTIONS = ["priorities", "whitehouse", "uniform-guidance", "agency-notices"];
  var SECTION_FALLBACK = {
    "priorities": { title: "Agency Funding Priorities", short: "Agency priorities" },
    "whitehouse": { title: "White House Communications", short: "White House" },
    "uniform-guidance": { title: "Uniform Guidance", short: "Uniform Guidance" },
    "agency-notices": { title: "Primary Federal Agency Policy Statements and Notices", short: "Agency notices" },
    "others": { title: "What Others Are Saying", short: "What others say" }
  };
  var AGENCY_NAMES = {
    NIH: "National Institutes of Health",
    NSF: "National Science Foundation",
    DOE: "Department of Energy",
    DOD: "Department of Defense",
    USDA: "Department of Agriculture",
    OMB: "Office of Management and Budget",
    EOP: "White House (Executive Office of the President)"
  };
  var AGENCY_SHORT = { EOP: "White House" };
  var KIND_LABELS = {
    "notice": "Notice",
    "rule": "Final rule",
    "proposed-rule": "Proposed rule",
    "executive-order": "Executive order",
    "memorandum": "Memo",
    "funding-opportunity": "Funding opportunity",
    "strategic-plan": "Strategic plan",
    "guidance": "Guidance",
    "news": "News",
    "commentary": "Commentary",
    "amendment": "Amendment"
  };
  var FLAG_LABELS = {
    "abstract-missing": "No abstract from source",
    "no-abstract": "No abstract from source",
    "close-date-placeholder": "Closing date not given",
    "date-uncertain": "Date may not be exact",
    "no-ai": "This publisher asks not to be summarised by AI",
    "carried-forward": "Kept from the last update (source could not be reached this time)",
    "no_abstract": "No abstract from source",
    "no-date": "Source gave no date",
    "date-estimated": "Date estimated",
    "date-from-retrieval": "Date is when we found it",
    "truncated": "Text was shortened",
    "stale": "Source not updated recently",
    "source-failed": "Source could not be checked this time",
    "paywalled": "Full text may need a login",
    "pdf": "Links to a PDF"
  };
  /* Display names only, for when the server's provider list is not available.
     Model ids always come from the server (GET /api/status providers, POST /api/models). */
  var PROVIDER_NAMES = { anthropic: "Anthropic Claude", openai: "OpenAI", gemini: "Google Gemini" };
  var DAY = 24 * 60 * 60 * 1000;
  var ORED_URL = "https://olemiss.edu/ored/";

  var K = {
    lastVisit: "ored.lastVisit",
    pins: "ored.pins",
    focus: "ored.focus",
    key: "ored.apiKey",          // old single Claude key (migrated to keys.anthropic)
    model: "ored.model",         // old single model (migrated to models.anthropic)
    keys: "ored.apiKeys",        // { providerId: key }
    models: "ored.models",       // { providerId: modelId | "" for provider default }
    provider: "ored.provider",
    auto: "ored.autoWeekly",
    autoTry: "ored.autoLastTry",
    tickerPaused: "ored.tickerPaused"
  };

  /* ---------- state ---------- */

  var S = {
    board: null,
    loadError: null,
    policies: [],
    policiesNote: "",
    byId: {},
    index: null,
    baseline: null,     // visitor's previous visit (Date) or null on first visit
    filters: {},        // per section
    server: null,       // result of RefreshClient.status()
    refreshing: false,
    refreshResult: null,
    refreshError: null,
    feedOk: null,
    firstRender: true
  };

  /* ---------- data helpers ---------- */

  function sections() {
    var list = arr(S.board && S.board.sections).filter(function (s) { return s && s.id; });
    var byId = {};
    list.forEach(function (s) { byId[s.id] = s; });
    return SECTION_ORDER.map(function (id) {
      var s = byId[id] || {};
      return { id: id, title: str(s.title) || SECTION_FALLBACK[id].title, blurb: str(s.blurb), short: SECTION_FALLBACK[id].short };
    });
  }
  function sectionById(id) { return sections().filter(function (s) { return s.id === id; })[0] || null; }

  function items() { return arr(S.board && S.board.items); }
  function itemsIn(sectionId) { return items().filter(function (i) { return i.section === sectionId; }); }

  function itemDate(it) { return U.parseDate(it.published) || U.parseDate(it.firstSeen) || U.parseDate(it.retrievedAt); }
  function byNewest(a, b) {
    var da = itemDate(a), db = itemDate(b);
    return (db ? db.getTime() : 0) - (da ? da.getTime() : 0);
  }
  function generatedAt() { return U.parseDate(S.board && S.board.generatedAt); }

  /* "This week" goes by the source's publish date when there is one, because on a
     board's first run every item has the same firstSeen. */
  function inThisWeek(it) {
    var ref = generatedAt() || new Date();
    var cut = ref.getTime() - 7 * DAY;
    var pub = U.parseDate(it.published);
    if (pub) return pub.getTime() >= cut - DAY;
    var fs = U.parseDate(it.firstSeen);
    return !!(fs && fs.getTime() >= cut);
  }

  /* Policy changes lead the front page ahead of funding calls and commentary. */
  /* Editorial weight for the front page: policy kinds first (in this order), then funding calls,
     then anything unknown, and press releases/commentary only when nothing else is new. */
  var KIND_WEIGHT = { "rule": 0, "proposed-rule": 1, "executive-order": 2, "memorandum": 3, "notice": 4, "guidance": 5,
    "strategic-plan": 6, "amendment": 6, "funding-opportunity": 7, "news": 9, "commentary": 10 };
  function leadText(it) { return str(it.summary && it.summary.text).length >= 80 || str(it.abstract).length >= 80; }
  function kindWeight(it) { return it.kind in KIND_WEIGHT ? KIND_WEIGHT[it.kind] : 8; }
  /* broad group for the side list: 0 policy, 1 funding, 2 other, 3 news/commentary */
  function kindGroup(it) { var w = kindWeight(it); return w <= 6 ? 0 : w === 7 ? 1 : w === 8 ? 2 : 3; }
  /* editorial weight first, then real text, then the visitor's focus, then newest */
  function editorialSort(a, b) {
    return (kindWeight(a) - kindWeight(b))
      || ((leadText(a) ? 0 : 1) - (leadText(b) ? 0 : 1))
      || ((matchesFocus(a) ? 0 : 1) - (matchesFocus(b) ? 0 : 1))
      || byNewest(a, b);
  }

  var TOPIC_WORDS = { ai: "AI", dei: "DEI", cui: "CUI", irb: "IRB", nih: "NIH", nsf: "NSF", fa: "F&A", coi: "COI", us: "US" };
  function topicLabel(t) {
    var words = String(t).replace(/[-_]+/g, " ").trim().split(/\s+/).map(function (w) { return TOPIC_WORDS[w.toLowerCase()] || w; });
    var out = words.join(" ");
    if (out === "budget appropriations") out = "budget and appropriations";
    return out.charAt(0).toUpperCase() + out.slice(1);
  }

  /* "New" means first seen after this visitor's last visit (or this week on a first visit). */
  function isNew(it) {
    var fs = U.parseDate(it.firstSeen);
    if (S.baseline) return !!(fs && fs.getTime() > S.baseline.getTime());
    return inThisWeek(it);
  }

  function anySummaries() {
    if (S._anySum === undefined || S._anySumFor !== S.board) {
      S._anySumFor = S.board;
      S._anySum = items().some(function (i) { return i.summary && str(i.summary.text); });
    }
    return S._anySum;
  }
  function agencyLabel(code) { return code ? (AGENCY_SHORT[code] || code) : null; }
  function kindLabel(k) { return KIND_LABELS[k] || (k ? humanize(k) : null); }
  function humanize(s) {
    var t = String(s).replace(/[-_]+/g, " ").trim();
    return t.charAt(0).toUpperCase() + t.slice(1);
  }
  function flagLabel(f) { return FLAG_LABELS[f] || humanize(f); }

  /* ---------- visitor preferences ---------- */

  /* "My focus" became the For me choices (assets/reading.js). A strong match there is what
     the full board marks "Matches your focus". */
  function hasFocus() { return window.Reading.hasChoices(); }
  function matchesFocus(it) { return hasFocus() && window.Reading.strength(it) === "strong"; }

  function getPins() { return arr(U.store.get(K.pins, [])).filter(function (p) { return p && p.id; }); }
  function isPinned(id) { return getPins().some(function (p) { return p.id === id; }); }
  function togglePin(it) {
    var pins = getPins();
    var i = pins.findIndex(function (p) { return p.id === it.id; });
    if (i >= 0) pins.splice(i, 1);
    else pins.push(snapshot(it));
    U.store.set(K.pins, pins);
    updatePinCount();
    return i < 0;
  }
  function snapshot(it) {
    var src = it.source || {};
    return {
      id: it.id, title: str(it.title), url: str(it.url) || str(src.url), published: str(it.published),
      retrievedAt: str(it.retrievedAt), agency: it.agency || null, kind: str(it.kind),
      sourceName: str(src.name), section: str(it.section), pinnedAt: new Date().toISOString()
    };
  }
  function updatePinCount() {
    var n = getPins().length;
    var c = document.getElementById("pin-count");
    if (c) c.textContent = n ? "(" + n + ")" : "";
    var f = document.getElementById("fig-pins");
    if (f) f.textContent = String(n);
  }

  /* ---- AI provider, keys and models (all per provider, in this browser only) ---- */

  function migrateKeys() {
    var old = U.store.get(K.key, null);
    if (typeof old === "string" && old) {
      var keys = U.store.get(K.keys, {}) || {};
      if (!keys.anthropic) { keys.anthropic = old; U.store.set(K.keys, keys); }
      if (!U.store.get(K.provider, null)) U.store.set(K.provider, "anthropic");
    }
    U.store.remove(K.key);
    var oldModel = U.store.get(K.model, null);
    if (typeof oldModel === "string" && oldModel) {
      var models = U.store.get(K.models, {}) || {};
      if (!("anthropic" in models)) { models.anthropic = oldModel; U.store.set(K.models, models); }
    }
    U.store.remove(K.model);
  }

  function providerList() { return (S.server && S.server.providers) || null; }
  function providerInfo(id) { return (providerList() || []).filter(function (p) { return p.id === id; })[0] || null; }
  function providerLabel(id) {
    var p = providerInfo(id);
    return p ? p.label : (PROVIDER_NAMES[id] || (id ? String(id) : "an AI provider"));
  }
  function getProvider() {
    var list = providerList();
    var saved = U.store.get(K.provider, null);
    if (list) {
      if (list.some(function (p) { return p.id === saved; })) return saved;
      var d = S.server && S.server.defaultProvider;
      if (list.some(function (p) { return p.id === d; })) return d;
      return list[0].id;
    }
    return "anthropic"; // an older server without a provider list only knows Claude
  }
  function getKey(provider) {
    var keys = U.store.get(K.keys, {}) || {};
    var k = keys[provider || getProvider()];
    return typeof k === "string" ? k : "";
  }
  function setKey(provider, key) {
    var keys = U.store.get(K.keys, {}) || {};
    if (key) keys[provider] = key; else delete keys[provider];
    U.store.set(K.keys, keys);
  }
  /* "" means the provider's default model */
  function getModel(provider) {
    var models = U.store.get(K.models, {}) || {};
    var m = models[provider || getProvider()];
    return typeof m === "string" ? m : "";
  }
  function setModel(provider, model) {
    var models = U.store.get(K.models, {}) || {};
    models[provider] = model || "";
    U.store.set(K.models, models);
  }

  /* What the next update will use, in words: { provider, model, source } or null */
  function nextAiPlan() {
    if (!S.server || !S.server.server) return null;
    var p = getProvider();
    var info = providerInfo(p);
    if (getKey(p)) return { provider: p, model: getModel(p) || (info && info.defaultModel) || null, source: "browser" };
    var env = S.server.envKeys || {};
    var d = S.server.defaultProvider;
    var serverP = d && env[d] ? d : Object.keys(env).filter(function (k) { return env[k] === true; })[0] || null;
    if (!serverP && S.server.envKey === true && !providerList()) serverP = "anthropic"; // older server
    if (!serverP) return null;
    var si = providerInfo(serverP);
    return { provider: serverP, model: (si && si.defaultModel) || null, source: "server" };
  }
  function planWords(plan) {
    var chosen = getProvider();
    var noKeyHere = providerList() && !getKey(chosen) ? "No " + providerLabel(chosen) + " key is saved in this browser, so " : "";
    if (!plan) return "No AI summaries — official text only." + (providerList() ? " Save a key under “AI summaries” to add them." : "");
    var what = providerLabel(plan.provider) + (plan.model ? " (" + plan.model + ")" : "");
    if (plan.source === "browser") return what + ", using the key saved in this browser.";
    return (noKeyHere ? noKeyHere + "the update uses " : "") + what + " with the key set on the update server.";
  }

  /* "AI summary — written by OpenAI (gpt-x) — check the source" */
  function aiLabel(summary) {
    var who = summary && (summary.provider || summary.generatedBy)
      ? " — written by " + (summary.provider ? providerLabel(summary.provider) : "AI") + (summary.generatedBy ? " (" + str(summary.generatedBy) + ")" : "")
      : "";
    return "AI summary" + who + " — check the source";
  }
  function autoOn() { return U.store.get(K.auto, true) !== false; }
  function maskKey(k) { return k ? "•••• •••• " + k.slice(-4) : ""; }

  /* ---------- loading ---------- */

  async function loadBoard() {
    try {
      var res = await fetch("data/board.json", { cache: "no-store" });
      if (!res.ok) throw new Error("status " + res.status);
      var b = await res.json();
      if (!b || typeof b !== "object") throw new Error("not an object");
      b.items = arr(b.items).filter(function (i) { return i && typeof i === "object" && i.id && str(i.title); });
      S.board = b;
      S.loadError = null;
      S.byId = {};
      b.items.forEach(function (i) { S.byId[i.id] = i; });
    } catch (e) {
      S.loadError = e;
      if (!S.board) S.board = null;
    }
    try {
      var pr = await fetch("data/um-policies.json", { cache: "no-store" });
      if (pr.ok) {
        var pj = await pr.json();
        S.policies = arr(pj && pj.policies).filter(function (p) { return p && str(p.title); });
        S.policiesNote = str(pj && pj.note);
      }
    } catch (e) { /* policies are optional */ }
    S.index = window.BoardSearch.buildIndex(items(), S.policies);
  }

  function setBaseline() {
    var saved = U.session.get("ored.baseline");
    if (saved !== null) {
      S.baseline = saved ? U.parseDate(saved) : null;
    } else {
      var prev = U.store.get(K.lastVisit, null);
      S.baseline = typeof prev === "string" ? U.parseDate(prev) : null;
      U.session.set("ored.baseline", typeof prev === "string" ? prev : "");
    }
    U.store.set(K.lastVisit, new Date().toISOString());
  }

  /* ---------- masthead stamp ---------- */

  function renderStamp() {
    var stamp = document.getElementById("stamp");
    if (!stamp) return;
    stamp.textContent = "";
    var g = generatedAt();
    if (!g) {
      stamp.textContent = S.loadError ? "Board data could not be loaded" : "Not updated yet";
      return;
    }
    var next = new Date(g.getTime() + 7 * DAY);
    U.append(stamp, ["Last updated ", el("time", { datetime: g.toISOString(), text: U.fmtDate(g) }),
      el("span", { class: "stamp__next" }, " · next scheduled check ", el("time", { datetime: next.toISOString(), text: U.fmtDate(next) }))]);
  }

  /* ---------- ticker ("last updated" scroll) ---------- */

  var reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)");

  function tickerEntries() {
    var out = [];
    var seen = {};
    var cl = arr(S.board && S.board.changelog).slice().sort(function (a, b) { return str(b.at).localeCompare(str(a.at)); })[0];
    if (cl) {
      var added = typeof cl.added === "number" ? cl.added : null;
      var dropped = typeof cl.dropped === "number" ? cl.dropped : null;
      if (added !== null) {
        var when = U.fmtDate(cl.at) ? " on " + U.fmtDate(cl.at) : "";
        var msg = added > 0 ? "Latest check" + when + ": " + U.plural(added, "new item") : "Latest check" + when + ": no new items";
        if (dropped) msg += ", " + dropped + " aged off";
        out.push({ text: msg, href: null });
      }
      arr(cl.headlines).slice(0, 6).forEach(function (h) {
        var t = typeof h === "string" ? h : str(h && h.title);
        if (!t || seen[t]) return;
        seen[t] = 1;
        var item = h && h.id ? S.byId[h.id] : items().filter(function (i) { return i.title === t; })[0] || null;
        out.push({ text: t, href: item ? "#/section/" + item.section : U.safeUrl(h && h.url), ext: !item, tag: item ? agencyLabel(item.agency) : null, date: item ? U.fmtDate(item.published) : null });
      });
    }
    items().slice().sort(byNewest).slice(0, 10).forEach(function (it) {
      if (seen[it.title]) return;
      seen[it.title] = 1;
      out.push({ text: str(it.title), href: "#/section/" + it.section, tag: agencyLabel(it.agency) || str(it.source && it.source.name), date: U.fmtDate(it.published) });
    });
    return out;
  }

  function buildTickerRun(entries, hiddenCopy) {
    var ul = el("ul", { class: "ticker__run" });
    if (hiddenCopy) ul.setAttribute("aria-hidden", "true");
    entries.forEach(function (e) {
      var label = [];
      if (e.tag) label.push(el("span", { class: "ticker__tag", text: e.tag }));
      label.push(e.text);
      if (e.date) label.push(el("span", { class: "ticker__date", text: " · " + e.date }));
      var node;
      if (e.href && e.ext) node = U.extLink(e.href, label, "ticker__link");
      else if (e.href) node = el("a", { href: e.href, class: "ticker__link" }, label);
      else node = el("span", { class: "ticker__text" }, label);
      if (hiddenCopy && node.tagName === "A") node.setAttribute("tabindex", "-1");
      ul.appendChild(el("li", null, node));
    });
    return ul;
  }

  var TICKER_PX_PER_SEC = 20;   // calm reading pace; raise to speed the scroll up
  var tickerObserver = null;

  function renderTicker() {
    var box = document.getElementById("ticker");
    var track = document.getElementById("ticker-track");
    var btn = document.getElementById("ticker-btn");
    var entries = tickerEntries();
    if (!entries.length) { box.hidden = true; return; }
    box.hidden = false;
    track.textContent = "";
    var still = reducedMotion && reducedMotion.matches;
    track.appendChild(buildTickerRun(entries, false));
    box.classList.toggle("ticker--static", !!still);
    btn.hidden = !!still;
    if (!still) {
      track.appendChild(buildTickerRun(entries, true));
      // Speed is set in pixels per second so the scroll reads at the same calm pace
      // however many headlines there are. The run measures 0 wide while the ticker
      // is hidden (Brief view) or before fonts load, so re-measure whenever its
      // size changes instead of trusting a single early measurement.
      var run = track.firstChild;
      var setSpeed = function () {
        var w = run.getBoundingClientRect().width;
        if (w > 0) track.style.setProperty("--ticker-duration", Math.round(w / TICKER_PX_PER_SEC) + "s");
      };
      if (tickerObserver) tickerObserver.disconnect();
      if (typeof ResizeObserver === "function") {
        tickerObserver = new ResizeObserver(setSpeed);
        tickerObserver.observe(run);
      }
      requestAnimationFrame(setSpeed);
      setTickerPaused(U.store.get(K.tickerPaused, false) === true);
    }
  }

  function setTickerPaused(p) {
    var box = document.getElementById("ticker");
    var btn = document.getElementById("ticker-btn");
    box.classList.toggle("is-paused", p);
    btn.textContent = p ? "Play" : "Pause";
    btn.setAttribute("aria-label", p ? "Play the headline scroll" : "Pause the headline scroll");
  }

  /* ---------- shared pieces ---------- */

  function pageHead(title, lead) {
    var wrap = el("div", { class: "page-head" });
    wrap.appendChild(el("h1", { id: "page-title", tabindex: "-1", text: title }));
    if (lead) wrap.appendChild(typeof lead === "string" ? el("p", { class: "page-head__lead", text: lead }) : lead);
    return wrap;
  }

  function loadErrorBlock() {
    return el("div", { class: "notice notice--error", role: "alert" },
      el("p", null, el("strong", { text: "The board data could not be loaded." }),
        " The file data/board.json is missing or could not be read. If you run the board on your computer, start it with serve.py and run a refresh from ",
        el("a", { href: "#/settings", text: "Keep it current" }), "."),
      el("p", null, el("button", { type: "button", class: "btn btn--secondary", onclick: function () { boot(true); }, text: "Try again" })));
  }

  function emptyLine(text) { return el("p", { class: "empty", text: text }); }

  function markers(it) {
    var m = [];
    if (isNew(it)) m.push(el("span", { class: "marker marker--new", text: "New" }));
    if (matchesFocus(it)) m.push(el("span", { class: "marker marker--focus", text: "Matches your focus" }));
    return m;
  }

  function agencyTag(it) {
    var code = it.agency;
    if (code) return el("span", { class: "agency", title: AGENCY_NAMES[code] || code }, el("span", { "aria-hidden": "true", text: agencyLabel(code) }), U.srOnly(AGENCY_NAMES[code] || code));
    var name = str(it.source && it.source.name).split(" \u2014 ")[0].split(" - ")[0];
    return name ? el("span", { class: "agency agency--source", title: str(it.source && it.source.name), text: name }) : null;
  }

  function pinButton(it, compact) {
    var pressed = isPinned(it.id);
    var btn = el("button", { type: "button", class: "pin" + (compact ? " pin--compact" : ""), "aria-pressed": pressed ? "true" : "false" });
    function paint(p) {
      btn.setAttribute("aria-pressed", p ? "true" : "false");
      btn.textContent = "";
      U.append(btn, [el("span", { class: "pin__box", "aria-hidden": "true" }), p ? "Pinned to briefing" : "Pin to briefing"]);
      btn.setAttribute("aria-label", (p ? "Pinned to briefing: " : "Pin to briefing: ") + str(it.title));
    }
    paint(pressed);
    btn.addEventListener("click", function () { paint(togglePin(it)); });
    return btn;
  }

  function sourceLink(it) {
    var href = U.safeUrl(it.url) || U.safeUrl(it.source && it.source.url);
    var name = str(it.source && it.source.name) || "the source";
    if (!href) return el("span", { class: "src-missing", text: "No link from source" });
    return el("a", { class: "src-link", href: href, target: "_blank", rel: "noopener noreferrer" },
      "Read it at " + name, el("span", { "aria-hidden": "true", text: " ↗" }), U.srOnly(" (opens in a new tab)"));
  }

  /* ---------- item card ---------- */

  var cardSeq = 0;
  function itemCard(it, opts) {
    opts = opts || {};
    var id = "card-" + (++cardSeq);
    var card = el("article", { class: "card" + (isNew(it) ? " card--new" : ""), "aria-labelledby": id + "-t" });

    var top = el("div", { class: "card__top" }, window.Reading.actionTag(it), agencyTag(it), window.Reading.seriesHint(it),
      kindLabel(it.kind) ? el("span", { class: "card__kind", text: kindLabel(it.kind) }) : null, markers(it));
    card.appendChild(top);

    var H = opts.headingLevel || "h3";
    var titleEl = el(H, { class: "card__title", id: id + "-t" });
    if (opts.stems) titleEl.appendChild(window.BoardSearch.highlight(it.title, opts.stems));
    else titleEl.textContent = str(it.title);
    card.appendChild(titleEl);

    var pub = U.fmtDate(it.published);
    card.appendChild(el("p", { class: "card__date" }, pub ? ["Published ", el("time", { datetime: U.isoDay(it.published), text: pub })] : "No publish date from source"));

    var s = it.summary;
    if (s && str(s.text)) {
      var ai = el("div", { class: "ai-box" },
        el("p", { class: "ai-box__label" }, el("span", { class: "ai-box__mark", "aria-hidden": "true", text: "AI" }), aiLabel(s)));
      var p = el("p", { class: "ai-box__text" });
      if (opts.stems) p.appendChild(window.BoardSearch.highlight(s.text, opts.stems)); else p.textContent = str(s.text);
      ai.appendChild(p);
      if (str(s.why)) ai.appendChild(el("p", { class: "ai-box__why" }, el("strong", { text: "Why it matters: " }), str(s.why)));
      card.appendChild(ai);
    } else if (str(it.abstract)) {
      var abs = str(it.abstract).trim();
      var absId = id + "-a";
      var para = el("p", { class: "card__abstract", id: absId });
      if (opts.stems) para.appendChild(window.BoardSearch.highlight(abs, opts.stems)); else para.textContent = abs;
      var wrap = el("div", { class: "card__abs-wrap" }, el("p", { class: "card__abs-label", text: "From the source" }), para);
      if (abs.length > 260) {
        para.classList.add("is-clamped");
        var more = el("button", { type: "button", class: "linkbtn", "aria-expanded": "false", "aria-controls": absId, text: "Show full text" });
        more.addEventListener("click", function () {
          var open = more.getAttribute("aria-expanded") === "true";
          more.setAttribute("aria-expanded", open ? "false" : "true");
          more.textContent = open ? "Show full text" : "Show less";
          para.classList.toggle("is-clamped", open);
        });
        wrap.appendChild(more);
      }
      card.appendChild(wrap);
    }

    var topics = arr(it.topics).filter(function (t) { return typeof t === "string" && t; });
    if (topics.length) {
      card.appendChild(el("ul", { class: "topics", "aria-label": "Topics" },
        topics.slice(0, 6).map(function (t) { return el("li", { text: topicLabel(t) }); })));
    }

    if (opts.matched && opts.matched.length) {
      card.appendChild(el("p", { class: "card__matched", text: "Matched: " + opts.matched.join(", ") }));
    }

    var foot = el("div", { class: "card__foot" }, sourceLink(it));
    var meta = [];
    var ret = U.fmtDate(it.retrievedAt);
    meta.push(ret ? "Retrieved " + ret : "Retrieval date unknown");
    arr(it.flags).forEach(function (f) {
      if (typeof f !== "string" || !f) return;
      /* "no-ai" only explains something when other items do have AI summaries */
      if (f === "no-ai" && !anySummaries()) return;
      meta.push(flagLabel(f));
    });
    foot.appendChild(el("p", { class: "card__meta", text: meta.join(" · ") }));
    foot.appendChild(pinButton(it));
    card.appendChild(foot);
    return card;
  }

  function secondStory(it) {
    var s = it.summary && str(it.summary.text) ? str(it.summary.text) : str(it.abstract);
    var isAi = !!(it.summary && str(it.summary.text));
    return el("article", { class: "lead__second", "aria-labelledby": "second-story-t" },
      el("div", { class: "card__top" }, agencyTag(it), kindLabel(it.kind) ? el("span", { class: "card__kind", text: kindLabel(it.kind) }) : null, markers(it)),
      el("h3", { class: "lead__second-title", id: "second-story-t", text: str(it.title) }),
      U.fmtDate(it.published) ? el("p", { class: "card__date", text: "Published " + U.fmtDate(it.published) }) : null,
      s ? el("p", { class: "lead__second-text" }, isAi ? el("strong", { text: aiLabel(it.summary) + ": " }) : null, s) : null,
      el("div", { class: "card__foot" }, sourceLink(it), pinButton(it)));
  }

  /* A compact headline row for the front page panels. */
  function headlineRow(it) {
    var href = U.safeUrl(it.url) || U.safeUrl(it.source && it.source.url);
    var title = href
      ? el("a", { href: href, target: "_blank", rel: "noopener noreferrer", class: "hl__title" }, str(it.title), U.srOnly(" (opens in a new tab)"))
      : el("span", { class: "hl__title", text: str(it.title) });
    var meta = [];
    var pub = U.fmtDate(it.published);
    if (pub) meta.push(pub);
    if (kindLabel(it.kind)) meta.push(kindLabel(it.kind));
    return el("li", { class: "hl" },
      el("div", { class: "hl__top" }, agencyTag(it), markers(it)),
      title,
      el("p", { class: "hl__meta", text: meta.join(" · ") }));
  }

  /* ---------- views ---------- */

  function viewFront() {
    var root = el("div", { class: "front" });
    var all = items();
    var newCount = all.filter(isNew).length;
    var sc = sourceCounts();
    var failed = sc.failed;

    root.appendChild(pageHead("What changed this week",
      "Federal research funding news, rules and notices in one place, with links to the source and to matching UM policy."));

    /* one divided strip of figures */
    var strip = el("dl", { class: "figures" });
    function fig(label, value, note, id) {
      strip.appendChild(el("div", { class: "figures__cell" },
        el("dt", { text: label }), el("dd", { class: "num" }, el("span", { id: id || null, text: String(value) }), note ? el("span", { class: "figures__note", text: note }) : null)));
    }
    fig(S.baseline ? "New since your last visit" : "New this week", newCount,
      S.baseline ? "since " + U.fmtDate(S.baseline) : "first visit on this device");
    fig("Items on the board", all.length);
    fig("Live feeds reached", sc.live ? sc.reached + " of " + sc.live : "—",
      [failed ? failed + " could not be reached" : null, sc.linkOnly ? U.plural(sc.linkOnly, "link-only page") : null].filter(Boolean).join(" · ") || null);
    fig("Pinned to your briefing", getPins().length, null, "fig-pins");
    root.appendChild(strip);

    if (failed) {
      root.appendChild(el("p", { class: "notice notice--warn" },
        U.plural(failed, "live feed") + " could not be reached in the last update, so some news may be missing. ",
        el("a", { href: "#/settings#health", text: "See source health" }), "."));
    }

    /* focus block */
    if (hasFocus()) {
      var mine = all.filter(matchesFocus).sort(byNewest).slice(0, 6);
      var fsec = el("section", { class: "block focus-block", "aria-labelledby": "focus-h" },
        el("div", { class: "block__head" }, el("h2", { id: "focus-h", text: "Strong matches for you" }),
          el("a", { href: "#/me", class: "block__more", text: "See your full list" })));
      if (mine.length) fsec.appendChild(el("ul", { class: "hl-list hl-list--cols" }, mine.map(headlineRow)));
      else fsec.appendChild(emptyLine("Nothing on the board is a strong match for your choices right now."));
      root.appendChild(fsec);
    }

    /* lead: new this week */
    var week = all.filter(inThisWeek).sort(byNewest);
    var leadSec = el("section", { class: "block lead", "aria-labelledby": "lead-h" });
    leadSec.appendChild(el("div", { class: "block__head" }, el("h2", { id: "lead-h", text: "New this week" }),
      el("p", { class: "block__count", text: week.length ? U.plural(week.length, "item") : "" })));
    var leadPool = week.length ? week : all.slice().sort(byNewest);
    if (!week.length && all.length) leadSec.appendChild(emptyLine("Nothing new came in this week. These are the most recent items."));
    if (leadPool.length) {
      leadPool = leadPool.slice().sort(editorialSort);
      var lead = leadPool[0];
      var leadStory = el("article", { class: "lead__story", "aria-labelledby": "lead-story-t" },
        el("div", { class: "card__top" }, agencyTag(lead), kindLabel(lead.kind) ? el("span", { class: "card__kind", text: kindLabel(lead.kind) }) : null, markers(lead)),
        el("h3", { class: "lead__title", id: "lead-story-t", text: str(lead.title) }),
        U.fmtDate(lead.published) ? el("p", { class: "card__date", text: "Published " + U.fmtDate(lead.published) }) : null);
      var ls = lead.summary;
      if (ls && str(ls.text)) {
        leadStory.appendChild(el("div", { class: "ai-box" },
          el("p", { class: "ai-box__label" }, el("span", { class: "ai-box__mark", "aria-hidden": "true", text: "AI" }), aiLabel(ls)),
          el("p", { class: "ai-box__text", text: str(ls.text) }),
          str(ls.why) ? el("p", { class: "ai-box__why" }, el("strong", { text: "Why it matters: " }), str(ls.why)) : null));
      } else if (str(lead.abstract)) {
        leadStory.appendChild(el("p", { class: "lead__abstract", text: str(lead.abstract) }));
      }
      leadStory.appendChild(el("div", { class: "card__foot" }, sourceLink(lead),
        el("p", { class: "card__meta", text: U.fmtDate(lead.retrievedAt) ? "Retrieved " + U.fmtDate(lead.retrievedAt) : "" }),
        pinButton(lead)));
      /* the side list takes turns across sections so one busy source cannot fill it */
      /* The second story is chosen the same way: the next item by editorial weight,
         preferring another section when one of the same weight exists. */
      var others = leadPool.slice(1);
      var second = others.length ? (others.filter(function (i) { return kindWeight(i) === kindWeight(others[0]) && i.section !== lead.section; })[0] || others[0]) : null;
      var pool = others.filter(function (i) { return i !== second; });
      /* the side list takes turns across sections (each in editorial order) so one busy source
         cannot fill it, then policy kinds are put ahead of funding calls and news */
      var bySec = {};
      pool.forEach(function (i) { (bySec[i.section] = bySec[i.section] || []).push(i); });
      var rest = [];
      for (var round = 0; rest.length < 5 && round < 10; round++) {
        SECTION_ORDER.forEach(function (sid) { if (rest.length < 5 && bySec[sid] && bySec[sid][round]) rest.push(bySec[sid][round]); });
      }
      rest = rest.map(function (i, n) { return { i: i, n: n }; })
        .sort(function (a, b) { return (kindGroup(a.i) - kindGroup(b.i)) || (a.n - b.n); })
        .map(function (x) { return x.i; });
      var leadCol = el("div", { class: "lead__col" }, leadStory, second ? secondStory(second) : null);
      leadSec.appendChild(el("div", { class: "lead__grid" }, leadCol,
        rest.length ? el("ul", { class: "hl-list lead__list", "aria-label": "More new headlines" }, rest.map(headlineRow)) : null));
    } else {
      leadSec.appendChild(emptyLine("The board has no items yet. Once the weekly check runs, new items appear here."));
    }
    root.appendChild(leadSec);

    /* sections gallery */
    var gal = el("section", { class: "gallery", "aria-labelledby": "gal-h" },
      el("h2", { class: "gallery__h", id: "gal-h", text: "The five sections" }));
    var grid = el("div", { class: "gallery__grid" });
    sections().forEach(function (sec) {
      var list = itemsIn(sec.id).sort(byNewest);
      if (hasFocus()) list = list.filter(matchesFocus).concat(list.filter(function (i) { return !matchesFocus(i); }));
      var nNew = list.filter(isNew).length;
      var panel = el("section", { class: "panel panel--" + sec.id, "aria-labelledby": "p-" + sec.id });
      var head = el("div", { class: "panel__head" },
        el("h3", { class: "panel__title", id: "p-" + sec.id }, el("a", { href: "#/section/" + sec.id, text: sec.title })),
        el("p", { class: "panel__count" }, U.plural(list.length, "item"),
          nNew ? el("span", { class: "marker marker--new", text: nNew + " new" }) : null));
      panel.appendChild(head);
      if (sec.blurb) panel.appendChild(el("p", { class: "panel__blurb", text: sec.blurb }));
      var wide = { "priorities": 1, "agency-notices": 1, "others": 1 };
      var cap = wide[sec.id] ? 6 : 4;
      var cols = sec.id === "others" ? " hl-list--cols hl-list--cols3" : (wide[sec.id] ? " hl-list--cols" : "");
      if (list.length) panel.appendChild(el("ul", { class: "hl-list" + cols }, list.slice(0, cap).map(headlineRow)));
      else if (sec.id === "others") {
        var statics = arr(S.board && S.board.sourceStatus).filter(function (s) { return s && s.section === "others"; });
        panel.appendChild(emptyLine(statics.length ? "No headlines collected. " + U.plural(statics.length, "group") + " to read directly on the section page." : "No headlines collected yet."));
      } else panel.appendChild(emptyLine("No items in this section yet."));
      panel.appendChild(el("p", { class: "panel__more" }, el("a", { href: "#/section/" + sec.id }, "See all in " + sec.short, U.srOnly(" (" + U.plural(list.length, "item") + ")"))));
      grid.appendChild(panel);
    });
    gal.appendChild(grid);
    root.appendChild(gal);

    return root;
  }

  /* --- section view --- */

  function othersSayingBox(sectionId) {
    var d = S.board && S.board.digest && S.board.digest[sectionId];
    if (d && str(d.text)) {
      var box = el("aside", { class: "others-box others-box--ai", "aria-labelledby": "ob-h" },
        el("h2", { id: "ob-h", class: "others-box__h", text: "What others are saying" }),
        el("p", { class: "ai-box__label" }, el("span", { class: "ai-box__mark", "aria-hidden": "true", text: "AI" }),
          "AI-written synthesis — check the sources below"),
        el("p", { class: "others-box__text", text: str(d.text) }));
      var based = arr(d.basedOn).map(function (id) { return S.byId[id]; }).filter(Boolean);
      if (based.length) {
        box.appendChild(el("p", { class: "others-box__sub", text: "Based on:" }));
        box.appendChild(el("ul", { class: "others-box__list" }, based.map(function (it) {
          return el("li", null, U.extLink(it.url || (it.source && it.source.url), str(it.title)),
            el("span", { class: "muted", text: " — " + (str(it.source && it.source.name) || agencyLabel(it.agency) || "") }));
        })));
      }
      var when = U.fmtDate(d.generatedAt);
      if (when || d.generatedBy || d.provider) box.appendChild(el("p", { class: "others-box__meta", text: "Written" + (when ? " " + when : "") +
        (d.provider || d.generatedBy ? " by " + (d.provider ? providerLabel(d.provider) : "AI") + (d.generatedBy ? " (" + str(d.generatedBy) + ")" : "") : "") }));
      return box;
    }
    var related = items().filter(function (i) { return i.section === "others" && arr(i.relatesTo).indexOf(sectionId) !== -1; }).sort(byNewest).slice(0, 4);
    if (!related.length) return null;
    return el("aside", { class: "others-box", "aria-labelledby": "ob-h" },
      el("h2", { id: "ob-h", class: "others-box__h", text: "What others are saying" }),
      el("p", { class: "others-box__sub", text: "Latest from research administration groups on this topic." }),
      el("ul", { class: "hl-list hl-list--cols" }, related.map(headlineRow)),
      el("p", { class: "panel__more" }, el("a", { href: "#/section/others", text: "See all in What others say" })));
  }

  function timelineBlock() {
    var tl = arr(S.board && S.board.timeline).filter(function (t) { return t && str(t.title); })
      .slice().sort(function (a, b) { return str(b.date).localeCompare(str(a.date)); });
    if (!tl.length) return null;
    return el("section", { class: "block timeline-block", "aria-labelledby": "tl-h" },
      el("div", { class: "block__head" }, el("h2", { id: "tl-h", text: "Ten years of the Uniform Guidance" }),
        el("p", { class: "block__count", text: "Newest first" })),
      el("p", { class: "block__lead", text: "Key changes to 2 CFR 200, the federal rules for managing grants. Each entry links to the official record." }),
      el("ol", { class: "timeline", reversed: true }, tl.map(function (t) {
        var d = U.fmtDate(t.date);
        return el("li", { class: "timeline__item" },
          el("p", { class: "timeline__date" }, d ? el("time", { datetime: U.isoDay(t.date), text: d }) : "Date unknown",
            kindLabel(t.kind) ? el("span", { class: "card__kind", text: kindLabel(t.kind) }) : null),
          el("h3", { class: "timeline__title" }, U.extLink(t.url, str(t.title))),
          str(t.note) ? el("p", { class: "timeline__note", text: str(t.note) }) : null);
      })));
  }

  function staticSourceCards(sectionId) {
    var statics = arr(S.board && S.board.sourceStatus).filter(function (s) { return s && s.section === sectionId && s.type === "static"; });
    if (!statics.length) return null;
    var others = sectionId === "others";
    return el("section", { class: "block", "aria-labelledby": "static-h" },
      el("div", { class: "block__head" }, el("h2", { id: "static-h", text: others ? "Read these groups directly" : "Also check these pages" })),
      el("p", { class: "block__lead", text: others ? "These groups do not offer a feed we can collect, so we link to their pages instead." : "These pages have no feed the board can read, so check them yourself." }),
      el("ul", { class: "visit-grid" }, statics.map(function (s) {
        return el("li", { class: "visit" },
          el("h3", { class: "visit__name", text: str(s.name) }),
          str(s.note) ? el("p", { class: "visit__note", text: str(s.note) }) : null,
          U.safeUrl(s.homepage) ? el("a", { class: "src-link", href: U.safeUrl(s.homepage), target: "_blank", rel: "noopener noreferrer" },
            "Visit " + str(s.name), el("span", { "aria-hidden": "true", text: " ↗" }), U.srOnly(" (opens in a new tab)")) : el("p", { class: "muted", text: "No link on file" }));
      })));
  }

  function viewSection(id) {
    var sec = sectionById(id);
    if (!sec) return viewNotFound();
    var root = el("div", { class: "section-view" });
    root.appendChild(pageHead(sec.title, sec.blurb || null));

    if (FEDERAL_SECTIONS.indexOf(id) !== -1) {
      var ob = othersSayingBox(id);
      if (ob) root.appendChild(ob);
    }

    var all = itemsIn(id);
    var f = S.filters[id] || (S.filters[id] = { agency: "", topic: "", kind: "", role: "", area: "", text: "", sort: "new" });
    /* "Who it's for" and "Research area" filters, only when this board has been scored */
    var tx = window.Reading.taxonomy();
    var scored = all.some(function (i) { return window.Reading.fitOf(i); });
    var FIT_MIN = 0.5;

    var agencies = uniq(all.map(function (i) { return i.agency; }).filter(Boolean));
    var topics = uniq([].concat.apply([], all.map(function (i) { return arr(i.topics); }))).filter(function (t) { return typeof t === "string"; }).sort(function (a, b) { return topicLabel(a).localeCompare(topicLabel(b)); });
    var kinds = uniq(all.map(function (i) { return i.kind; }).filter(Boolean));

    var results = el("div", { class: "card-grid", id: "results" });
    var count = el("p", { class: "filter-count", role: "status", "aria-live": "polite" });

    function select(name, label, options, value, allLabel) {
      var sid = "f-" + name;
      var s = el("select", { id: sid, name: name });
      s.appendChild(el("option", { value: "", text: allLabel }));
      options.forEach(function (o) {
        var opt = el("option", { value: o.value, text: o.label });
        if (o.value === value) opt.selected = true;
        s.appendChild(opt);
      });
      s.addEventListener("change", function () { f[name] = s.value; paint(); });
      return el("div", { class: "field" }, el("label", { for: sid, text: label }), s);
    }

    var form = el("form", { class: "filters", "aria-label": "Filter this section", onsubmit: function (e) { e.preventDefault(); } });
    var textId = "f-text";
    var textIn = el("input", { type: "search", id: textId, value: f.text, autocomplete: "off" });
    textIn.addEventListener("input", function () { f.text = textIn.value; paint(); });
    form.appendChild(el("div", { class: "field field--grow" }, el("label", { for: textId, text: "Filter by words" }), textIn));
    if (agencies.length > 1) form.appendChild(select("agency", "Agency", agencies.map(function (a) { return { value: a, label: agencyLabel(a) }; }), f.agency, "All agencies"));
    if (topics.length) form.appendChild(select("topic", "Topic", topics.map(function (t) { return { value: t, label: topicLabel(t) }; }), f.topic, "All topics"));
    if (kinds.length > 1) form.appendChild(select("kind", "Type", kinds.map(function (k) { return { value: k, label: kindLabel(k) }; }), f.kind, "All types"));
    if (scored && tx.roles.length) form.appendChild(select("role", "Who it's for", tx.roles.map(function (r) { return { value: r.id, label: str(r.label) || r.id }; }), f.role, "Everyone"));
    if (scored && tx.areas.length) form.appendChild(select("area", "Research area", tx.areas.map(function (a) { return { value: a.id, label: str(a.label) || a.id }; }), f.area, "All areas"));
    var sortSel = el("select", { id: "f-sort" },
      el("option", { value: "new", text: "Newest first" }), el("option", { value: "old", text: "Oldest first" }));
    sortSel.value = f.sort;
    sortSel.addEventListener("change", function () { f.sort = sortSel.value; paint(); });
    form.appendChild(el("div", { class: "field" }, el("label", { for: "f-sort", text: "Sort" }), sortSel));
    var reset = el("button", { type: "button", class: "btn btn--secondary", text: "Clear filters" });
    reset.addEventListener("click", function () {
      f.agency = f.topic = f.kind = f.role = f.area = f.text = ""; f.sort = "new";
      form.querySelectorAll("select").forEach(function (s) { s.value = s.id === "f-sort" ? "new" : ""; });
      textIn.value = "";
      paint();
      textIn.focus();
    });
    form.appendChild(el("div", { class: "field field--btn" }, reset));

    var listSec = el("section", { class: "block", "aria-labelledby": "items-h" },
      el("div", { class: "block__head" }, el("h2", { id: "items-h", text: id === "others" ? "Latest commentary" : "All items" }), count));
    if (all.length) listSec.appendChild(form);
    listSec.appendChild(results);

    function paint() {
      var q = f.text.trim().toLowerCase();
      var shown = all.filter(function (i) {
        if (f.agency && i.agency !== f.agency) return false;
        if (f.topic && arr(i.topics).indexOf(f.topic) === -1) return false;
        if (f.kind && i.kind !== f.kind) return false;
        var fit = window.Reading.fitOf(i);
        if (f.role && !(fit && fit.roles && (+fit.roles[f.role] || 0) >= FIT_MIN)) return false;
        if (f.area && !(fit && fit.areas && Math.max(+fit.areas[f.area] || 0, +fit.areas["all-fields"] || 0) >= FIT_MIN)) return false;
        if (q) {
          var hay = [i.title, i.abstract, i.summary && i.summary.text, arr(i.topics).join(" "), i.source && i.source.name, i.agency].join(" ").toLowerCase();
          if (q.split(/\s+/).some(function (w) { return hay.indexOf(w) === -1; })) return false;
        }
        return true;
      }).sort(byNewest);
      if (f.sort === "old") shown.reverse();
      if (hasFocus() && f.sort === "new") shown = shown.filter(matchesFocus).concat(shown.filter(function (i) { return !matchesFocus(i); }));
      results.textContent = "";
      count.textContent = all.length ? (shown.length === all.length ? U.plural(all.length, "item") : "Showing " + shown.length + " of " + all.length) : "";
      if (!all.length) {
        results.appendChild(emptyLine(id === "others" ? "No commentary headlines were collected in the last update." : "No items in this section yet. The weekly check may not have found anything, or a source failed. See source health on Keep it current."));
      } else if (!shown.length) {
        results.appendChild(emptyLine("Nothing matches these filters. Try clearing one."));
      } else {
        shown.forEach(function (i) { results.appendChild(itemCard(i)); });
      }
    }
    paint();
    root.appendChild(listSec);

    if (id === "uniform-guidance") { var tl = timelineBlock(); if (tl) root.appendChild(tl); }
    var st = staticSourceCards(id); if (st) root.appendChild(st);
    return root;
  }

  function uniq(a) { return a.filter(function (v, i) { return a.indexOf(v) === i; }); }

  /* --- ask the board --- */

  var EXAMPLES = [
    "What changed with indirect costs (F&A)?",
    "Do I need a new NIH biosketch?",
    "Can I use AI to help write a grant?",
    "What are the rules for human subjects research?",
    "Uniform Guidance changes for subawards"
  ];

  function viewAsk(query) {
    var root = el("div", { class: "ask" });
    root.appendChild(pageHead("Ask the board",
      "Type a question in your own words. This search runs only in your browser: nothing you type is sent anywhere, and no AI is used."));

    var input = el("input", { type: "search", id: "ask-q", name: "q", autocomplete: "off", value: query || "" });
    var form = el("form", { class: "ask__form", role: "search" },
      el("label", { for: "ask-q", class: "ask__label", text: "Your question" }),
      el("div", { class: "ask__row" }, input, el("button", { type: "submit", class: "btn btn--primary", text: "Search the board" })));
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var q = input.value.trim();
      location.hash = "#/ask" + (q ? "?q=" + encodeURIComponent(q) : "");
    });
    root.appendChild(form);

    root.appendChild(el("div", { class: "examples" },
      el("p", { class: "examples__label", id: "ex-label", text: "Try one of these:" }),
      el("ul", { class: "examples__list", "aria-labelledby": "ex-label" }, EXAMPLES.map(function (q) {
        return el("li", null, el("button", { type: "button", class: "chip-btn", text: q, onclick: function () { location.hash = "#/ask?q=" + encodeURIComponent(q); } }));
      }))));

    var out = el("div", { class: "ask__results", "aria-live": "polite" });
    root.appendChild(out);
    if (!query) return root;

    var r = window.BoardSearch.search(S.index || window.BoardSearch.buildIndex([], []), query);
    if (r.concepts.length) {
      out.appendChild(el("p", { class: "ask__looked" }, "We looked for: ",
        r.concepts.map(function (c, i) { return [i ? ", " : "", el("strong", { text: c.label })]; })));
    }

    var boardSec = el("section", { class: "block ask__board", "aria-labelledby": "ask-board-h" },
      el("div", { class: "block__head" }, el("h2", { id: "ask-board-h", text: "From the board" }),
        el("p", { class: "block__count", text: U.plural(r.items.length, "match", "matches") })));
    if (r.items.length) {
      var grid = el("div", { class: "card-grid" });
      r.items.slice(0, 8).forEach(function (m) { grid.appendChild(itemCard(m.ref, { stems: m.stems, matched: m.matched })); });
      boardSec.appendChild(grid);
      if (r.items.length > 8) boardSec.appendChild(el("p", { class: "muted", text: "Showing the 8 best of " + r.items.length + " matches. Add a word to narrow it down." }));
    } else {
      boardSec.appendChild(el("div", { class: "empty-help" },
        el("p", { text: r.concepts.length ? "Nothing on the board matched that question." : "Add a few words about what you need, like an agency or a topic." }),
        el("p", null, "Try fewer or simpler words, or ask the people who know: ",
          U.extLink(ORED_URL, "contact ORED staff"), ". They can answer questions this board cannot.")));
    }

    var polSec = el("section", { class: "block ask__policy", "aria-labelledby": "ask-pol-h" },
      el("div", { class: "block__head" }, el("h2", { id: "ask-pol-h", text: "University of Mississippi policy" }),
        el("p", { class: "block__count", text: U.plural(r.policies.length, "match", "matches") })));
    if (!S.policies.length) {
      polSec.appendChild(emptyLine("The UM policy list could not be loaded."));
    } else if (r.policies.length) {
      polSec.appendChild(el("ul", { class: "policy-list" }, r.policies.slice(0, 6).map(function (m) {
        var p = m.ref;
        var t = el("span"); t.appendChild(window.BoardSearch.highlight(p.title, m.stems));
        var d = el("p", { class: "policy__desc" }); d.appendChild(window.BoardSearch.highlight(p.description, m.stems));
        return el("li", { class: "policy" },
          el("h3", { class: "policy__title" }, U.safeUrl(p.url) ? el("a", { href: U.safeUrl(p.url), target: "_blank", rel: "noopener noreferrer" }, t, U.srOnly(" (opens in a new tab)")) : t),
          str(p.office) ? el("p", { class: "policy__office", text: str(p.office) }) : null,
          str(p.description) ? d : null,
          el("p", { class: "card__matched", text: "Matched: " + m.matched.join(", ") }));
      })));
    } else {
      polSec.appendChild(el("p", { class: "empty" }, "No UM policy matched. ", U.extLink(ORED_URL, "ORED staff"), " can point you to the right office."));
    }
    /* Wide screens: board results and UM policy side by side. Narrow screens: UM policy
       comes first when its matches are as strong as the board's, so it is not buried. */
    var topItem = r.items.length ? r.items[0].score : 0;
    var topPol = r.policies.length ? r.policies[0].score : 0;
    var policyFirst = topPol > 0 && (topPol >= topItem * 0.8 || !r.items.length);
    out.appendChild(el("div", { class: "ask__cols" + (policyFirst ? " ask__cols--policy-first" : "") }, boardSec, polSec));
    return root;
  }

  /* --- my focus --- */

  /* --- my briefing --- */

  function briefingRows() {
    return getPins().map(function (p) {
      var live = S.byId[p.id];
      return live ? Object.assign(snapshot(live), { pinnedAt: p.pinnedAt, live: true }) : Object.assign({}, p, { live: false });
    });
  }

  function briefingText(rows) {
    var lines = ["My briefing — Federal Funding Newsboard (unofficial prototype)",
      "Made " + U.fmtDate(new Date()) + ". Verify everything against the linked source.", ""];
    rows.forEach(function (r, i) {
      lines.push((i + 1) + ". " + r.title);
      var meta = [agencyLabel(r.agency) || r.sourceName, kindLabel(r.kind), r.published ? "Published " + U.fmtDate(r.published) : null].filter(Boolean);
      if (meta.length) lines.push("   " + meta.join(" · "));
      if (U.safeUrl(r.url)) lines.push("   Source: " + U.safeUrl(r.url));
      if (U.fmtDate(r.retrievedAt)) lines.push("   Retrieved " + U.fmtDate(r.retrievedAt));
      lines.push("");
    });
    return lines.join("\n");
  }

  function viewBriefing() {
    var root = el("div", { class: "briefing" });
    var rows = briefingRows();
    root.appendChild(pageHead("My briefing",
      "The items you pinned, ready to copy into an email or print. Pins are kept in this browser only."));
    var status = el("p", { class: "save-stamp", role: "status", "aria-live": "polite" });

    if (!rows.length) {
      root.appendChild(el("div", { class: "empty-help" },
        el("p", { text: "You have not pinned anything yet." }),
        el("p", null, "Use “Pin to briefing” on any item, on the ", el("a", { href: "#/", text: "front page" }), " or in a section.")));
      return root;
    }

    var copyBtn = el("button", { type: "button", class: "btn btn--primary", text: "Copy as text" });
    copyBtn.addEventListener("click", function () {
      var text = briefingText(briefingRows());
      copyText(text).then(function (ok) {
        status.textContent = ok ? "Copied " + U.plural(briefingRows().length, "item") + " to your clipboard." : "Could not copy. Select the text in the box below and copy it yourself.";
        if (!ok) { fallback.hidden = false; fallback.value = text; fallback.focus(); fallback.select(); }
      });
    });
    var printBtn = el("button", { type: "button", class: "btn btn--secondary", text: "Print", onclick: function () { window.print(); } });
    var clearBtn = el("button", { type: "button", class: "btn btn--danger", text: "Remove all pins" });
    clearBtn.addEventListener("click", function () {
      if (!window.confirm("Remove all " + getPins().length + " pinned items from your briefing?")) return;
      U.store.set(K.pins, []);
      updatePinCount();
      route();
    });
    var fallback = el("textarea", { class: "copy-fallback", rows: "8", "aria-label": "Briefing text to copy", readonly: true });
    fallback.hidden = true;

    root.appendChild(el("div", { class: "briefing__actions no-print" }, copyBtn, printBtn, clearBtn, status));
    root.appendChild(fallback);
    root.appendChild(el("p", { class: "print-only print-note", text: "Printed " + U.fmtDate(new Date()) + " from the Federal Funding Newsboard, an unofficial prototype. Verify everything against the linked source." }));

    root.appendChild(el("ol", { class: "brief-list" }, rows.map(function (r) {
      var meta = [agencyLabel(r.agency) || r.sourceName, kindLabel(r.kind), r.published ? "Published " + U.fmtDate(r.published) : "No publish date"].filter(Boolean);
      var href = U.safeUrl(r.url);
      var remove = el("button", { type: "button", class: "linkbtn no-print", "aria-label": "Remove from briefing: " + r.title, text: "Remove" });
      remove.addEventListener("click", function () {
        U.store.set(K.pins, getPins().filter(function (p) { return p.id !== r.id; }));
        updatePinCount();
        route();
        var h = document.getElementById("page-title"); if (h) h.focus();
      });
      return el("li", { class: "brief" },
        el("h2", { class: "brief__title", text: r.title }),
        el("p", { class: "brief__meta", text: meta.join(" · ") }),
        href ? el("p", { class: "brief__src" }, el("a", { href: href, target: "_blank", rel: "noopener noreferrer" }, "Source: " + (r.sourceName || "link"), U.srOnly(" (opens in a new tab)")),
          el("span", { class: "print-url", text: " " + href })) : el("p", { class: "muted", text: "No source link" }),
        el("p", { class: "brief__meta" }, (U.fmtDate(r.retrievedAt) ? "Retrieved " + U.fmtDate(r.retrievedAt) : "Retrieval date unknown") + (r.live ? "" : " · No longer on the board")),
        remove);
    })));
    return root;
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return legacyCopy(text); });
    }
    return Promise.resolve(legacyCopy(text));
  }
  function legacyCopy(text) {
    var ta = el("textarea", { class: "sr-only", "aria-hidden": "true" });
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  }

  /* --- get alerts --- */

  function viewAlerts() {
    var root = el("div", { class: "alerts" });
    root.appendChild(pageHead("Get alerts", "Ways to hear about changes without checking the board every day."));
    var newCount = items().filter(isNew).length;
    var grid = el("div", { class: "prose-grid prose-grid--3" });

    grid.appendChild(el("section", { class: "block", "aria-labelledby": "feed-h" },
      el("h2", { id: "feed-h", text: "Subscribe to the feed" }),
      el("p", null, "The board publishes an Atom feed of new items each week. Add the link below to Outlook (right-click ",
        el("strong", { text: "RSS Subscriptions" }), " and choose ", el("strong", { text: "Add a new RSS feed" }), ") or to any feed reader."),
      el("p", { class: "feed-link" }, el("a", { href: "feed.xml", class: "btn btn--primary", text: "Open the feed (feed.xml)" }),
        el("span", { class: "feed-url", id: "feed-url", text: new URL("feed.xml", location.href).href })),
      el("p", { class: "muted", id: "feed-state", text: S.feedOk === false ? "The feed file has not been made yet. It appears after the next update." : "" })));

    grid.appendChild(el("section", { class: "block", "aria-labelledby": "since-h" },
      el("h2", { id: "since-h", text: "Since your last visit" }),
      el("p", { class: "big-figure" }, el("span", { class: "num", text: String(newCount) }), " ",
        S.baseline ? "new " + (newCount === 1 ? "item" : "items") + " since " + U.fmtDate(S.baseline) : "new " + (newCount === 1 ? "item" : "items") + " this week (first visit on this device)"),
      el("p", { class: "muted", text: "This count uses a date saved in this browser. It is not shared with anyone." })));

    grid.appendChild(el("section", { class: "block", "aria-labelledby": "email-h" },
      el("h2", { id: "email-h", text: "Email alerts" }),
      el("p", { text: "Email alerts would need an ORED mailing list. That is not set up in this prototype, so there is no sign-up form here." }),
      el("p", null, "For now, use the feed above, or ", U.extLink(ORED_URL, "contact ORED staff"), " about their existing updates.")));

    root.appendChild(grid);
    if (S.feedOk === null) {
      fetch("feed.xml", { method: "HEAD", cache: "no-store" }).then(function (r) { S.feedOk = r.ok; }, function () { S.feedOk = false; }).then(function () {
        var st = document.getElementById("feed-state");
        if (st && S.feedOk === false) st.textContent = "The feed file has not been made yet. It appears after the next update.";
      });
    }
    return root;
  }

  /* --- keep it current (settings) --- */

  function viewSettings() {
    var root = el("div", { class: "settings" });
    root.appendChild(pageHead("Keep it current",
      "Update the board from federal sources, optionally add AI summaries, and see which sources worked."));

    /* status of the data */
    var g = generatedAt();
    var ageDays = g ? Math.floor((Date.now() - g.getTime()) / DAY) : null;
    root.appendChild(el("p", { class: "data-age" },
      g ? ["The board was last updated ", el("strong", { text: U.fmtDateTime(g) }), " (" + (ageDays === 0 ? "today" : U.plural(ageDays, "day") + " ago") + ")."] : "The board has not been updated yet.",
      S.board && S.board.refresh ? (S.board.refresh.aiSummaries
        ? " That update included AI summaries from " + providerLabel(S.board.refresh.provider || null) + (S.board.refresh.model ? " (" + S.board.refresh.model + ")" : "") + "."
        : " That update did not include AI summaries.") : null,
      S.board && S.board.refresh && S.board.refresh.jev ? " " + jevWords(S.board.refresh.jev) : null));

    /* refresh panel */
    var serverKnown = S.server !== null;
    var hasServer = !!(S.server && S.server.server);
    var refreshPanel = el("section", { class: "set-row", "aria-labelledby": "rf-h" });
    var refreshDesc = el("div", { class: "set-row__label" },
      el("h2", { id: "rf-h", text: "Update the board" }),
      el("p", { text: "An update checks every federal source again and rebuilds the board. It works without a key; the key only adds summaries." }));
    var panel = el("div", { class: "set-row__panel" });

    var autoId = "auto-weekly";
    var autoIn = el("input", { type: "checkbox", id: autoId, class: "switch" });
    autoIn.checked = autoOn();
    var autoStamp = el("span", { class: "save-stamp", role: "status", "aria-live": "polite" });
    autoIn.addEventListener("change", function () { U.store.set(K.auto, autoIn.checked); autoStamp.textContent = autoIn.checked ? "Saved: on" : "Saved: off"; });
    panel.appendChild(el("div", { class: "switch-row" },
      autoIn, el("label", { for: autoId }, el("strong", { text: "Update automatically every week" }),
        el("span", { class: "switch-row__desc", text: "When you open the board and the data is 7 or more days old, it updates in the background while you read." })), autoStamp));

    var runBtn = el("button", { type: "button", class: "btn btn--primary", id: "refresh-now", text: "Refresh now" });
    var runState = el("div", { class: "run-state", role: "status", "aria-live": "polite" });
    if (!serverKnown) {
      runBtn.disabled = true;
      runState.textContent = "Checking for an update server…";
    } else if (!hasServer) {
      runBtn.disabled = true;
      runState.appendChild(el("p", { class: "notice" },
        el("strong", { text: "Refresh now is off on this copy. " }),
        "This copy of the board is hosted as plain files, so it cannot run an update itself. The hosted copy is refreshed once a week by a scheduled job that reads the API key from a secret stored with the code. To update by hand, run the board on a computer with serve.py."));
    } else if (S.refreshing || S.server.refreshing) {
      runBtn.disabled = true;
      runBtn.textContent = "Updating…";
      runState.appendChild(el("p", { id: "run-progress", class: "run-progress", text: progressText() }));
    }
    if (S.refreshError) runState.appendChild(el("p", { class: "notice notice--error" }, el("strong", { text: "The update did not finish. " }), S.refreshError));
    if (S.refreshResult) runState.appendChild(resultSummary(S.refreshResult, false));
    else if (!S.refreshing && hasServer && S.server.lastResult && !S.refreshError) runState.appendChild(resultSummary(S.server.lastResult, true));

    runBtn.addEventListener("click", function () { startRefresh("manual"); });
    panel.appendChild(el("div", { class: "run-row" }, runBtn));
    if (hasServer) panel.appendChild(el("p", { class: "next-plan", id: "next-plan-update" }, el("strong", { text: "AI for the next update: " }), planWords(nextAiPlan())));
    panel.appendChild(runState);
    refreshPanel.appendChild(refreshDesc);
    refreshPanel.appendChild(panel);
    root.appendChild(refreshPanel);

    /* AI summaries (optional) */
    root.appendChild(aiPanel());

    /* source health */
    root.appendChild(sourceHealth());
    return root;
  }

  /* Summary returned by POST /api/refresh. Only known, readable fields are shown. */
  S.extraModels = {}; // ids returned by "Check key", per provider, for this page visit

  function aiPanel() {
    var sec = el("section", { class: "set-row", "aria-labelledby": "key-h" });
    var hasServer = !!(S.server && S.server.server);
    var list = providerList();
    sec.appendChild(el("div", { class: "set-row__label" },
      el("h2", { id: "key-h", text: "AI summaries (optional)" }),
      el("p", { text: "The board updates every week without any key. A key only adds plain-language summaries, the “why it matters” line and the “What others are saying” synthesis." })));
    var panel = el("div", { class: "set-row__panel" });
    sec.appendChild(panel);

    if (!hasServer) {
      panel.appendChild(el("p", { class: "notice" }, S.server === null ? "Checking for an update server…" :
        "This copy of the board is hosted as plain files, so AI settings here would not be used. On the hosted copy, the board's owner sets the AI provider and key for the weekly job."));
      return sec;
    }

    /* provider choice, built from the server's list */
    var current = getProvider();
    if (list) {
      var fs = el("fieldset", { class: "radio-group" }, el("legend", { text: "AI provider" }));
      list.forEach(function (p) {
        var id = "prov-" + p.id;
        var input = el("input", { type: "radio", name: "provider", id: id, value: p.id });
        input.checked = p.id === current;
        input.addEventListener("change", function () {
          if (!input.checked) return;
          U.store.set(K.provider, p.id);
          paintProvider();
        });
        fs.appendChild(el("div", { class: "radio" }, input, el("label", { for: id }, p.label,
          S.server.envKeys && S.server.envKeys[p.id] ? el("span", { class: "muted", text: " · key set on the server" }) : null)));
      });
      panel.appendChild(fs);
      panel.appendChild(el("p", { class: "help", text: "Keys come from each provider's developer console (its API or developer site). A paid chat subscription is not an API key." }));
    }
    var box = el("div", { class: "provider-box" });
    panel.appendChild(box);
    var planEl = el("p", { class: "next-plan", id: "next-plan" });
    panel.appendChild(planEl);

    /* the same sentence appears here and in "Update the board" */
    function paintPlan() {
      var t = planWords(nextAiPlan());
      [planEl, document.getElementById("next-plan-update")].forEach(function (n) {
        if (!n) return;
        n.textContent = "";
        U.append(n, [el("strong", { text: "AI for the next update: " }), t]);
      });
    }

    function paintProvider() {
      var pid = getProvider();
      var info = providerInfo(pid);
      var label = providerLabel(pid);
      box.textContent = "";

      if (S.server.envKeys && S.server.envKeys[pid]) {
        box.appendChild(el("p", { class: "notice notice--ok" }, el("strong", { text: "A key for " + label + " is already set on the update server. " }),
          "Saving one in this browser is optional."));
      } else if (!list && S.server.envKey) {
        box.appendChild(el("p", { class: "notice notice--ok" }, el("strong", { text: "A key is already set on the update server. " }), "Saving one in this browser is optional."));
      }

      var keyStatus = el("p", { class: "key-status", role: "status", "aria-live": "polite" });
      function paintKeyStatus(msg, kind) {
        keyStatus.textContent = "";
        var k = getKey(pid);
        U.append(keyStatus, k ? ["Saved " + label + " key: ", el("span", { class: "num", text: maskKey(k) })] : "No " + label + " key saved in this browser.");
        if (msg) U.append(keyStatus, [" ", el("strong", { class: kind === "bad" ? "msg-bad" : kind === "ok" ? "msg-ok" : "", text: msg })]);
      }
      paintKeyStatus();

      var keyIn = el("input", { type: "password", id: "api-key", autocomplete: "off", spellcheck: "false", autocapitalize: "off", "aria-describedby": "key-help key-warn" });
      var show = el("button", { type: "button", class: "btn btn--secondary", "aria-controls": "api-key", text: "Show" });
      show.addEventListener("click", function () {
        var on = keyIn.type === "password";
        keyIn.type = on ? "text" : "password";
        show.textContent = on ? "Hide" : "Show";
        show.setAttribute("aria-label", on ? "Hide the key you typed" : "Show the key you typed");
      });
      show.setAttribute("aria-label", "Show the key you typed");
      function hideTyped() { keyIn.value = ""; keyIn.type = "password"; show.textContent = "Show"; show.setAttribute("aria-label", "Show the key you typed"); }

      var saveBtn = el("button", { type: "button", class: "btn btn--primary", text: "Save key" });
      saveBtn.addEventListener("click", function () {
        var v = keyIn.value.trim();
        if (!v) { paintKeyStatus("Type or paste a key first.", "bad"); keyIn.focus(); return; }
        setKey(pid, v);
        hideTyped();
        paintKeyStatus("Saved.", "ok");
        paintPlan();
      });
      var removeBtn = el("button", { type: "button", class: "btn btn--danger", text: "Remove key" });
      removeBtn.addEventListener("click", function () { setKey(pid, ""); hideTyped(); paintKeyStatus("Removed.", "ok"); paintPlan(); });
      var checkBtn = el("button", { type: "button", class: "btn btn--secondary", text: "Check key" });
      checkBtn.addEventListener("click", async function () {
        var k = keyIn.value.trim() || getKey(pid);
        if (!k) { paintKeyStatus("Type or save a key first.", "bad"); return; }
        checkBtn.disabled = true;
        checkBtn.textContent = "Checking…";
        paintKeyStatus("Checking the key with " + label + "…");
        var r = await window.RefreshClient.checkKey({ provider: pid, key: k });
        checkBtn.disabled = false;
        checkBtn.textContent = "Check key";
        if (r.ok) {
          S.extraModels[pid] = r.models;
          paintModels();
          paintKeyStatus("The key works." + (r.models.length ? " " + U.plural(r.models.length, "model") + " available; added to the model list." : "") + (keyIn.value.trim() && !getKey(pid) ? " Remember to save it." : ""), "ok");
        } else {
          paintKeyStatus(r.unsupported ? "Could not check the key: " + r.error : "The key did not work: " + r.error, "bad");
        }
      });

      box.appendChild(el("div", { class: "field" },
        el("label", { for: "api-key", text: (getKey(pid) ? "Replace your " : "Your ") + label + " API key" }),
        el("div", { class: "joined" }, keyIn, show)));
      box.appendChild(el("p", { class: "help", id: "key-help", text: "Each provider's key is stored separately, only in this browser, so weekly updates can run without you. It is sent only when an update starts or when you press Check key, and only to the update server for this board. We never show it again in full." }));
      box.appendChild(el("p", { class: "help help--warn", id: "key-warn" }, el("strong", { text: "Be careful: " }),
        "anyone who uses this browser profile could read a saved key. Use a key with a low spending limit. “Remove key” clears it from this browser."));
      box.appendChild(el("div", { class: "btn-row" }, saveBtn, checkBtn, removeBtn));
      box.appendChild(keyStatus);

      /* model choice: provider default first, then suggested, then ids from Check key */
      var modelWrap = el("div");
      box.appendChild(modelWrap);
      function paintModels() {
        modelWrap.textContent = "";
        if (!info) return;
        var sel = el("select", { id: "model" });
        sel.appendChild(el("option", { value: "", text: "Provider default" + (info.defaultModel ? " (" + info.defaultModel + ")" : "") }));
        var seen = {};
        var suggested = info.models.filter(function (m) { return !seen[m] && (seen[m] = 1); });
        var extra = (S.extraModels[pid] || []).filter(function (m) { return !seen[m] && (seen[m] = 1); });
        var saved = getModel(pid);
        if (suggested.length) sel.appendChild(el("optgroup", { label: "Suggested" }, suggested.map(function (m) { return el("option", { value: m, text: m }); })));
        if (extra.length) sel.appendChild(el("optgroup", { label: "Also available to your key" }, extra.map(function (m) { return el("option", { value: m, text: m }); })));
        if (saved && !seen[saved]) sel.appendChild(el("optgroup", { label: "Your earlier choice" }, el("option", { value: saved, text: saved })));
        sel.value = saved;
        var stamp = el("span", { class: "save-stamp", role: "status", "aria-live": "polite" });
        sel.addEventListener("change", function () { setModel(pid, sel.value); stamp.textContent = "Saved."; paintPlan(); });
        modelWrap.appendChild(el("div", { class: "field" }, el("label", { for: "model", text: label + " model" }), el("div", { class: "btn-row" }, sel, stamp)));
      }
      paintModels();
      paintPlan();
    }
    paintProvider();
    return sec;
  }

  /* refresh.jev in words: "Sorted 112 items: 96 by Jev, 16 by keyword rules." */
  function jevWords(j) {
    var n = function (v) { return typeof v === "number" && v >= 0 ? v : 0; };
    var byJev = n(j.scored) + n(j.reused), byKw = n(j.fallback);
    if (!j.used && !byJev) return byKw ? "Sorted " + U.plural(byKw, "item") + " by keyword rules (Jev was not used)." : "Items were not sorted by Jev this time.";
    var t = "Sorted " + U.plural(byJev + byKw, "item") + ": " + byJev + " by Jev, " + byKw + " by keyword rules.";
    if (str(j.error)) t += " Jev had a problem: " + str(j.error) + ".";
    return t;
  }

  /* Turn the server's AI error into words a reader can act on. */
  function plainAiError(e) {
    var t = str(e);
    if (/401|403|auth|invalid.*key|api[-_ ]?key|permission/i.test(t)) return "the API key was not accepted";
    if (/credit|billing|balance|402|quota/i.test(t)) return "the API account has no credit left";
    if (/429|rate.?limit|overloaded|529/i.test(t)) return "the AI service was too busy; try again later";
    if (/model/i.test(t) && /not.?found|404|invalid/i.test(t)) return "the chosen model was not accepted";
    if (/timeout|timed out/i.test(t)) return "the AI service took too long to answer";
    return t.length > 200 ? t.slice(0, 200) + "…" : t;
  }

  function resultSummary(r, past) {
    r = r || {};
    var when = U.fmtDateTime(r.finishedAt || r.generatedAt);
    var failedRun = r.ok === false;
    var box = el("div", { class: "notice " + (failedRun ? "notice--error" : "notice--ok") },
      el("p", null, el("strong", { text: past ? "Last update" + (when ? " (" + when + ")" : "") + ": " : "Update finished. " }),
        failedRun ? "It did not finish" + (r.error ? ": " + str(r.error) : ".") : (past ? "finished." : "The board has been reloaded.")));
    if (str(r.aiError)) {
      box.appendChild(el("p", { class: "notice notice--warn notice--inner" },
        el("strong", { text: "The federal data updated, but the summaries did not: " }), plainAiError(r.aiError) + "."));
    }
    var dl = el("dl", { class: "kv" });
    function row(label, value) {
      if (value === null || value === undefined || value === "") return;
      dl.appendChild(el("div", { class: "kv__row" }, el("dt", { text: label }), el("dd", { class: "num", text: String(value) })));
    }
    if (!past && when) row("Finished", when);
    if (typeof r.totalItems === "number") row("Items on the board", r.totalItems);
    if (typeof r.added === "number") row("New items", r.added);
    if (typeof r.dropped === "number") row("Items that aged off", r.dropped);
    if (Array.isArray(r.sourcesOk)) row("Sources reached", r.sourcesOk.length);
    if (Array.isArray(r.sourcesFailed)) row("Sources that failed", r.sourcesFailed.length);
    if (r.jev && typeof r.jev === "object") row("Sorting", jevWords(r.jev));
    if (typeof r.aiUsed === "boolean") row("AI summaries", r.aiUsed ? (typeof r.aiSummariesWritten === "number" ? r.aiSummariesWritten + " written" : "Yes") : (str(r.aiError) ? "Not written" : "Not used (no key)"));
    if (r.aiUsed || str(r.aiError)) {
      if (str(r.provider)) row("AI provider", providerLabel(r.provider));
      if (typeof r.model === "string" && r.model) row("Model", r.model);
    }
    if (typeof r.durationSec === "number") row("Time taken", Math.round(r.durationSec) + " seconds");
    if (dl.childNodes.length) box.appendChild(dl);
    var failedList = arr(r.sourcesFailed).filter(function (f) { return f && (f.id || f.note); });
    if (failedList.length) {
      box.appendChild(el("p", { class: "kv__sub", text: "Sources that failed:" }));
      box.appendChild(el("ul", { class: "kv__list" }, failedList.map(function (f) {
        return el("li", null, el("strong", { text: sourceName(f.id) }), " — " + plainFailure(f.note));
      })));
    }
    return box;
  }

  function isDisabled(s) { return s && s.ok === false && /^disabled/i.test(str(s.note)); }

  /* ---- source status in plain words; one way of counting everywhere ---- */

  function sourceList() { return arr(S.board && S.board.sourceStatus).filter(function (s) { return s && (s.name || s.id); }); }
  function isLinkOnly(s) { return s.type === "static"; }

  function sourceCounts() {
    var list = sourceList();
    var live = list.filter(function (s) { return !isLinkOnly(s) && !isDisabled(s); });
    return {
      live: live.length,
      reached: live.filter(function (s) { return s.ok === true; }).length,
      failed: live.filter(function (s) { return s.ok === false; }).length,
      linkOnly: list.filter(isLinkOnly).length,
      off: list.filter(isDisabled).length
    };
  }

  function countWords(c) {
    var parts = [c.reached + " of " + U.plural(c.live, "live feed") + " reached"];
    if (c.linkOnly) parts.push(U.plural(c.linkOnly, "link-only page"));
    if (c.off) parts.push(c.off + " turned off");
    return parts.join(" · ");
  }

  function sourceName(id) {
    var s = sourceList().filter(function (x) { return x.id === id; })[0];
    return s ? str(s.name) || str(id) : str(id);
  }

  function plainFailure(note) {
    var t = str(note);
    var why = /timed? ?out/i.test(t) ? "timed out"
      : /\b40[13]\b|forbidden|blocked|cloudflare|attention required/i.test(t) ? "the site blocked the request"
      : /\b404\b|not found/i.test(t) ? "the address no longer works"
      : /\b5\d\d\b|server error/i.test(t) ? "the site had an error"
      : /not an? (rss|atom|feed)|parse|xml/i.test(t) ? "the page was not a readable feed"
      : /network|dns|connection|ssl|tls/i.test(t) ? "network problem"
      : "";
    var kept = /kept (\d+) item/i.exec(t);
    return "Could not be reached" + (why ? " — " + why : "") + (kept ? "; showing " + U.plural(+kept[1], "item") + " from last time" : "");
  }

  function plainStatus(s) {
    if (isLinkOnly(s)) return { kind: "link", label: "Link only", text: "Link only — no feed to read" };
    if (isDisabled(s)) {
      var t = str(s.note) + " " + str(s.terms);
      var why = /terms|prohibit|permission|copyright/i.test(t) ? "publisher's terms"
        : /duplicat/i.test(t) ? "repeats another source" : "feed not usable";
      return { kind: "off", label: "Turned off", text: "Turned off — " + why };
    }
    if (s.ok === false) return { kind: "bad", label: "Failed", text: plainFailure(s.note) };
    if (s.ok === true) {
      var n = typeof s.itemCount === "number" ? s.itemCount : null;
      return { kind: "ok", label: "OK", text: n === null ? "Checked" : n === 0 ? "Checked — nothing recent to keep" : "Checked — " + U.plural(n, "item") + " kept" };
    }
    return { kind: "none", label: "Not checked", text: "Not checked yet" };
  }

  function sourceHealth() {
    var list = sourceList();
    var sec = el("section", { class: "block health", id: "health", "aria-labelledby": "health-h" });
    var c = sourceCounts();
    sec.appendChild(el("div", { class: "block__head" }, el("h2", { id: "health-h", text: "Source health" }),
      el("p", { class: "block__count", text: list.length ? countWords(c) : "" })));
    sec.appendChild(el("p", { class: "block__lead", text: "Every source the board uses and how it went last time. Live feeds are read automatically. Link-only pages have no feed, so you check them yourself. A source that could not be reached may be missing news until the next update." }));
    if (!list.length) { sec.appendChild(emptyLine("No source report yet. It appears after the first update.")); return sec; }
    var RANK = { bad: 0, ok: 1, none: 1, link: 2, off: 3 };
    var sorted = list.slice().sort(function (a, b) {
      return RANK[plainStatus(a).kind] - RANK[plainStatus(b).kind] || SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section) || str(a.name).localeCompare(str(b.name));
    });
    var table = el("table", { class: "table" },
      el("caption", { class: "sr-only", text: "Source health: each source, its section, how it went last time, when it was checked, and technical details" }),
      el("thead", null, el("tr", null,
        el("th", { scope: "col", text: "Source" }), el("th", { scope: "col", text: "Section" }), el("th", { scope: "col", text: "Last time" }),
        el("th", { scope: "col", text: "Checked" }), el("th", { scope: "col", text: "Details" }))),
      el("tbody", null, sorted.map(function (s) {
        var secT = sectionById(s.section);
        var st = plainStatus(s);
        var pillClass = st.kind === "ok" ? "pill pill--ok" : st.kind === "bad" ? "pill pill--bad" : "pill";
        var name = str(s.name) || str(s.id);
        var details = el("details", { class: "src-details" },
          el("summary", null, "Details", U.srOnly(" for " + name)),
          str(s.note) ? el("p", null, el("strong", { text: "Technical note: " }), str(s.note)) : null,
          str(s.terms) ? el("p", null, el("strong", { text: "Terms: " }), str(s.terms)) : null,
          el("p", null, el("strong", { text: "Source id: " }), str(s.id)));
        return el("tr", { class: st.kind === "bad" ? "is-failed" : "" },
          el("th", { scope: "row" }, U.safeUrl(s.homepage) ? U.extLink(s.homepage, name) : name,
            s.agency ? el("span", { class: "muted", text: " · " + agencyLabel(s.agency) }) : null),
          el("td", { text: secT ? secT.short : (str(s.section) || "—") }),
          el("td", { class: "status-cell" }, el("span", { class: pillClass, text: st.text.split(" — ")[0] }),
            st.text.indexOf(" — ") !== -1 ? el("span", { class: "status-text", text: st.text.split(" — ").slice(1).join(" — ") }) : null),
          el("td", { text: U.fmtDateTime(s.retrievedAt) || "—" }),
          el("td", null, details));
      })));
    sec.appendChild(el("div", { class: "table-wrap", role: "region", "aria-labelledby": "health-h", tabindex: "0" }, table));
    return sec;
  }

  /* --- sources and method --- */

  function viewAbout() {
    var root = el("div", { class: "about prose" });
    root.appendChild(pageHead("Sources and method", "How this board is put together, and what it can and cannot tell you."));
    var secs = sections();
    var grid = el("div", { class: "prose-grid" });
    function sec(id, title, kids) { return el("section", { class: "block", "aria-labelledby": id }, el("h2", { id: id, text: title }), kids); }
    grid.appendChild(sec("m-what", "What this is", [
      el("p", { text: "A prototype “second stop” after ORED staff: one calm place to see what changed this week across federal research agencies, read a short plain-language take, and find the matching UM policy." }),
      el("p", null, el("strong", { text: "It is not an official University publication. " }), "Always check the linked source before you act, and ask ORED staff when in doubt.")]));
    grid.appendChild(sec("m-how", "How items are collected", [
      el("p", { text: "Once a week, a script checks a fixed list of public federal sources: agency notice feeds, the Federal Register, White House releases and research administration groups. It keeps what is new, drops what has aged off, and saves one file the board reads." }),
      el("ul", null, secs.map(function (s) { return el("li", null, el("strong", { text: s.title }), s.blurb ? " — " + s.blurb : ""); })),
      el("p", null, "You can see every source, and whether it worked last time, under ", el("a", { href: "#/settings#health", text: "Source health" }), ".")]));
    grid.appendChild(sec("m-cards", "What every item shows", [
      el("ul", null,
        el("li", { text: "A link to the original source. That is the official version." }),
        el("li", { text: "The date the source published it, and the date the board retrieved it." }),
        el("li", { text: "The official text from the source when there is one, or an AI summary clearly labeled as AI." }),
        el("li", { text: "Notes in plain words when something is missing, like “No abstract from source.”" }))]));
    grid.appendChild(sec("m-ai", "What AI is used for", [
      el("p", { text: "AI summaries are optional. The board updates every week without them. When the board's owner has set up an AI provider (Anthropic Claude, OpenAI or Google Gemini, whichever they chose), the weekly update writes a short summary of each item, a “why it matters” line, and the “What others are saying” synthesis for each federal section. Each one is labeled as AI-written and names the provider and model that wrote it." }),
      el("p", { text: "AI is never used when you search, filter or pick your focus. “Ask the board” is a plain keyword search that runs in your browser, and nothing you type is sent anywhere." })]));
    grid.appendChild(sec("m-sort", "How items are sorted for you", [
      el("p", { text: "During the weekly update, a scoring model called Jev reads each item's public text and estimates which roles it matters to, which research areas it touches, and whether it needs action or is good to know. Jev returns probabilities, not text, and runs only during that weekly update." }),
      el("p", { text: "Some publishers ask not to have their text processed this way. Their items are sorted by simple keyword rules instead, and the board says so." }),
      el("p", { text: "The board shows these estimates in words, like “Strong match” or “Needs action”, never as bare numbers. When you pick your role and interests under For me, the matching happens in your browser. Your choices are never sent anywhere." })]));
    grid.appendChild(sec("m-limits", "Limits", [
      el("ul", null,
        el("li", { text: "Sources change their pages and feeds. When a source fails, its news may be missing until the next update. The board shows this instead of hiding it." }),
        el("li", { text: "AI summaries can be wrong or leave out details. Read the source." }),
        el("li", { text: "The UM policy matches come from a keyword list, not a legal review." }),
        el("li", { text: "Pins, focus, your last-visit date and any API key are saved in this browser only. Clearing your browser data removes them." }))]));
    root.appendChild(grid);
    return root;
  }

  function viewNotFound() {
    return el("div", null, pageHead("Page not found", "That address does not match a page on this board."),
      el("p", null, el("a", { href: "#/", text: "Go to the front page" })));
  }

  /* ---------- background / manual refresh ---------- */

  function bgStatus(msg, kind) {
    var b = document.getElementById("bg-status");
    b.textContent = "";
    b.className = "bg-status" + (msg ? " is-on" : "") + (kind ? " bg-status--" + kind : "");
    if (msg) b.appendChild(el("div", { class: "wrap" }, el("p", null, msg)));
  }

  var PHASE_WORDS = {
    fetching: "Checking federal sources…",
    summarising: "Writing plain-language summaries…",
    summarizing: "Writing plain-language summaries…",
    scoring: "Sorting items by who they matter to…",
    writing: "Saving the new board…"
  };

  function progressText() {
    var p = S.progress || {};
    var words = PHASE_WORDS[p.phase] || "Starting the update…";
    var since = p.startedAt ? Math.max(0, Math.round((Date.now() - p.startedAt.getTime()) / 1000)) : 0;
    var t = since >= 60 ? Math.floor(since / 60) + " min " + (since % 60) + " s" : since + " s";
    return words + " " + t + " so far. Checking sources takes about a minute; summaries can take several more. You can keep reading.";
  }

  function paintProgress() {
    var line = document.getElementById("run-progress");
    if (line) line.textContent = progressText();
    if (!isRoute("settings")) bgStatus(progressText());
    else bgStatus("");
  }

  /* mode: "manual" (Refresh now), "auto" (weekly), "follow" (one already running on the server) */
  async function startRefresh(mode) {
    if (S.refreshing) return;
    var background = mode !== "manual";
    S.refreshing = true;
    S.refreshError = null;
    S.refreshResult = null;
    S.progress = { phase: S.server && S.server.phase, startedAt: U.parseDate(S.server && mode === "follow" ? S.server.startedAt : null) || new Date() };
    if (isRoute("settings")) { route(true); if (!background) focusRefreshHeading(); }
    paintProgress();
    var tick = setInterval(paintProgress, 1000);
    try {
      var res = await window.RefreshClient.run({
        provider: getProvider(), key: getKey(getProvider()) || null, model: getModel(getProvider()) || null, follow: mode === "follow",
        onProgress: function (st) {
          S.progress.phase = st.phase || S.progress.phase;
          var sa = U.parseDate(st.startedAt);
          if (sa && sa.getTime() <= Date.now()) S.progress.startedAt = sa;
        }
      });
      S.refreshResult = res;
      clearInterval(tick); tick = null;
      await loadBoard();
      var typing = background && isTyping();
      renderStamp();
      renderTicker();
      if (!typing) route(true);
      var aiNote = str(res && res.aiError) ? " The summaries did not update: " + plainAiError(res.aiError) + "." : "";
      if (isRoute("settings")) bgStatus("");
      else if (typing) bgStatus("The board was updated just now." + aiNote + " Your page will show the new items when you move to another page or reload.", aiNote ? "warn" : "ok");
      else {
        bgStatus("The board was updated just now." + aiNote, aiNote ? "warn" : "ok");
        if (!aiNote) setTimeout(function () { bgStatus(""); }, 8000);
      }
    } catch (e) {
      S.refreshError = (e && e.message) || "Unknown error.";
      if (!isRoute("settings")) bgStatus("The update did not finish: " + S.refreshError + " The board shows the last saved data.", "warn");
      else bgStatus("");
    } finally {
      if (tick) clearInterval(tick);
      S.refreshing = false;
      S.progress = null;
      S.server = await window.RefreshClient.status();
      if (isRoute("settings") && !(background && isTyping())) {
        var lost = !document.activeElement || document.activeElement === document.body;
        route(true);
        if (!background || lost) focusRefreshHeading();
      }
    }
  }

  /* The Refresh button is disabled while it runs, so keep keyboard focus on its heading. */
  function focusRefreshHeading() {
    var h = document.getElementById("rf-h");
    if (!h) return;
    h.setAttribute("tabindex", "-1");
    h.focus({ preventScroll: true });
  }

  function isRoute(name) { return parseHash().parts[0] === name; }

  async function maybeAutoRefresh() {
    S.server = await window.RefreshClient.status();
    if (isRoute("settings")) route(true);
    if (!S.server.server) return;
    if (S.server.refreshing) { startRefresh("follow"); return; }
    if (!autoOn()) return;
    var g = U.parseDate(S.server.generatedAt) || generatedAt();
    var old = !g || (Date.now() - g.getTime()) >= 7 * DAY;
    if (!old) return;
    var lastTry = U.parseDate(U.store.get(K.autoTry, null));
    if (lastTry && Date.now() - lastTry.getTime() < 6 * 60 * 60 * 1000) return;
    U.store.set(K.autoTry, new Date().toISOString());
    startRefresh("auto");
  }

  /* Never re-draw the page under someone who is typing in a field. */
  function isTyping() {
    var a = document.activeElement;
    return !!(a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName) && document.getElementById("view").contains(a));
  }

  /* ---------- router ---------- */

  function parseHash() {
    var h = location.hash || "#/";
    if (h.indexOf("#/") !== 0) h = "#/";
    var raw = h.slice(2);
    var q = "";
    var qi = raw.indexOf("?");
    if (qi !== -1) { q = raw.slice(qi + 1); raw = raw.slice(0, qi); }
    var anchor = "";
    var ai = raw.indexOf("#");
    if (ai !== -1) { anchor = raw.slice(ai + 1); raw = raw.slice(0, ai); }
    var params = {};
    q.split("&").forEach(function (kv) {
      if (!kv) return;
      var p = kv.split("=");
      try { params[decodeURIComponent(p[0])] = decodeURIComponent((p[1] || "").replace(/\+/g, " ")); } catch (e) { /* ignore */ }
    });
    return { parts: raw.split("/").filter(Boolean), params: params, anchor: anchor };
  }

  function route(keepFocus) {
    if (!S.ready) return; // boot() renders once the data is in
    var h = location.hash;
    if (h && h.indexOf("#/") !== 0) return; // e.g. the skip link
    var r = parseHash();
    var p = r.parts;
    var view = document.getElementById("view");
    var scrollY = window.scrollY;
    var node, navKey, title;

    if (!S.board && S.loadError && ["ask", "focus", "briefing", "alerts", "settings", "about"].indexOf(p[0]) === -1) {
      node = el("div", null, pageHead("Federal Funding Newsboard"), loadErrorBlock());
      navKey = p[0] === "section" ? "section/" + p[1] : "front";
      title = "Data not available";
    } else if (!p.length) { node = viewFront(); navKey = "front"; title = "Front page"; }
    else if (p[0] === "section") { node = viewSection(p[1]); navKey = "section/" + p[1]; var sc = sectionById(p[1]); title = sc ? sc.title : "Not found"; }
    else if (p[0] === "ask") { node = viewAsk(r.params.q || ""); navKey = "ask"; title = r.params.q ? "Ask: " + r.params.q : "Ask the board"; }
    else if (p[0] === "focus") { location.replace("#/me"); return; }
    else if (p[0] === "brief") { node = window.Reading.viewBrief(); navKey = "brief"; title = "The weekly brief"; }
    else if (p[0] === "me") { node = window.Reading.viewMe(); navKey = "me"; title = "For me"; }
    else if (p[0] === "briefing") { node = viewBriefing(); navKey = "briefing"; title = "My briefing"; }
    else if (p[0] === "alerts") { node = viewAlerts(); navKey = "alerts"; title = "Get alerts"; }
    else if (p[0] === "settings") { node = viewSettings(); navKey = "settings"; title = "Keep it current"; }
    else if (p[0] === "about") { node = viewAbout(); navKey = "about"; title = "Sources and method"; }
    else if (p[0] === "how") { node = window.HowTo.view(); navKey = "how"; title = "How to use this"; }
    else { node = viewNotFound(); navKey = ""; title = "Not found"; }

    if (S.loadError && S.board && p[0] !== "settings") node.insertBefore(el("p", { class: "notice notice--warn", text: "The latest data could not be loaded, so you are seeing the last copy this page had." }), node.firstChild);

    view.textContent = "";
    view.appendChild(node);
    if (S.refreshing) paintProgress();
    document.title = title + " — Federal Funding Newsboard (prototype)";

    document.querySelectorAll(".nav a[data-route], .how-link a[data-route]").forEach(function (a) {
      if (a.dataset.route === navKey) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    /* the three ways to read: Brief, Full board (everything else) and For me */
    var mode = navKey === "brief" ? "brief" : navKey === "me" ? "me" : "full";
    document.querySelectorAll(".views a[data-view]").forEach(function (a) {
      if (a.dataset.view === mode) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    document.body.classList.toggle("mode-brief", mode === "brief");
    if (navKey === "brief" || navKey === "me" || navKey === "front") window.Reading.rememberView(navKey === "front" ? "full" : navKey);
    var brand = document.querySelector(".brand__title");
    if (brand) brand.setAttribute("href", window.Reading.landingHash());
    closeNav();

    if (keepFocus === true) { window.scrollTo(0, scrollY); return; }
    if (r.anchor) {
      var target = document.getElementById(r.anchor);
      if (target) { target.setAttribute("tabindex", "-1"); target.focus(); target.scrollIntoView(); return; }
    }
    if (S.firstRender) { S.firstRender = false; return; }
    window.scrollTo(0, 0);
    var h1 = document.getElementById("page-title");
    if (h1) h1.focus({ preventScroll: true });
  }

  /* ---------- nav (phone menu) ---------- */

  function closeNav() {
    var t = document.getElementById("nav-toggle");
    if (t && t.getAttribute("aria-expanded") === "true") {
      t.setAttribute("aria-expanded", "false");
      document.getElementById("nav-lists").classList.remove("is-open");
    }
  }

  function wireChrome() {
    var t = document.getElementById("nav-toggle");
    t.addEventListener("click", function () {
      var open = t.getAttribute("aria-expanded") !== "true";
      t.setAttribute("aria-expanded", open ? "true" : "false");
      document.getElementById("nav-lists").classList.toggle("is-open", open);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && t.getAttribute("aria-expanded") === "true") { closeNav(); t.focus(); }
    });
    document.getElementById("skip-link").addEventListener("click", function (e) {
      e.preventDefault();
      var h1 = document.getElementById("page-title");
      (h1 || document.getElementById("main")).focus();
    });
    document.getElementById("ticker-btn").addEventListener("click", function () {
      var paused = !document.getElementById("ticker").classList.contains("is-paused");
      U.store.set(K.tickerPaused, paused);
      setTickerPaused(paused);
    });
    if (reducedMotion && reducedMotion.addEventListener) reducedMotion.addEventListener("change", renderTicker);
    window.addEventListener("hashchange", function () { route(); });
    window.addEventListener("storage", function (e) { if (e.key === K.pins) updatePinCount(); });
  }

  /* ---------- boot ---------- */

  async function boot(again) {
    if (!again) { migrateKeys(); window.Reading.getMe(); setBaseline(); wireChrome(); }
    updatePinCount();
    var view = document.getElementById("view");
    if (!again) { view.textContent = ""; view.appendChild(el("p", { class: "loading", role: "status", text: "Loading the board…" })); }
    await loadBoard();
    S.ready = true;
    /* a first visit lands on Brief; later visits on the view the person used last */
    if (!again && (!location.hash || location.hash === "#")) history.replaceState(null, "", window.Reading.landingHash());
    renderStamp();
    renderTicker();
    route();
    if (!again) maybeAutoRefresh();
  }

  /* Helpers shared with assets/reading.js (Brief and For me). */
  window.NB = {
    board: function () { return S.board; }, items: items, byId: function () { return S.byId; },
    inThisWeek: inThisWeek, editorialSort: editorialSort, byNewest: byNewest, itemDate: itemDate, generatedAt: generatedAt,
    isNew: isNew, agencyLabel: agencyLabel, AGENCY_NAMES: AGENCY_NAMES, kindLabel: kindLabel, topicLabel: topicLabel,
    aiLabel: aiLabel, sourceLink: sourceLink, ORED_URL: ORED_URL, pinButton: pinButton, isPinned: isPinned, togglePin: togglePin, pageHead: pageHead
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { boot(false); });
  else boot(false);
})();
