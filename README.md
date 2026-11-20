# ORED Federal Funding Newsboard

A one-page newsboard that keeps researchers and research administrators aware of federal funding guidance: what NIH, NSF, DOE, DOD and USDA are funding, White House actions that touch research, changes to the Uniform Guidance (2 CFR 200), agency policy notices, and what research-administration groups are saying about it all. Every Monday a GitHub job checks the official public sources, updates the board, and republishes the site.

This is a **prototype**. The idea is Liz Williamson's (Office for Research and Economic Development). It was built in The Grove Lab by Marc Watkins. It is **not an official University of Mississippi publication**; always confirm a requirement at its source link before acting on it.

## What is in this folder

```
ored-newsboard/
├── index.html                         the newsboard (Brief, Full board, For me, sections, search, settings)
├── assets/                            the page's scripts and styles
├── data/board.json                    this week's items, scores and summaries (written by the weekly job)
├── data/um-policies.json              University policy links used by the page
├── feed.xml                           Atom feed of newly seen items, for feed readers
├── refresh/refresh.py                 the weekly job: fetches sources, scores items, writes data/board.json and feed.xml
├── refresh/sources.json               the federal sources it checks
├── refresh/sources.others.json        the association sources (COGR, APLU, NIH Extramural Nexus, AIP FYI, …)
├── serve.py                           a small local server for running it on your own computer
├── .github/workflows/weekly-refresh.yml   the Monday job (refresh, then publish)
└── .gitignore
```

No build step and nothing to install. The weekly job uses only Python's standard library.

## Put it on GitHub Pages

You only need the GitHub website.

1. **Create the repository.** On GitHub, create a new repository (for example `ored-newsboard`). Make it **public**.
2. **Turn on Pages from Actions.** In the repository, click **Settings**, then **Pages** (in the "Code, planning, and automation" part of the sidebar). Under **Build and deployment**, set **Source** to **GitHub Actions**. You do not need to pick a template; this folder already has its workflow.
3. **Upload the files.** On the repository's main page, open **Add file → Upload files** and drag in *everything inside this folder* (not the folder itself). Below the file list, choose to commit directly to the **`main`** branch (not a new branch), then click the green button at the bottom.
   - **Important: the `.github` folder is hidden in Finder.** Press **Cmd + Shift + .** (period) in the Finder window to show hidden files *before* you drag, so `.github` and `.gitignore` come along.
   - Afterwards, check that the repository shows **`.github/workflows/weekly-refresh.yml`**. If it is missing, add it by hand: **Add file → Create new file**, type `.github/workflows/weekly-refresh.yml` as the name (the slashes make the folders), paste in the contents of that file from this folder, click **Commit changes…**, and commit directly to `main`.
   - The website accepts up to 100 files at a time; this folder has fewer than 20.
4. **Watch the first run.** Open the **Actions** tab. The upload starts a run called **Weekly refresh and publish**; on an upload it only publishes (the refresh step is skipped). A green check means it worked. To fetch fresh data right away, see *Run it by hand* below.
5. **Find the site address.** Go back to **Settings → Pages**; the address appears at the top (usually `https://<your-username>.github.io/ored-newsboard/`). It is also linked from the finished run on the Actions tab.

## Weekly updates

- The job runs every **Monday at 11:00 UTC** (early morning in Mississippi). It fetches the sources, keeps what it already knew (first-seen dates, summaries and sorting carry over from the committed `data/board.json`), commits the new `data/board.json` and `feed.xml`, and republishes the site.
- It **works with no keys at all**. Without an AI key the board simply has no AI summaries.
- **Run it by hand:** **Actions** tab → **Weekly refresh and publish** in the left sidebar → **Run workflow** → choose `main` → **Run workflow**. It takes a few minutes.
- **If it stops running:** GitHub turns off scheduled jobs in a public repository after **60 days with no activity**. To switch it back on: **Actions** tab → select **Weekly refresh and publish** in the left sidebar → **Enable workflow**. (The weekly commits normally count as activity, but check here if the board's date stops moving.)
- Uploading changed files to `main` republishes the site straight away, without a refresh.

## Optional: AI summaries

Each item can get a two-sentence plain-language summary and a "why it matters" line. Add **one** provider key as a repository secret: **Settings → Secrets and variables → Actions → Secrets tab → New repository secret**.

| Secret name | Provider |
|---|---|
| `ANTHROPIC_API_KEY` | Anthropic Claude |
| `OPENAI_API_KEY` | OpenAI |
| `GEMINI_API_KEY` | Google Gemini |

Optional repository variables (**Secrets and variables → Actions → Variables tab → New repository variable**):

- `NEWSBOARD_PROVIDER` — `anthropic`, `openai` or `gemini`, if you add more than one key.
- `NEWSBOARD_MODEL` — a specific model id; otherwise each provider's default is used.
- `NEWSBOARD_SITE_URL` — the site's full address ending in `/`, only if you want absolute links inside `feed.xml` (it works without it).

Summaries are written once per item and reused in later weeks. Items from sources that ask not to be summarised by AI (COGR) are never sent.

## Jev sorting

Each item is scored for **who it matters to** (faculty, research administrators, center staff, graduate students and postdocs), **research areas**, and whether it **needs action**. This uses Jev (TypeSafe AI) through the existing Jev Sandbox Worker, with no key needed in this repository, and only public item text is sent. If Jev cannot be reached, a transparent keyword scorer takes over and the item is marked accordingly. Scores are reused week to week, so a normal Monday only scores new items.

- **Turn it off:** add the repository variable `NEWSBOARD_JEV` with the value `off`.
- If the Worker moves or starts requiring a token, set the variable `JEV_WORKER_URL` and/or the secret `JEV_TOKEN`.

## Run it on your own computer

```bash
cd ored-newsboard
python3 serve.py            # then open http://127.0.0.1:8900/
python3 refresh/refresh.py  # fetch fresh data now (about two to four minutes)
```

With `serve.py` running, the **Keep it current** page can start a refresh from the browser and lets you try an AI key for one run without saving it anywhere. On GitHub Pages that button is not available; the weekly job does the work there.

## What is not finished

- AI summaries have **not yet run with a real key**; the code is tested with canned replies and against each provider's "bad key" response.
- The USDA NIFA news feed does not answer automated requests from some networks; NIFA funding is still covered through Grants.gov and the Federal Register.
- Print and screen-reader passes have not been done.
- Several sources (NCURA, SRAI, NORDP, FDP, OSTP, OMB memoranda and others) have no machine-readable feed, so they appear as link-only cards.
