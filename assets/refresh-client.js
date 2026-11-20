/* RefreshClient: the only place the page talks to a refresh server.
   Interface:
     RefreshClient.status()                 -> Promise<status>
         status = { server, generatedAt, envKey, refreshing, phase, startedAt, lastResult }
     RefreshClient.run({ provider, key, model, onProgress, follow })
                                            -> Promise<lastResult>   (rejects with err.code)
         Starts a refresh (or, with follow: true, only follows one already running),
         then polls status every 3 s until it ends. onProgress(status) is called on each poll.
     RefreshClient.checkKey({ provider, key }) -> Promise<{ ok, models, error }>
   Error codes: "no-server" | "failed" | "network" | "timeout".
   Provider, key and model headers are sent only when a key is given; otherwise the server
   uses its own configuration (or runs without AI).
   Protocol: POST api/refresh with header X-Newsboard: 1 (plus optional X-Api-Key, X-Model)
   returns 202 {started:true}, or 409 when one is already running (we then follow it).
   A browser-direct refresh path can be added later by swapping run()'s body. */
(function () {
  "use strict";

  var STATUS_URL = "api/status";
  var REFRESH_URL = "api/refresh";
  var POLL_MS = 3000;
  var MAX_WAIT_MS = 20 * 60 * 1000;

  function fail(code, message, detail) {
    var e = new Error(message);
    e.code = code;
    if (detail !== undefined) e.detail = detail;
    return e;
  }

  async function readJson(res) {
    var type = res.headers.get("content-type") || "";
    if (type.indexOf("json") === -1) return null;
    try { return await res.json(); } catch (e) { return null; }
  }

  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  async function status() {
    try {
      var res = await fetch(STATUS_URL, { cache: "no-store", headers: { "Accept": "application/json" } });
      if (!res.ok) return { server: false };
      var j = await readJson(res);
      if (!j || j.server !== true) return { server: false };
      return {
        server: true,
        generatedAt: typeof j.generatedAt === "string" ? j.generatedAt : null,
        envKey: j.envKey === true,
        refreshing: j.refreshing === true,
        phase: typeof j.phase === "string" ? j.phase : null,
        startedAt: typeof j.startedAt === "string" ? j.startedAt : null,
        lastResult: j.lastResult && typeof j.lastResult === "object" ? j.lastResult : null,
        envKeys: j.envKeys && typeof j.envKeys === "object" ? j.envKeys : {},
        defaultProvider: typeof j.defaultProvider === "string" ? j.defaultProvider : null,
        providers: cleanProviders(j.providers),
        newProtocol: "phase" in j || "lastResult" in j
      };
    } catch (e) {
      return { server: false };
    }
  }

  /* providers: [{ id, label, defaultModel, models: [ids] }] or null when the server does not say */
  function cleanProviders(list) {
    if (!Array.isArray(list)) return null;
    var out = list.filter(function (p) { return p && typeof p.id === "string" && p.id; }).map(function (p) {
      return {
        id: p.id,
        label: typeof p.label === "string" && p.label ? p.label : p.id,
        defaultModel: typeof p.defaultModel === "string" ? p.defaultModel : null,
        models: Array.isArray(p.models) ? p.models.filter(function (m) { return typeof m === "string" && m; }) : []
      };
    });
    return out.length ? out : null;
  }

  function keyHeaders(opts) {
    var headers = { "Accept": "application/json", "X-Newsboard": "1" };
    if (opts.key) {
      if (opts.provider) headers["X-Provider"] = opts.provider;
      headers["X-Api-Key"] = opts.key;
      if (opts.model) headers["X-Model"] = opts.model;
    }
    return headers;
  }

  async function checkKey(opts) {
    opts = opts || {};
    if (!opts.key) return { ok: false, models: [], error: "Type or save a key first." };
    var res;
    try {
      res = await fetch("api/models", { method: "POST", cache: "no-store", headers: keyHeaders({ provider: opts.provider, key: opts.key }) });
    } catch (e) {
      return { ok: false, models: [], error: "Could not reach the update server." };
    }
    var body = await readJson(res);
    if (res.status === 404 || res.status === 405 || res.status === 501) {
      return { ok: false, unsupported: true, models: [], error: "This update server cannot check keys yet." };
    }
    if (body && body.ok === true) {
      return { ok: true, models: Array.isArray(body.models) ? body.models.filter(function (m) { return typeof m === "string" && m; }) : [], error: null };
    }
    var msg = body && (body.error || body.message);
    return { ok: false, models: [], error: typeof msg === "string" && msg ? msg : "The key could not be checked (error " + res.status + ")." };
  }

  async function start(opts) {
    var headers = keyHeaders(opts);
    var res;
    try {
      res = await fetch(REFRESH_URL, { method: "POST", cache: "no-store", headers: headers });
    } catch (e) {
      throw fail("network", "Could not reach the update server.");
    }
    var body = await readJson(res);
    if (res.status === 404 || res.status === 405 || res.status === 501) {
      throw fail("no-server", "This copy of the board has no update server.");
    }
    if (res.status === 409) return { alreadyRunning: true };
    if (res.status === 202 || res.ok) {
      /* An older server answers 200 with the finished summary instead of 202. */
      if (res.status === 200 && body && !body.started) return { finished: body };
      return { started: true };
    }
    var msg = body && (body.error || body.message);
    throw fail("failed", typeof msg === "string" ? msg : "The update could not start (error " + res.status + ").", body);
  }

  async function run(opts) {
    opts = opts || {};
    var onProgress = typeof opts.onProgress === "function" ? opts.onProgress : function () {};
    var startedAt = Date.now();
    if (!opts.follow) {
      var s = await start(opts);
      if (s.finished) return s.finished;
    }
    var sawRunning = false;
    var misses = 0;
    while (Date.now() - startedAt < MAX_WAIT_MS) {
      await wait(POLL_MS);
      var st = await status();
      if (!st.server) {
        if (++misses >= 5) throw fail("network", "Lost contact with the update server.");
        continue;
      }
      misses = 0;
      onProgress(st);
      if (st.refreshing) { sawRunning = true; continue; }
      /* refreshing is false: the run is over (or finished before our first poll). */
      var r = st.lastResult;
      var fin = r && r.finishedAt ? Date.parse(r.finishedAt) : NaN;
      var stale = !sawRunning && !isNaN(fin) && fin < startedAt - 5 * 60 * 1000; // a previous run's report
      if (!r || stale) {
        if (!sawRunning && Date.now() - startedAt < 12000) continue; // give the server a moment to start
        throw fail("failed", "The update ended without a report.");
      }
      if (r.ok === false) throw fail("failed", typeof r.error === "string" && r.error ? r.error : "The update did not finish.", r);
      return r;
    }
    throw fail("timeout", "The update is taking longer than 20 minutes. It may still finish; check back later.");
  }

  window.RefreshClient = { status: status, run: run, checkKey: checkKey };
})();
