/* "Ask the board": a plain keyword search that runs only in the browser.
   No AI and no network calls. Steps: normalize -> stem -> find known phrases
   (synonym groups, agency names) -> leftover keywords -> score fields. */
(function () {
  "use strict";

  var STOP_WORDS = ("a an the and or but if of in on at to for from by with about into over under is are was were be been being " +
    "do does did doing done have has had having i me my mine we our us you your it its this that these those there here " +
    "what which who whom whose when where why how can could should would will shall may might must need needs needed " +
    "any some all new newest latest recent recently current currently please tell show find know want get got going go " +
    "up out more most less just also than then so not no yes as per via vs im ive dont doesnt whats happening happen " +
    "change changes changed changing update updates updated thing things anything something rule rules still now our " +
    "lot lots really much many way ways use using used able there their them they he she his her let lets look looking " +
    "help write writing apply applying question questions affect affects mean means know rid allowed allow okay ok"
  ).split(/\s+/);

  /* Words that mean the same thing to a grants office. Each inner list is one idea. */
  var GROUPS = [
    { label: "indirect costs (F&A)", terms: ["indirect cost", "indirect cost rate", "fanda", "facilities and administrative", "overhead", "idc", "negotiated rate"] },
    { label: "biosketch", terms: ["biosketch", "biographical sketch", "common form"] },
    { label: "artificial intelligence", terms: ["ai", "artificial intelligence", "machine learning", "generative ai", "large language model", "super intelligence"] },
    { label: "human subjects (IRB)", terms: ["irb", "human subject", "human research", "institutional review board", "clinical trial"] },
    { label: "animal research (IACUC)", terms: ["iacuc", "animal research", "animal welfare", "vertebrate animal", "animal subject"] },
    { label: "Uniform Guidance", terms: ["uniform guidance", "2 cfr 200", "2 cfr", "cost principle", "omb circular"] },
    { label: "conflict of interest", terms: ["conflict of interest", "coi", "fcoi", "financial conflict", "outside interest"] },
    { label: "research security", terms: ["research security", "foreign influence", "malign foreign", "foreign talent", "undue foreign", "foreign component"] },
    { label: "data management and sharing", terms: ["data management", "data sharing", "dmp", "dms", "data management and sharing"] },
    { label: "public access", terms: ["public access", "open access"] },
    { label: "controlled information (CUI)", terms: ["cui", "controlled unclassified"] },
    { label: "export control", terms: ["export control", "itar", "export administration"] },
    { label: "subawards", terms: ["subaward", "subrecipient", "subcontract", "pass through"] },
    { label: "cost sharing", terms: ["cost sharing", "cost share", "matching fund"] },
    { label: "funding opportunities", terms: ["funding opportunity", "nofo", "foa", "solicitation", "rfa", "program announcement", "notice of funding"] },
    { label: "executive orders", terms: ["executive order", "presidential action", "presidential memorandum"] },
    { label: "terminations", terms: ["termination", "terminate", "stop work", "suspension", "cancel"] },
    { label: "diversity", terms: ["diversity", "dei", "broadening participation", "equity", "inclusion"] },
    { label: "effort reporting", terms: ["effort reporting", "effort certification", "time and effort"] },
    { label: "budget", terms: ["budget", "appropriation", "spending", "funding level"] },
    { label: "salary cap", terms: ["salary cap", "salary limitation"] },
    { label: "postdocs", terms: ["postdoc", "postdoctoral"] },
    { label: "progress reports", terms: ["rppr", "progress report", "annual report", "final report"] },
    { label: "closeout", terms: ["closeout", "close out"] },
    { label: "training grants", terms: ["training grant", "fellowship", "career award"] },
    { label: "foreign travel", terms: ["foreign travel", "international travel"] },
    { label: "payments", terms: ["payment", "drawdown", "payment management"] }
  ];

  var AGENCIES = [
    { code: "NIH", label: "NIH", terms: ["nih", "national institutes of health", "national institute of health"] },
    { code: "NSF", label: "NSF", terms: ["nsf", "national science foundation"] },
    { code: "DOE", label: "DOE", terms: ["doe", "department of energy", "energy department", "office of science"] },
    { code: "DOD", label: "DOD", terms: ["dod", "department of defense", "defense", "pentagon", "darpa", "onr", "army research", "air force research", "department of war"] },
    { code: "USDA", label: "USDA", terms: ["usda", "department of agriculture", "agriculture", "nifa"] },
    { code: "OMB", label: "OMB", terms: ["omb", "office of management and budget"] },
    { code: "EOP", label: "White House", terms: ["white house", "eop", "executive office of the president", "president"] }
  ];

  /* Words nearly every item on this board contains. They only count when nothing else was asked. */
  var GENERIC_WORDS = ["grant", "grants", "research", "researcher", "federal", "funding", "fund", "funded", "university",
    "program", "programs", "project", "projects", "award", "awards", "science", "scientific", "agency", "agencies", "government"];

  /* Kinds that carry rules and policy, versus kinds that announce money or news. */
  var POLICY_KINDS = { "notice": 1, "guidance": 1, "rule": 1, "proposed-rule": 1, "memorandum": 1, "executive-order": 1, "strategic-plan": 1 };
  var FUNDING_INTENT = /\b(funding opportunit\w*|opportunit(y|ies)|apply(ing)? for|deadlines?|due dates?|calls? for (proposals|applications)|solicitations?|nofos?|foas?|rfas?|rfps?|open calls?|(looking for|find|finding|search for) (funding|grants?|money)|grants? (for|to fund)|funding (for|to)|new grants?)\b/i;

  function normalize(text) {
    return String(text || "")
      .toLowerCase()
      .replace(/\bf\s*&\s*a\b/g, " fanda ")
      .replace(/\bf\s*and\s*a\b/g, " fanda ")
      .replace(/&/g, " and ")
      .replace(/['’]/g, "")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  }

  function stem(w) {
    if (!w || /^\d+$/.test(w) || w.length <= 3) return w;
    if (/ies$/.test(w) && w.length > 4) w = w.slice(0, -3) + "y";
    else if (/ing$/.test(w) && w.length > 5) w = w.slice(0, -3);
    else if (/ed$/.test(w) && w.length > 4) w = w.slice(0, -2);
    else if (/(ss|x|ch|sh|z)es$/.test(w)) w = w.slice(0, -2);
    else if (/s$/.test(w) && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1);
    if (/([bdgklmnprt])\1$/.test(w)) w = w.slice(0, -1);
    if (/e$/.test(w) && w.length > 4) w = w.slice(0, -1);
    return w;
  }

  function tokens(text) {
    var n = normalize(text);
    return n ? n.split(" ").map(stem) : [];
  }

  var GENERIC = null; // filled after stem() exists
  var STOP = new Set(STOP_WORDS.map(function (w) { return stem(normalize(w)); }).concat(STOP_WORDS));

  GENERIC = new Set(GENERIC_WORDS.map(function (w) { return stem(w); }));

  /* Pre-stem every phrase once. */
  function prepPhrases(terms) {
    return terms.map(function (t) {
      var toks = tokens(t);
      return { raw: t, toks: toks, str: " " + toks.join(" ") + " " };
    });
  }
  var GROUP_DEFS = GROUPS.map(function (g) { return { label: g.label, phrases: prepPhrases(g.terms) }; });
  var AGENCY_DEFS = AGENCIES.map(function (a) { return { code: a.code, label: a.label, phrases: prepPhrases(a.terms) }; });

  /* Turn a question into "concepts": each one is a set of interchangeable phrases. */
  function parse(question, topicTags) {
    var qt = tokens(question);
    var qstr = " " + qt.join(" ") + " ";
    var consumed = new Array(qt.length).fill(false);
    var concepts = [];

    function markConsumed(ph) {
      for (var i = 0; i + ph.toks.length <= qt.length; i++) {
        var ok = true;
        for (var j = 0; j < ph.toks.length; j++) if (qt[i + j] !== ph.toks[j]) { ok = false; break; }
        if (ok) for (var k = 0; k < ph.toks.length; k++) consumed[i + k] = true;
      }
    }

    AGENCY_DEFS.forEach(function (a) {
      var hit = a.phrases.filter(function (p) { return qstr.indexOf(p.str) !== -1; });
      if (hit.length) {
        hit.forEach(markConsumed);
        concepts.push({ label: a.label, phrases: a.phrases, agency: a.code });
      }
    });
    GROUP_DEFS.forEach(function (g) {
      var hit = g.phrases.filter(function (p) { return qstr.indexOf(p.str) !== -1; });
      if (hit.length) {
        hit.forEach(markConsumed);
        concepts.push({ label: g.label, phrases: g.phrases });
      }
    });

    /* Topic tags from the data itself, matched as phrases. */
    (topicTags || []).forEach(function (tag) {
      var ph = prepPhrases([tag])[0];
      if (ph.toks.length < 1 || qstr.indexOf(ph.str) === -1) return;
      var already = concepts.some(function (c) { return c.phrases.some(function (p) { return p.str === ph.str; }); });
      if (already) return;
      markConsumed(ph);
      concepts.push({ label: tag.replace(/[-_]+/g, " "), phrases: [ph] });
    });

    var rawWords = normalize(question).split(" ");
    qt.forEach(function (t, i) {
      if (consumed[i] || !t || STOP.has(t) || STOP.has(rawWords[i])) return;
      if (t.length < 2 && !/^\d+$/.test(t)) return;
      if (concepts.some(function (c) { return c.single === t; })) return;
      concepts.push({ label: rawWords[i] || t, phrases: [{ raw: t, toks: [t], str: " " + t + " " }], single: t, generic: GENERIC.has(t) });
    });
    return concepts;
  }

  function fieldStr(text) {
    var t = tokens(text);
    return t.length ? " " + t.join(" ") + " " : "";
  }

  /* fields: [{ str, weight }]; agencyCode optional. */
  function scoreDoc(concepts, fields, agencyCode) {
    var score = 0, matched = [], phrases = {}, topical = false, coreHit = 0, coreTotal = 0;
    concepts.forEach(function (c) { if (!c.weak) coreTotal++; });
    concepts.forEach(function (c) {
      var best = 0;
      if (c.agency && agencyCode === c.agency) best = 4;
      c.phrases.forEach(function (p) {
        fields.forEach(function (f) {
          if (f.str && f.str.indexOf(p.str) !== -1) {
            if (f.weight > best) best = f.weight;
            if (p.toks.length && !c.weak) phrases[p.str] = p.toks;
          }
        });
      });
      if (best > 0) {
        /* agency names narrow results but should not outrank the topic asked about */
        var w = c.weak ? 0.1 : (c.agency ? 0.5 : 1);
        score += best * w * (c.idf || 1);
        matched.push(c.label);
        if (!c.agency && !c.weak) topical = true;
        if (!c.weak) coreHit++;
      }
    });
    if (coreTotal > 1 && coreHit === coreTotal) score *= 1.5;
    /* "stems" is the list of matched phrases (each a list of stemmed words), used for highlighting */
    return { score: score, matched: matched, topical: topical, stems: Object.keys(phrases).map(function (k) { return phrases[k]; }) };
  }

  function buildIndex(items, policies) {
    var topicSet = new Set();
    var idxItems = (items || []).map(function (it) {
      (it.topics || []).forEach(function (t) { if (typeof t === "string") topicSet.add(t); });
      var s = it.summary || {};
      var src = it.source || {};
      return {
        ref: it,
        agency: it.agency || null,
        fields: [
          { str: fieldStr(it.title), weight: 8 },
          { str: fieldStr((it.topics || []).join(" ; ")), weight: 4 },
          { str: fieldStr([it.agency, src.name, it.kind].join(" ")), weight: 2 },
          { str: fieldStr(s.text), weight: 2 },
          { str: fieldStr(s.why), weight: 1 },
          { str: fieldStr(it.abstract), weight: 1 }
        ]
      };
    });
    var idxPolicies = (policies || []).map(function (p) {
      return {
        ref: p,
        fields: [
          { str: fieldStr(p.title), weight: 8 },
          { str: fieldStr((p.keywords || []).join(" ; ")), weight: 4 },
          { str: fieldStr((p.topics || []).join(" ; ")), weight: 3 },
          { str: fieldStr(p.description), weight: 1.5 },
          { str: fieldStr(p.office), weight: 1 }
        ]
      };
    });
    return { items: idxItems, policies: idxPolicies, topics: Array.from(topicSet) };
  }

  function search(index, question) {
    var concepts = parse(question, index.topics);
    if (!concepts.length) return { concepts: [], items: [], policies: [] };
    /* rarer concepts count more (a simple inverse document frequency) */
    var all = index.items.concat(index.policies);
    var N = all.length || 1;
    concepts.forEach(function (c) {
      var df = all.filter(function (d) {
        if (c.agency && d.agency === c.agency) return true;
        return c.phrases.some(function (p) { return d.fields.some(function (f) { return f.str && f.str.indexOf(p.str) !== -1; }); });
      }).length;
      c.idf = Math.max(0.3, Math.log(1 + N / (1 + df)));
    });
    /* generic words are weak whenever the question also has a real subject */
    var hasSpecific = concepts.some(function (c) { return !c.generic; });
    concepts.forEach(function (c) { c.weak = !!(c.generic && hasSpecific); });
    var hasTopical = concepts.some(function (c) { return !c.agency && !c.weak; });
    var funding = FUNDING_INTENT.test(question) || concepts.some(function (c) { return c.label === "funding opportunities"; });
    function kindBoost(ref) {
      if (!ref || !ref.kind) return 1;
      var policy = !!POLICY_KINDS[ref.kind];
      if (funding) return ref.kind === "funding-opportunity" ? 1.6 : policy ? 0.7 : 0.8;
      return policy ? 1.6 : 0.6;
    }
    /* a named agency lifts its own items and lowers other agencies' items */
    var named = concepts.filter(function (c) { return c.agency; }).map(function (c) { return c.agency; });
    function agencyBoost(d) {
      if (!named.length) return 1;
      if (named.indexOf(d.agency) !== -1) return 1.5;
      return d.agency ? 0.4 : 0.8;
    }
    function run(list, isItems) {
      var rows = list.map(function (d) {
        var r = scoreDoc(concepts, d.fields, d.agency);
        var sc = isItems ? r.score * kindBoost(d.ref) * agencyBoost(d) : r.score;
        return { ref: d.ref, score: sc, matched: r.matched, stems: r.stems, topical: r.topical };
      }).filter(function (r) { return r.score > 0; });
      /* if the question names a topic, items that only share the agency name drop out */
      if (hasTopical) rows = rows.filter(function (r) { return r.topical; });
      var top = rows.reduce(function (m, r) { return Math.max(m, r.score); }, 0);
      return rows.filter(function (r) { return r.score >= top * 0.3; });
    }
    var items = run(index.items, true).sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return String(b.ref.published || "").localeCompare(String(a.ref.published || ""));
    });
    var policies = run(index.policies, false).sort(function (a, b) { return b.score - a.score; });
    return { concepts: concepts, items: items, policies: policies, intent: funding ? "funding" : "policy" };
  }

  /* Return a fragment with matched phrases wrapped in <mark>. Text stays text.
     phrases: array of stemmed-word arrays, e.g. [["indirect","cost"],["fanda"]]. */
  function highlight(text, phrases) {
    var frag = document.createDocumentFragment();
    var s = String(text || "");
    if (!phrases || !phrases.length) { frag.appendChild(document.createTextNode(s)); return frag; }
    var re = /[A-Za-z0-9]+(?:\s*&\s*[A-Za-z0-9]+)?/g, words = [], m;
    while ((m = re.exec(s))) {
      var parts = normalize(m[0]).split(" ").filter(Boolean).map(stem);
      parts.forEach(function (st) { words.push({ st: st, start: m.index, end: m.index + m[0].length }); });
    }
    var spans = [];
    for (var i = 0; i < words.length; i++) {
      var best = 0;
      phrases.forEach(function (ph) {
        if (ph.length <= best || i + ph.length > words.length) return;
        for (var j = 0; j < ph.length; j++) if (words[i + j].st !== ph[j]) return;
        best = ph.length;
      });
      if (best) {
        var a = words[i].start, b = words[i + best - 1].end;
        if (spans.length && a <= spans[spans.length - 1][1]) spans[spans.length - 1][1] = Math.max(b, spans[spans.length - 1][1]);
        else spans.push([a, b]);
        i += best - 1;
      }
    }
    var last = 0;
    spans.forEach(function (sp) {
      if (sp[0] > last) frag.appendChild(document.createTextNode(s.slice(last, sp[0])));
      var mark = document.createElement("mark");
      mark.textContent = s.slice(sp[0], sp[1]);
      frag.appendChild(mark);
      last = sp[1];
    });
    if (last < s.length) frag.appendChild(document.createTextNode(s.slice(last)));
    return frag;
  }

  window.BoardSearch = { buildIndex: buildIndex, search: search, highlight: highlight, _stem: stem, _parse: parse };
})();
