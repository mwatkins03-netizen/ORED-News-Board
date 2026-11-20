/* "How to use this" (#/how): a short guide for faculty and researchers.
   Every label quoted here is the label used on screen; every place named links to its route. */
(function () {
  "use strict";

  var U = window.U, el = U.el;
  function NB() { return window.NB; }

  /* a quoted on-screen label, e.g. “Pin to briefing” */
  function q(text) { return el("span", { class: "how-label", text: text }); }
  function go(href, text) { return el("a", { href: href, text: text }); }

  function view() {
    var root = el("div", { class: "how" });
    root.appendChild(NB().pageHead("How to use this", "A two-minute guide for faculty and researchers."));

    var col = el("div", { class: "how-col" });
    root.appendChild(col);
    function sec(id, title, kids) {
      col.appendChild(el("section", { class: "how-sec", "aria-labelledby": id }, el("h2", { id: id, text: title }), kids));
    }

    sec("how-start", "Start here", el("ol", { class: "how-steps" },
      el("li", null, el("strong", null, "Read the ", go("#/brief", "Brief"), ". "), "It is a short weekly note with the federal funding changes most worth your time."),
      el("li", null, el("strong", null, "Make it about your work. "), "Open ", go("#/me", "For me"), " and tick your role, agencies and research areas. The list re-sorts as you go."),
      el("li", null, el("strong", { text: "Check the source before you act. " }), "Every item has a ", q("Read it at …"), " link to the official page.")));

    sec("how-read", "Pick how you want to read", [
      switchDiagram(),
      el("dl", { class: "how-list" },
        el("dt", null, go("#/brief", "Brief")), el("dd", { text: "A short note with this week's most important items." }),
        el("dt", null, go("#/", "Full board")), el("dd", { text: "Everything, in five sections, with filters." }),
        el("dt", null, go("#/me", "For me")), el("dd", { text: "The board sorted for your role and research." }))]);

    sec("how-labels", "What the labels mean", [
      el("dl", { class: "how-list" },
        el("dt", null, q("Needs action")), el("dd", { text: "Someone must do or change something, such as a new rule, form or deadline." }),
        el("dt", null, q("Good to know")), el("dd", { text: "Worth knowing about this week." }),
        el("dt", null, q("Background")), el("dd", { text: "Context only. Nothing needs to change." }),
        el("dt", null, q("Strong match"), " / ", q("Possible match")), el("dd", null, "How closely an item fits what you ticked in ", go("#/me", "For me"), "."),
        el("dt", null, q("New")), el("dd", { text: "Added since your last visit." }),
        el("dt", null, q("AI summary")), el("dd", { text: "A short summary written by AI. It is always labeled. Check it against the source." })),
      el("p", { class: "how-note", text: "These labels are estimates made by a computer, not rulings. When in doubt, read the source." })]);

    sec("how-find", "Find something specific", el("ul", { class: "how-bullets" },
      el("li", null, el("strong", { text: "The five sections: " }),
        go("#/section/priorities", "Agency priorities"), ", ", go("#/section/whitehouse", "White House"), ", ",
        go("#/section/uniform-guidance", "Uniform Guidance"), ", ", go("#/section/agency-notices", "Agency notices"), " and ",
        go("#/section/others", "What others say"), ". Each has filters: ", q("Filter by words"), ", ", q("Agency"), ", ", q("Topic"),
        ", ", q("Type"), ", ", q("Who it's for"), " and ", q("Research area"), "."),
      el("li", null, go("#/ask", "Ask the board"), ": type a question in your own words. Your question stays in your browser. Results show ",
        q("From the board"), " and ", q("University of Mississippi policy"), " pages."),
      el("li", null, "The ", go("#/section/uniform-guidance", "Uniform Guidance"), " section ends with ", q("Ten years of the Uniform Guidance"),
        ", a timeline of the federal grant rules.")));

    sec("how-keep", "Keep what matters", el("ol", { class: "how-steps" },
      el("li", null, "Press ", q("Pin to briefing"), " on any item. In the Brief it says ", q("Pin"), "."),
      el("li", null, "Open ", go("#/briefing", "My briefing"), " to see everything you pinned."),
      el("li", null, "Use ", q("Copy as text"), " to paste it into an email, or ", q("Print"), ".")));

    sec("how-current", "Stay current", el("ul", { class: "how-bullets" },
      el("li", null, q("Last updated"), " at the top shows when the board last checked its sources. It checks every week."),
      el("li", null, q("New"), " marks items added since your last visit."),
      el("li", null, go("#/alerts", "Get alerts"), " gives you a feed to add to Outlook or a feed reader.")));

    sec("how-act", "Before you act", el("ul", { class: "how-bullets" },
      el("li", { text: "Every item links to its official source. Read it there; that version counts." }),
      el("li", { text: "This board is a prototype and not an official University publication." }),
      el("li", null, "For questions about your own proposal or award, contact ", U.extLink(NB().ORED_URL, "ORED"), ".")));

    col.appendChild(el("p", { class: "how-print no-print" },
      el("button", { type: "button", class: "btn btn--secondary", text: "Print this page", onclick: function () { window.print(); } })));
    return root;
  }

  /* A small, non-interactive copy of the real three-way switch, drawn with the same styles. */
  function switchDiagram() {
    return el("div", { class: "how-switch", "aria-hidden": "true" },
      el("ul", { class: "views__list" },
        el("li", null, el("span", { class: "views__item is-current", text: "Brief" })),
        el("li", null, el("span", { class: "views__item", text: "Full board" })),
        el("li", null, el("span", { class: "views__item", text: "For me" }))),
      el("span", { class: "how-switch__note", text: "The switch at the top of every page" }));
  }

  window.HowTo = { view: view };
})();
