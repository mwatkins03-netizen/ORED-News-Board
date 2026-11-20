/* Small shared helpers. Every piece of feed text goes through el()/text nodes,
   never innerHTML, because board data comes from outside sources. */
(function () {
  "use strict";

  function el(tag, props) {
    var node = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (v === null || v === undefined || v === false) return;
        if (k === "class") node.className = v;
        else if (k === "text") node.textContent = String(v);
        else if (k === "dataset") Object.keys(v).forEach(function (d) { node.dataset[d] = v[d]; });
        else if (k.slice(0, 2) === "on" && typeof v === "function") node.addEventListener(k.slice(2), v);
        else node.setAttribute(k, v === true ? "" : String(v));
      });
    }
    for (var i = 2; i < arguments.length; i++) append(node, arguments[i]);
    return node;
  }

  function append(node, kid) {
    if (kid === null || kid === undefined || kid === false) return;
    if (Array.isArray(kid)) { kid.forEach(function (k) { append(node, k); }); return; }
    if (typeof kid === "string" || typeof kid === "number") node.appendChild(document.createTextNode(String(kid)));
    else node.appendChild(kid);
  }

  /* Only http(s) links from data are allowed. Anything else is shown as text. */
  function safeUrl(u) {
    if (typeof u !== "string") return null;
    var s = u.trim();
    if (!/^https?:\/\//i.test(s)) return null;
    try {
      var url = new URL(s);
      return (url.protocol === "http:" || url.protocol === "https:") ? url.href : null;
    } catch (e) { return null; }
  }

  function srOnly(text) { return el("span", { class: "sr-only", text: text }); }

  /* An outside link that opens in a new tab and says so to screen readers. */
  function extLink(url, label, cls) {
    var href = safeUrl(url);
    if (!href) return el("span", { class: cls || "" }, label);
    return el("a", { href: href, target: "_blank", rel: "noopener noreferrer", class: cls || "" },
      label, srOnly(" (opens in a new tab)"));
  }

  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  /* Parse "YYYY-MM-DD" as a local calendar date, and full ISO strings normally. */
  function parseDate(v) {
    if (!v || typeof v !== "string") return null;
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim());
    var d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(v);
    return isNaN(d.getTime()) ? null : d;
  }

  function fmtDate(v) {
    var d = v instanceof Date ? v : parseDate(v);
    if (!d) return null;
    return MONTHS[d.getMonth()] + " " + d.getDate() + ", " + d.getFullYear();
  }

  function fmtDateTime(v) {
    var d = v instanceof Date ? v : parseDate(v);
    if (!d) return null;
    var h = d.getHours(), mm = String(d.getMinutes()).padStart(2, "0");
    var ap = h >= 12 ? "PM" : "AM";
    h = h % 12 || 12;
    return fmtDate(d) + ", " + h + ":" + mm + " " + ap;
  }

  function isoDay(v) {
    var d = v instanceof Date ? v : parseDate(v);
    if (!d) return "";
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  /* localStorage can throw (private mode, blocked storage). Fail soft. */
  var store = {
    get: function (k, fallback) {
      try {
        var raw = window.localStorage.getItem(k);
        return raw === null ? fallback : JSON.parse(raw);
      } catch (e) { return fallback; }
    },
    set: function (k, v) {
      try { window.localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; }
    },
    remove: function (k) {
      try { window.localStorage.removeItem(k); } catch (e) { /* ignore */ }
    }
  };

  var session = {
    get: function (k) { try { return window.sessionStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { window.sessionStorage.setItem(k, v); } catch (e) { /* ignore */ } }
  };

  function str(v) { return typeof v === "string" ? v : (v === null || v === undefined ? "" : String(v)); }
  function arr(v) { return Array.isArray(v) ? v : []; }

  function plural(n, one, many) { return n + " " + (n === 1 ? one : (many || one + "s")); }

  window.U = {
    el: el, append: append, safeUrl: safeUrl, extLink: extLink, srOnly: srOnly,
    parseDate: parseDate, fmtDate: fmtDate, fmtDateTime: fmtDateTime, isoDay: isoDay,
    store: store, session: session, str: str, arr: arr, plural: plural
  };
})();
