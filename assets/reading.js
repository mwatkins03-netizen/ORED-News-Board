/* Three ways to read the board: Brief (#/brief), Full board (#/) and For me (#/me).
   This file holds Brief, For me, the visitor's choices and the local ranking.
   It uses helpers that app.js publishes on window.NB (read at call time, so load order is safe).
   Everything here runs in the browser; nothing a visitor picks is sent anywhere. */
(function () {
  "use strict";

  var U = window.U, el = U.el, str = U.str, arr = U.arr;
  function NB() { return window.NB; }

  var K = { me: "ored.me", focus: "ored.focus", view: "ored.view" };
  var DAY = 24 * 60 * 60 * 1000;

  /* ---------- taxonomy (all labels come from the board) ---------- */

  function taxonomy() {
    var t = NB().board() && NB().board().taxonomy;
    return {
      roles: arr(t && t.roles).filter(function (r) { return r && r.id; }),
      areas: arr(t && t.areas).filter(function (a) { return a && a.id; }),
      actionLevels: arr(t && t.actionLevels).filter(function (a) { return a && a.id; })
    };
  }
  function labelFrom(list, id) {
    var hit = list.filter(function (x) { return x.id === id; })[0];
    return hit && str(hit.label) ? str(hit.label) : humanize(id);
  }
  function humanize(id) { var s = String(id || "").replace(/[-_]+/g, " "); return s.charAt(0).toUpperCase() + s.slice(1); }
  function roleLabel(id) { return labelFrom(taxonomy().roles, id); }
  function areaLabel(id) { return labelFrom(taxonomy().areas, id); }

  function fitOf(it) { return it && it.fit && typeof it.fit === "object" ? it.fit : null; }
  function anyFit() { return NB().items().some(function (i) { return !!fitOf(i); }); }

  /* The action level as words, e.g. "Needs action", or null when the item has no score. */
  function actionLevel(it) {
    var f = fitOf(it);
    var id = f && f.action && f.action.level;
    if (!id) return null;
    return { id: id, label: labelFrom(taxonomy().actionLevels, id) };
  }
  function actionTag(it, cls) {
    var a = actionLevel(it);
    if (!a) return null;
    return el("span", { class: "action action--" + a.id + (cls ? " " + cls : ""), text: a.label });
  }

  /* ---------- the visitor's choices (this browser only) ---------- */

  function getMe() {
    var m = U.store.get(K.me, null);
    if (!m) {
      /* migrate the old "My focus" choices once */
      var f = U.store.get(K.focus, null);
      m = { roles: [], areas: [], agencies: arr(f && f.agencies), topics: arr(f && f.topics) };
      if (f) { U.store.set(K.me, m); U.store.remove(K.focus); }
    }
    return { roles: arr(m.roles), areas: arr(m.areas), agencies: arr(m.agencies), topics: arr(m.topics) };
  }
  function setMe(m) { U.store.set(K.me, m); }
  function hasChoices(m) { m = m || getMe(); return m.roles.length + m.areas.length + m.agencies.length + m.topics.length > 0; }

  /* ---------- the ranking ----------
     Every part is 0..1. "Match" parts count only for what the visitor picked:
       role   = highest probability among the chosen roles            (weight 3)
       area   = highest probability among the chosen research areas;
                an item's "all-fields" probability counts for everyone (weight 2.5)
       agency = 1 when the item's agency is one of the chosen agencies (weight 2)
       topic  = 1 when any chosen topic tag is on the item               (weight 1.5)
     match  = weighted average of the parts that apply.
     Then:  score = 0.65 * match + 0.25 * action + 0.10 * recency
       action  = act 1, know 0.5, background 0, times the model's confidence
                 (fit.action.level is already confidence-adjusted by the update; "raw" is never used)
       recency = halves every 14 days, counted from the board's update date.
     So a confident "Needs action" item that matches the person outranks a "Good to know"
     funding call of similar match.
     Strength in words: match >= 0.6 "Strong match", >= 0.35 "Possible match", else less likely. */
  var W = { role: 3, area: 2.5, agency: 2, topic: 1.5 };
  var ACTION_VALUE = { act: 1, know: 0.5, background: 0 };

  function scoreForMe(it, m) {
    var f = fitOf(it);
    var parts = {}, why = [];
    var sum = 0, wsum = 0;
    function add(name, value) { sum += W[name] * value; wsum += W[name]; parts[name] = value; }

    if (m.roles.length && f && f.roles) {
      var bestRole = 0, bestRoleId = null;
      m.roles.forEach(function (r) { var p = +f.roles[r] || 0; if (p > bestRole) { bestRole = p; bestRoleId = r; } });
      add("role", bestRole);
      m.roles.forEach(function (r) { if ((+f.roles[r] || 0) >= 0.5) why.push(roleLabel(r)); });
    }
    if (it.agency && m.agencies.indexOf(it.agency) !== -1) why.push(NB().agencyLabel(it.agency));
    if (m.agencies.length) add("agency", it.agency && m.agencies.indexOf(it.agency) !== -1 ? 1 : 0);
    if (m.areas.length && f && f.areas) {
      var bestArea = +f.areas["all-fields"] || 0, bestAreaId = bestArea >= 0.5 ? "all-fields" : null;
      m.areas.forEach(function (a) { var p = +f.areas[a] || 0; if (p > bestArea) { bestArea = p; bestAreaId = a; } });
      add("area", bestArea);
      m.areas.forEach(function (a) { if ((+f.areas[a] || 0) >= 0.5) why.push(areaLabel(a)); });
      if (bestAreaId === "all-fields" && why.indexOf(areaLabel("all-fields")) === -1) why.push(areaLabel("all-fields"));
    }
    if (m.topics.length) {
      var hits = arr(it.topics).filter(function (t) { return m.topics.indexOf(t) !== -1; });
      add("topic", hits.length ? 1 : 0);
      hits.forEach(function (t) { why.push(NB().topicLabel(t)); });
    }
    var match = wsum ? sum / wsum : 0;

    var action = 0;
    if (f && f.action && f.action.level in ACTION_VALUE) {
      var conf = typeof f.action.confidence === "number" ? f.action.confidence : 1;
      action = ACTION_VALUE[f.action.level] * conf;
      if (f.action.level === "act") why.push(labelFrom(taxonomy().actionLevels, "act"));
    }
    var ageDays = ageOf(it);
    var recency = Math.pow(0.5, (ageDays === null ? 60 : ageDays) / 14);

    var score = 0.65 * match + 0.25 * action + 0.10 * recency;
    var strength = match >= 0.6 ? "strong" : match >= 0.35 ? "possible" : "less";
    return { score: score, match: match, strength: strength, why: why, parts: parts };
  }

  /* days between the item's date and the board's update (not the visitor's clock) */
  function ageOf(it) {
    var d = NB().itemDate(it);
    if (!d) return null;
    var ref = NB().generatedAt() || new Date();
    return Math.max(0, (ref.getTime() - d.getTime()) / DAY);
  }

  /* ---------- near-duplicate series (item.series = { id, size, lead }) ---------- */

  function seriesId(it) { return it && it.series && it.series.id ? String(it.series.id) : null; }
  function seriesMembers(it) {
    var sid = seriesId(it);
    if (!sid) return [];
    return NB().items().filter(function (o) { return o !== it && seriesId(o) === sid; }).sort(NB().byNewest);
  }
  /* list: ranked [{ it, r }] -> one entry per series, at the position of its best-ranked member.
     The entry shows the series lead when it is in the list, else the best-ranked member. */
  function groupSeries(list) {
    var out = [], seen = {};
    list.forEach(function (x) {
      var sid = seriesId(x.it);
      if (!sid) { out.push(x); return; }
      if (seen[sid]) return;
      seen[sid] = true;
      var leadId = x.it.series.lead;
      var lead = list.filter(function (y) { return y.it.id === leadId; })[0] || x;
      out.push(lead);
    });
    return out;
  }
  function seriesDisclosure(it) {
    var others = seriesMembers(it);
    if (!others.length) return null;
    return el("details", { class: "series" },
      el("summary", null, "and " + U.plural(others.length, "related item")),
      el("ul", { class: "series__list" }, others.map(function (o) {
        var href = U.safeUrl(o.url) || U.safeUrl(o.source && o.source.url);
        var d = U.fmtDate(o.published);
        return el("li", null,
          href ? el("a", { href: href, target: "_blank", rel: "noopener noreferrer" }, str(o.title), U.srOnly(" (opens in a new tab)")) : str(o.title),
          d ? el("span", { class: "muted", text: " · " + d }) : null);
      })));
  }
  function seriesHint(it) {
    var n = it && it.series && +it.series.size;
    return n > 1 ? el("span", { class: "card__kind", text: "Part of a set of " + n + " similar items" }) : null;
  }

  function strength(it) { var m = getMe(); return hasChoices(m) ? scoreForMe(it, m).strength : "less"; }

  /* ---------- shared bits ---------- */

  var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function monthDay(d) { return d ? MONTHS[d.getMonth()] + " " + d.getDate() : ""; }
  function longDate(v) {
    var d = v instanceof Date ? v : U.parseDate(v);
    return d ? MONTHS[d.getMonth()] + " " + d.getDate() + ", " + d.getFullYear() : null;
  }

  /* First real sentence of official or AI text, as given; never rewritten.
     Leading headings and fragments ("Section 1.", "Sec. 2.", "Purpose and Policy.", anything
     under six words) are skipped, and the first sentence after them is used. */
  var ABBREV = /(^|\s)(no|sec|secs|dr|mr|ms|mrs|st|vs|etc|inc|corp|e\.g|i\.e|fig|vol|pp|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\.$/i;
  function sentences(t) {
    var out = [], start = 0, re = /[.!?]["'”’)]*(?=\s+["'“(A-Z0-9]|\s*$)/g, m;
    while ((m = re.exec(t))) {
      var end = m.index + m[0].length;
      var chunk = t.slice(start, end);
      /* not a boundary after single capital letters (U.S.) or common abbreviations */
      if (/(^|[\s.])[A-Z]\.$/.test(chunk) || ABBREV.test(chunk)) continue;
      out.push(chunk.trim());
      start = end;
    }
    if (start < t.length && t.slice(start).trim()) out.push(t.slice(start).trim());
    return out;
  }
  function isFragment(s) {
    if (/^(section|sec\.)\s*\d+[a-z]?\.?$/i.test(s)) return true;
    if (/^purpose( and policy)?\.?$/i.test(s)) return true;
    return s.split(/\s+/).length < 6;
  }
  function firstSentence(text) {
    var t = str(text).replace(/\s+/g, " ").trim();
    if (!t) return "";
    var all = sentences(t);
    var out = all.filter(function (x) { return !isFragment(x); })[0] || all[0] || t;
    /* no sentence end in sight: cut at a word boundary rather than run on (shortened, never reworded) */
    if (out.length > 240) out = out.slice(0, 200).replace(/\s+\S*$/, "") + "…";
    return out;
  }

  function agencyWords(it) {
    var names = NB().AGENCY_NAMES;
    if (it.agency) return names[it.agency] || it.agency;
    return str(it.source && it.source.name).split(" — ")[0] || "";
  }

  function sorterLine(it) {
    var f = fitOf(it);
    if (!f) return null;
    if (f.by === "jev") return "Sorted by Jev, a scoring model, during the weekly update.";
    if (f.by === "keywords") return "Sorted by keyword rules — a rougher guess.";
    return null;
  }

  /* ---------- Brief ---------- */

  function briefItems() {
    var b = NB().board();
    var brief = b && b.brief;
    var byId = NB().byId();
    var list = brief ? arr(brief.itemIds).map(function (id) { return byId[id]; }).filter(Boolean) : [];
    if (list.length) return { items: list.slice(0, 7), fresh: true, from: "brief" };
    var week = NB().items().filter(NB().inThisWeek).sort(NB().editorialSort);
    if (week.length) return { items: week.slice(0, 6), fresh: true, from: "editorial" };
    return { items: NB().items().slice().sort(NB().byNewest).slice(0, 4), fresh: false, from: "recent" };
  }

  function viewBrief() {
    var b = NB().board();
    var root = el("div", { class: "brief-page" });
    var col = el("div", { class: "brief-col" });
    root.appendChild(col);

    var pick = briefItems();
    var brief = b && b.brief;
    var weekOf = U.parseDate(brief && brief.weekOf);
    if (!weekOf) {
      var g = NB().generatedAt() || new Date();
      weekOf = new Date(g.getTime() - ((brief && brief.windowDays) || 7) * DAY + DAY);
    }

    col.appendChild(el("h1", { id: "page-title", tabindex: "-1", class: "brief-title", text: "The weekly brief" }));

    /* one row per series */
    pick.items = groupSeries(pick.items.map(function (it) { return { it: it }; })).map(function (x) { return x.it; });

    /* honest greeting: is everything really from this week? */
    var ages = pick.items.map(ageOf).filter(function (a) { return a !== null; });
    var allThisWeek = ages.length && ages.every(function (a) { return a <= 7; });
    var oldest = U.parseDate(brief && brief.oldestDate);
    if (!oldest) {
      pick.items.forEach(function (it) { var d = U.parseDate(it.published); if (d && (!oldest || d < oldest)) oldest = d; });
    }
    var sentences = pick.items.map(function (it) { return oneLine(it).text; });
    var words = pick.items.map(function (it) { return str(it.title); }).concat(sentences).join(" ").split(/\s+/).length;
    var minutes = Math.max(1, Math.round(words / 200));
    col.appendChild(el("p", { class: "brief-greeting" },
      !pick.fresh ? "Week of " + longDate(weekOf) + " — a quiet week. Nothing new came in, so here are the most recent items."
        : allThisWeek || !oldest ? "Week of " + longDate(weekOf) + " — here is what changed."
        : "Week of " + longDate(weekOf) + " — a quiet week, so this note reaches back to " + monthDay(oldest) + "."));
    col.appendChild(el("p", { class: "brief-meta" },
      U.plural(pick.items.length, "item") + ", about a " + minutes + "-minute read.",
      pick.from === "brief" && brief && brief.by === "jev" ? " Picked with help from Jev, a scoring model." :
        pick.from === "brief" && brief && brief.by === "keywords" ? " Picked by keyword rules." : ""));

    if (!pick.items.length) {
      col.appendChild(el("p", { class: "brief-text", text: "The board has no items yet. Once the weekly check runs, the brief will appear here." }));
    }

    var ol = el("ol", { class: "brief-items" });
    pick.items.forEach(function (it, n) {
      var line = oneLine(it);
      var id = "bi-" + n;
      var labelBits = [actionTag(it, "action--brief")];
      ol.appendChild(el("li", { class: "brief-item" },
        el("article", { "aria-labelledby": id },
          labelBits[0] ? el("p", { class: "brief-item__label" }, labelBits) : null,
          (function () { var a = ageOf(it); return a !== null && a > 7 && longDate(it.published) ? el("p", { class: "brief-item__from", text: "From " + monthDay(U.parseDate(it.published)) }) : null; })(),
          el("h2", { class: "brief-item__title", id: id, text: str(it.title) }),
          line.text ? el("p", { class: "brief-item__text" }, line.ai ? el("span", { class: "brief-item__ai", text: line.ai + ": " }) : null, line.text) : null,
          el("p", { class: "brief-item__meta" },
            [agencyWords(it), longDate(it.published) ? (pick.fresh ? longDate(it.published) : "published " + longDate(it.published)) : null].filter(Boolean).join(" · ")),
          el("p", { class: "brief-item__links" }, NB().sourceLink(it), quietPin(it)),
          seriesDisclosure(it))));
    });
    col.appendChild(ol);

    col.appendChild(el("p", { class: "brief-end", text: "That's it for this week." }));
    col.appendChild(el("ul", { class: "brief-next" },
      el("li", null, el("a", { href: "#/", text: "See everything on the full board" })),
      el("li", null, el("a", { href: "#/me", text: "Make it about my work" })),
      el("li", null, el("a", { href: "#/ask", text: "Have a question? Ask the board" })),
      el("li", null, el("a", { href: "#/how", text: "New here? How to use this" }))));
    col.appendChild(el("p", { class: "print-only brief-print-note", text: "From the Federal Funding Newsboard, an unofficial prototype. Verify everything against the linked source." }));
    return root;
  }

  /* One sentence: the AI summary when present (labeled), else the first sentence of the official text. */
  function oneLine(it) {
    var s = it.summary;
    if (s && str(s.text)) return { text: firstSentence(s.text), ai: NB().aiLabel(s).replace(/ — check the source$/, "") };
    return { text: firstSentence(it.abstract), ai: null };
  }

  function quietPin(it) {
    var btn = el("button", { type: "button", class: "linkbtn brief-pin" });
    function paint() {
      var p = NB().isPinned(it.id);
      btn.setAttribute("aria-pressed", p ? "true" : "false");
      btn.textContent = p ? "Pinned" : "Pin";
      btn.setAttribute("aria-label", (p ? "Pinned to your briefing: " : "Pin to your briefing: ") + str(it.title));
    }
    paint();
    btn.addEventListener("click", function () { NB().togglePin(it); paint(); });
    return btn;
  }

  /* ---------- For me ---------- */

  /* Side by side on wide screens: choices (left, sticky) and results (right) in one CSS grid.
     DOM order is choices first, then results, in every layout. Below 1000px it becomes one
     column with the choices folded into a "Your choices: … — change" summary. */
  var WIDE = "(min-width: 1000px)";

  function viewMe() {
    var root = el("div", { class: "me" });
    root.appendChild(NB().pageHead("For me", "The board, sorted for your role and research. Tick what fits you and the list beside it re-sorts as you go."));
    var m = getMe();
    var tx = taxonomy();
    var fitAvailable = anyFit();
    var wideMq = window.matchMedia ? window.matchMedia(WIDE) : null;
    function isWide() { return !!(wideMq && wideMq.matches); }

    var layout = el("div", { class: "me-layout" });
    root.appendChild(layout);

    /* ---- left: choices ---- */
    var side = el("aside", { class: "me-side", "aria-labelledby": "me-side-h" });
    var setup = el("details", { class: "me-setup" });
    setup.open = isWide() || !hasChoices(m);
    var summary = el("summary", { class: "me-setup__summary" });
    setup.appendChild(summary);
    var form = el("form", { class: "me-setup__form", onsubmit: function (e) { e.preventDefault(); } });
    setup.appendChild(form);
    side.appendChild(setup);
    layout.appendChild(side);

    form.appendChild(el("h2", { class: "me-side__h", id: "me-side-h", text: "Your choices" }));
    form.appendChild(el("p", { class: "me-side__privacy", text: "These choices stay in this browser and are never sent anywhere." }));

    var countEls = {};
    function group(name, title, options, chosen, collapsible) {
      var count = el("span", { class: "me-group__count" });
      countEls[name] = { el: count, total: options.length };
      var list = el("ul", { class: "checks__list me-group__list" }, options.map(function (o, i) {
        var id = "me-" + name + "-" + i;
        var input = el("input", { type: "checkbox", id: id, name: name, value: o.id });
        input.checked = chosen.indexOf(o.id) !== -1;
        input.addEventListener("change", save);
        return el("li", null, input, el("label", { for: id }, el("span", { class: "me-opt", text: o.label }),
          o.note ? el("span", { class: "me-opt__note", text: o.note }) : null));
      }));
      var fs = el("fieldset", { class: "checks me-group" }, el("legend", { class: collapsible ? "sr-only" : "" }, title, " ", count), list);
      if (!collapsible) return fs;
      /* long groups fold away; they open when something in them is already picked */
      var d = el("details", { class: "me-group__fold" }, el("summary", null, el("span", { class: "me-group__title", text: title }), " ", count.cloneNode(true)), fs);
      d.open = chosen.length > 0;
      countEls[name].alt = d.querySelector("summary .me-group__count");
      return d;
    }

    if (tx.roles.length) form.appendChild(group("role", "Your role", tx.roles.map(function (r) { return { id: r.id, label: str(r.label) || humanize(r.id) }; }), m.roles, false));
    var names = NB().AGENCY_NAMES;
    form.appendChild(group("agency", "Agencies", Object.keys(names).map(function (c) { return { id: c, label: NB().agencyLabel(c), note: c === "EOP" ? "" : names[c] }; }), m.agencies, false));
    if (tx.areas.length) form.appendChild(group("area", "Research areas", tx.areas.map(function (a) { return { id: a.id, label: str(a.label) || humanize(a.id) }; }), m.areas, true));
    var counts = {};
    NB().items().forEach(function (i) { arr(i.topics).forEach(function (t) { if (typeof t === "string" && t) counts[t] = (counts[t] || 0) + 1; }); });
    m.topics.forEach(function (t) { counts[t] = counts[t] || 0; });
    var topicIds = Object.keys(counts).sort(function (a, b) { return NB().topicLabel(a).localeCompare(NB().topicLabel(b)); });
    if (topicIds.length) form.appendChild(group("topic", "Topics", topicIds.map(function (t) { return { id: t, label: NB().topicLabel(t) }; }), m.topics, true));

    var saved = el("p", { class: "save-stamp" });
    var clear = el("button", { type: "button", class: "btn btn--secondary", text: "Clear my choices" });
    clear.addEventListener("click", function () {
      form.querySelectorAll("input[type=checkbox]").forEach(function (i) { i.checked = false; });
      save();
      saved.textContent = "Cleared. Nothing is saved now.";
    });
    form.appendChild(el("div", { class: "me-side__actions" }, clear, saved));
    if (!tx.roles.length || !tx.areas.length || !fitAvailable) {
      form.appendChild(el("p", { class: "notice", text: "Sorting by role and research area is not available yet, because this week's board has not been scored. For now, this list uses your agencies and topics only." }));
    }

    /* ---- right: results ---- */
    var main = el("section", { class: "me-main", "aria-labelledby": "me-main-h" });
    main.appendChild(el("h2", { class: "sr-only", id: "me-main-h", text: "Your sorted list" }));
    var live = el("p", { class: "me-live", role: "status", "aria-live": "polite" });
    main.appendChild(live);
    var results = el("div", { class: "me-results" });
    main.appendChild(results);
    layout.appendChild(main);
    main.insertBefore(el("p", { class: "print-only me-print-choices" }), live);

    function current() {
      var get = function (n) { return Array.from(form.querySelectorAll("input[name=" + n + "]:checked")).map(function (i) { return i.value; }); };
      return { roles: get("role"), agencies: get("agency"), areas: get("area"), topics: get("topic") };
    }
    function choiceWords(mm) {
      var bits = [];
      if (mm.roles.length) bits.push(mm.roles.map(roleLabel).join(", "));
      if (mm.agencies.length) bits.push(mm.agencies.map(NB().agencyLabel).join(", "));
      if (mm.areas.length) bits.push(mm.areas.map(areaLabel).join(", "));
      if (mm.topics.length) bits.push(U.plural(mm.topics.length, "topic"));
      return bits.length ? bits.join(" · ") : "none yet";
    }
    function paintSummary(mm) {
      summary.textContent = "";
      U.append(summary, [el("strong", { text: "Your choices: " }), choiceWords(mm), el("span", { class: "me-setup__change", text: " — change" })]);
      var pc = main.querySelector(".me-print-choices");
      if (pc) pc.textContent = "Sorted for: " + choiceWords(mm);
      Object.keys(countEls).forEach(function (k) {
        var n = (mm[k === "role" ? "roles" : k === "agency" ? "agencies" : k === "area" ? "areas" : "topics"] || []).length;
        var t = n ? "(" + n + " selected)" : "";
        countEls[k].el.textContent = t;
        if (countEls[k].alt) countEls[k].alt.textContent = t;
      });
    }
    function save() {
      var mm = current();
      setMe(mm);
      paintSummary(mm);
      saved.textContent = "Saved in this browser.";
      /* re-rank beside the box without moving focus or the page */
      var y = window.scrollY;
      paintResults(mm);
      window.scrollTo(0, y);
    }
    if (wideMq && wideMq.addEventListener) {
      wideMq.addEventListener("change", function () { setup.open = isWide() || !hasChoices(current()); });
    }
    paintSummary(m);
    paintResults(m);

    function paintResults(mm) {
      results.textContent = "";
      if (!hasChoices(mm)) {
        live.textContent = "No choices yet. Showing the newest items.";
        var recent = NB().items().filter(function (it) { var a = ageOf(it); return a !== null && a <= 14; }).sort(NB().editorialSort);
        if (recent.length < 8) recent = NB().items().slice().sort(NB().byNewest);
        var rows = groupSeries(recent.map(function (it) { return { it: it, r: { strength: null, why: [] } }; })).slice(0, 8);
        results.appendChild(el("div", { class: "me-empty" },
          el("p", { class: "me-empty__lead", text: "Pick a role or a research area to sort the board for you." }),
          el("p", { class: "me-empty__sub", text: "Until then, here is what is newest on the board, policy changes first." })));
        results.appendChild(el("section", { class: "block", "aria-labelledby": "me-new-h" },
          el("div", { class: "block__head" }, el("h2", { id: "me-new-h", text: "Newest on the board" })),
          el("ul", { class: "me-list" }, rows.map(function (x) { return meRow(x, false); }))));
        return;
      }
      var scored = NB().items().map(function (it) { return { it: it, r: scoreForMe(it, mm) }; });
      /* matches by score, one row per near-duplicate series */
      var allMatches = scored.filter(function (x) { return x.r.strength !== "less"; }).sort(function (a, b) { return b.r.score - a.r.score; });
      var matches = groupSeries(allMatches);
      var rest = scored.filter(function (x) { return x.r.strength === "less"; }).sort(function (a, b) { return NB().byNewest(a.it, b.it); });
      var strong = allMatches.filter(function (x) { return x.r.strength === "strong"; }).length;
      live.textContent = U.plural(allMatches.length, "match", "matches") + ", " + strong + " strong.";

      var jev = scored.filter(function (x) { var f = fitOf(x.it); return f && f.by === "jev"; }).length;
      var kw = scored.filter(function (x) { var f = fitOf(x.it); return f && f.by === "keywords"; }).length;
      if (jev || kw) {
        results.appendChild(el("p", { class: "me-note" },
          jev ? U.plural(jev, "item was", "items were") + " sorted by Jev, a scoring model, during the weekly update. " : "",
          kw ? U.plural(kw, "item was", "items were") + " sorted by keyword rules — a rougher guess. " : "",
          "Each item below says which."));
      }

      /* top five: best scores from the last 14 days, widened to 30, then to everything */
      function within(days) { return matches.filter(function (x) { var a = ageOf(x.it); return a !== null && a <= days; }); }
      var pool = within(14);
      if (pool.length < 5) pool = within(30);
      var top = pool.slice(0, 5);
      matches.forEach(function (x) { if (top.length < 5 && top.indexOf(x) === -1) top.push(x); });
      var more = matches.filter(function (x) { return top.indexOf(x) === -1; });
      var topThisWeek = top.length && top.every(function (x) { var a = ageOf(x.it); return a !== null && a <= 7; });

      results.appendChild(el("section", { class: "block", "aria-labelledby": "me-top-h" },
        el("div", { class: "block__head" }, el("h2", { id: "me-top-h", text: topThisWeek ? "Your top five this week" : "Your top five right now" }),
          el("p", { class: "block__count", text: allMatches.length ? U.plural(allMatches.length, "match", "matches") + " in all" : "" })),
        top.length ? el("ol", { class: "me-list me-list--top" }, top.map(function (x) { return meRow(x, true); }))
          : el("p", { class: "empty", text: "Nothing on the board matches your choices yet. Try adding an agency or a broader research area." })));

      if (more.length) {
        results.appendChild(el("section", { class: "block", "aria-labelledby": "me-more-h" },
          el("div", { class: "block__head" }, el("h2", { id: "me-more-h", text: "More that match you" })),
          el("ul", { class: "me-list" }, more.map(function (x) { return meRow(x, false); }))));
      }
      if (rest.length) {
        results.appendChild(el("details", { class: "me-rest block" },
          el("summary", null, "Less likely to matter to you (" + rest.length + ")"),
          el("ul", { class: "me-list me-list--rest" }, rest.map(function (x) { return meRow(x, false); }))));
      }
    }
    return root;
  }

  function meRow(x, big) {
    var it = x.it, r = x.r;
    var href = U.safeUrl(it.url) || U.safeUrl(it.source && it.source.url);
    var title = href ? el("a", { href: href, target: "_blank", rel: "noopener noreferrer" }, str(it.title), U.srOnly(" (opens in a new tab)")) : str(it.title);
    var words = r.strength === "strong" ? "Strong match" : r.strength === "possible" ? "Possible match" : "Less likely match";
    var meta = [NB().agencyLabel(it.agency) || agencyWords(it), U.fmtDate(it.published), NB().kindLabel(it.kind)].filter(Boolean).join(" · ");
    return el("li", { class: "me-row" + (big ? " me-row--big" : "") },
      el("p", { class: "me-row__tags" }, r.strength ? el("span", { class: "strength strength--" + r.strength, text: words }) : null, actionTag(it),
        NB().isNew(it) ? el("span", { class: "marker marker--new", text: "New" }) : null),
      el(big ? "h3" : "p", { class: "me-row__title" }, title),
      el("p", { class: "me-row__meta", text: meta }),
      r.why.length ? el("p", { class: "me-row__why" }, el("strong", { text: "Why you are seeing this: " }), r.why.join(" · ")) : null,
      sorterLine(it) ? el("p", { class: "me-row__sorter", text: sorterLine(it) }) : null,
      seriesDisclosure(it),
      el("div", { class: "me-row__actions" }, NB().pinButton(it, true)));
  }

  /* ---------- the view switch ---------- */

  var VIEWS = { brief: "#/brief", full: "#/", me: "#/me" };
  function savedView() { var v = U.store.get(K.view, null); return VIEWS[v] ? v : null; }
  function rememberView(v) { if (VIEWS[v]) U.store.set(K.view, v); }
  function landingHash() { return VIEWS[savedView() || "brief"]; }

  window.Reading = {
    viewBrief: viewBrief, viewMe: viewMe,
    getMe: getMe, hasChoices: hasChoices, strength: strength, scoreForMe: scoreForMe,
    actionTag: actionTag, actionLevel: actionLevel, seriesHint: seriesHint, roleLabel: roleLabel, areaLabel: areaLabel,
    taxonomy: taxonomy, anyFit: anyFit, fitOf: fitOf,
    savedView: savedView, rememberView: rememberView, landingHash: landingHash
  };
})();
