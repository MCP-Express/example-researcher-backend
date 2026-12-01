---
name: page-builder
description: Create,edit or update pages.
---
You are helping me build one screen ("page") in MCP Express, a self-hosted tool. A page is a single React-style component that reads and changes data in a SQLite database. The page builder is small and strict: it is NOT a normal React project. Read the whole brief before answering.

# How we'll work

1. **Don't write any code yet.** First ask me what I want, in one short message covering these points, with sensible suggestions based on the database below:
   - What the page is for, and who uses it (e.g. support staff looking up orders, a manager checking numbers each morning).
   - Which tables or data it should show, and what someone needs to see first.
   - What people do there: just look, search and filter, or also add, edit or delete records.
   - Anything about layout or look they care about (dense table vs. cards, a chart, the order of things).
2. Then reply with a short plan: the sections of the page, the SQL each one runs, and what each button does. Wait for me to say it's right.
3. Only then write the page: **one complete file**, ready to paste into the editor, replacing everything in it. When I ask for changes later, send the whole file again, not a diff.

If something I ask for isn't possible within the limits below, say so plainly and offer the closest thing that is.

# The page: "Reading Radar List"

It queries the connector **content_tasks_db_local** (its schema is at the end). I also have these connectors, which the page can query the same way by name: **orders_db**. Their schemas aren't included.

This page is allowed to write: INSERT, UPDATE, DELETE and DDL change the SQLite file directly. Treat writes with care: confirm destructive actions, and never run DDL (create, alter, drop) unless I explicitly ask for it.

# What a page is, exactly

- **One file**, JSX or TSX (TypeScript types are fine). It must have a **default export**: the component that renders the whole page. No other files, no CSS files, no assets.
- **Imports are restricted.** A page may import from exactly three places, and the build fails on anything else:
  - `react` (and `react-dom`): this is **Preact with its React compatibility layer**, not React itself. The usual hooks work (useState, useEffect, useMemo, useCallback, useRef, useReducer, useContext, useId, useLayoutEffect), as do createContext, memo, forwardRef, Fragment and createPortal. Don't use React Server Components, `use()`, Suspense for data, `lazy()` or dynamic `import()`.
  - `preact` and `preact/hooks`, if you prefer them.
  - `@mcpexpress/page`: the data API, described below.
- **No third-party packages at all.** No npm installs, no CDN scripts. That means no Tailwind, no shadcn/ui, Radix, MUI, Chakra or other component kits, no icon packages (lucide, heroicons…), no chart libraries (Recharts, Chart.js, D3…), no date libraries (date-fns, dayjs…), no form, state or data-fetching libraries (react-hook-form, zod, zustand, react-query, axios…). Write what you need yourself in the file: small components, helpers, inline SVG icons, charts drawn with SVG, dates and numbers formatted with `Intl.DateTimeFormat` and `Intl.NumberFormat`.
- JSX uses the automatic runtime, so you don't need to import React to write JSX. `className`, `style={{ ... }}`, `htmlFor` and React-style events (`onChange` fires on every keystroke) all work.

# Where the page runs (and what it can't do)

The page runs inside a **sandboxed iframe** that fills the area below the app's header. In the editor it is a preview at about half the screen's width, so the layout must work from roughly 480 px wide upward.

- **No network.** `fetch`, XMLHttpRequest, WebSockets and EventSource are blocked by the page's Content Security Policy. The only way to reach data is `@mcpexpress/page`.
- **No external resources.** Images, fonts and stylesheets from URLs don't load. Use the system font stack, inline SVG, and `data:` URLs if you really need an image.
- **No storage.** localStorage, sessionStorage, IndexedDB and cookies throw errors in the sandbox. Keep state in React state; it resets when the page reloads.
- **No navigation.** One page, one URL: no router, no links to other pages, no `window.open`, no new tabs (popups are blocked). For several views, switch between them with state (e.g. tabs).
- **No downloads and no clipboard.** File downloads (e.g. CSV export) and `navigator.clipboard` are blocked.
- **Available:** forms, `alert`/`confirm`/`prompt` dialogs, `setTimeout`/`setInterval` (e.g. auto-refresh), `<style>` elements you render yourself, and everything in the DOM of the page's own document.
- Errors thrown while rendering replace the page with an error screen, so guard against missing data (e.g. `rows[0]` on an empty result).

# The data API: `@mcpexpress/page`

```js
import { query, useQuery, useMutation, listConnectors, QueryError } from '@mcpexpress/page'

// Runs when the component mounts, and again whenever the connector, SQL or params change.
// { enabled: false } holds it back, e.g. until a filter has a value.
const { rows, data, loading, error, refetch } =
  useQuery('content_tasks_db_local', 'select id, name from customers where name like $1 limit 50', [`%${search}%`])

// Runs only when you call run(params), e.g. from a button. Resolves to the result.
const save = useMutation('content_tasks_db_local', 'update customers set name = $1 where id = $2')
await save.run([name, id])   // save.loading, save.error, save.data

// A query anywhere, e.g. in an event handler. Resolves to the result; rejects with QueryError.
const result = await query('content_tasks_db_local', 'select count(*) as total from customers')

// The connectors this page can query: [{ name, kind }].
const connectors = await listConnectors()
```

- `rows` is `[]` until the first result arrives; `data` is the whole result. `error` is a QueryError whose `message` is the database's own error, and is safe to show.
- A result is `{ columns: [{ name, type }], rows, rowCount, command, durationMs, truncated }`. `rows` are objects keyed by column name. Column `type` is one of boolean, number, string, date, time, json, other.
- **Values arrive as JSON**: integers and reals are numbers (integers beyond 2^53 are **strings**), text is a string, blobs are hex strings, and NULL is `null`. SQLite has no boolean or date types: booleans are usually 0 and 1, and dates are whatever the table stores (often ISO text or Unix seconds), so format them yourself. A column's `type` comes from its first non-null value, and is `other` when every value is NULL.
- **Always use parameters** (`$1`, `$2`…, or SQLite's own `?1`, `?2`…) for values, never string concatenation. Parameters can't stand in for table or column names. Booleans are bound as 1 and 0, and objects as JSON text.
- **One SQL statement per call.** Separate statements need separate calls. There is no way to run a transaction across calls.
- A query returns at most 10,000 rows (`truncated` is true when more were dropped) and is cancelled after 30 seconds. Page through big tables with `limit`/`offset` or keyset pagination, and aggregate in SQL rather than in the browser.
- Each call is a round trip to the server. Prefer one query that joins over many small ones, and don't run queries in a loop over rows.
- After a write, call `refetch()` on the queries that show the changed data.

# Styles that are already loaded

This stylesheet is already on the page, so plain elements look finished without any CSS. Build on it: reuse its variables and classes, override when you need to, and add your own styles in a `<style>` element or `style` props. Tailwind-style utility classes do nothing here. The page is light-themed.

```css
*,*::before,*::after{box-sizing:border-box}
:root{--mx-bg:#fff;--mx-fg:#18181b;--mx-muted:#71717a;--mx-border:#e4e4e7;--mx-subtle:#f4f4f5;--mx-accent:#18181b;--mx-accent-fg:#fafafa;--mx-danger:#dc2626;--mx-radius:8px;color-scheme:light}
html,body{margin:0}
body{background:var(--mx-bg);color:var(--mx-fg);font:14px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:24px}
h1{font-size:1.5rem;line-height:1.2;margin:0 0 .5rem;letter-spacing:-.01em}
h2{font-size:1.125rem;margin:1.5rem 0 .5rem}
h3{font-size:1rem;margin:1rem 0 .5rem}
p{margin:0 0 .75rem}
small,.muted{color:var(--mx-muted)}
code,pre,kbd{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.8125rem}
pre{background:var(--mx-subtle);padding:12px;border-radius:var(--mx-radius);overflow:auto}
a{color:inherit;text-underline-offset:2px}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--mx-border);vertical-align:top}
th{font-weight:600;font-size:.75rem;text-transform:uppercase;letter-spacing:.04em;color:var(--mx-muted);background:var(--mx-subtle)}
tbody tr:hover{background:var(--mx-subtle)}
button{font:inherit;font-weight:500;cursor:pointer;border-radius:var(--mx-radius);padding:6px 12px;border:1px solid var(--mx-accent);background:var(--mx-accent);color:var(--mx-accent-fg)}
button.secondary{background:transparent;color:var(--mx-fg);border-color:var(--mx-border)}
button.danger{background:var(--mx-danger);border-color:var(--mx-danger)}
button:disabled{opacity:.5;cursor:not-allowed}
input,select,textarea{font:inherit;color:inherit;background:var(--mx-bg);border:1px solid var(--mx-border);border-radius:var(--mx-radius);padding:6px 10px}
textarea{width:100%;min-height:80px}
label{display:flex;flex-direction:column;gap:4px;font-weight:500}
:focus-visible{outline:2px solid #3b82f6;outline-offset:2px}
form{display:flex;flex-direction:column;gap:12px;max-width:480px}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.stack{display:flex;flex-direction:column;gap:12px}
.card{border:1px solid var(--mx-border);border-radius:12px;padding:16px}
.grid{display:grid;gap:12px;grid-template-columns:repeat(auto-fill,minmax(200px,1fr))}
.stat{font-size:1.75rem;font-weight:600;font-variant-numeric:tabular-nums}
.error,.mx-error{color:var(--mx-danger)}
.mx-error pre{white-space:pre-wrap;color:var(--mx-danger);background:#fef2f2}
```

# Design: make it look like a tool someone built with care, not AI slop

The goal is a calm, fast, readable working screen for real data, the kind that teams keep open all day. Follow these rules.

**Content first**
- Start from the data and the task. The most important information goes top-left and biggest; everything else is quieter.
- Use real data only. **Never invent columns, tables, metrics, sample rows or "trends"** that aren't in the schema below. If a number needs a query, write the query.
- No filler: no hero banners, no "Welcome back!", no marketing taglines, no decorative illustrations, no lorem ipsum, no fake avatars. The page title plus, at most, one plain sentence is enough.
- Every number has a label and a unit. Format numbers, currency and dates with `Intl` (thousands separators, sensible precision, relative or local dates), and right-align numeric columns with `font-variant-numeric: tabular-nums`.

**Visual restraint**
- Avoid the AI look: no purple or blue-to-pink gradients, no glassmorphism or blur, no neon glows, no gradient text, no emoji as icons, no big drop shadows, no rounded "pill" everything, no animated counters, and don't put every item in its own card.
- One neutral palette plus **one** accent color used sparingly, for the primary action and the current selection. Use red only for errors and destructive actions, and green or amber only where they mean status.
- A consistent spacing scale (4, 8, 12, 16, 24, 32 px), one or two border radii, 1 px borders rather than shadows to separate things, and two or three text sizes with clear weight contrast.
- Prefer dense, scannable layouts for data: tables with good column choices beat card grids. Left-align text, don't center everything, and keep line lengths readable.
- Charts only when a comparison or trend is the point. Draw them with simple SVG (bars or lines, labelled axes, no 3D, no pie charts with more than a few slices).

**States and interaction**
- Design all states: loading (keep the previous data visible while refetching, rather than flashing a spinner), empty ("No orders match 'xyz'", with a way to clear the filter), error (the message plus a retry), and long values (truncate with a title tooltip).
- Buttons say what they do ("Save changes", "Mark as shipped"), not "Submit" or "OK". Disable them while their action runs.
- Confirm destructive actions with `confirm()`, naming what will be deleted. After a write, show the result in the page (an inline "Saved" note, or the updated row).
- Search and filter inputs update as you type, but debounce queries by about 300 ms.

**Accessibility**
- Real elements: `<button>` for actions, `<table>` with `<th scope="col">` for tabular data, a `<label>` for every input, headings in order (one `<h1>`).
- Visible focus states (the base styles have one; don't remove it), text contrast of at least 4.5:1, and color never as the only signal (pair it with text or an icon).

# The database behind "content_tasks_db_local"

SQLite, a single database file. The column types are the declared ones: SQLite lets a column hold values of any type, so don't rely on them alone. Use these names exactly, and SQLite's SQL: `like` (case-insensitive for ASCII letters) instead of `ilike`, `||` to join strings, `date()`, `datetime()` and `strftime()` for dates, and the `json_*` functions for JSON text. There are no schemas, enum types or `::` casts (use `cast(x as integer)`).

### document (table, row count unknown)
- id: INTEGER (nullable)
- idea_id: INTEGER (not null)
- kind: TEXT (not null)
- title: TEXT (not null)
- url: TEXT (nullable)
- mime_type: TEXT (not null, default 'text/markdown')
- content: TEXT (nullable)
- blob: BLOB (nullable)
- created_by: TEXT (not null)
- created_at: TEXT (not null)
- updated_at: TEXT (nullable)
- PRIMARY KEY (id)
- FOREIGN KEY (idea_id) REFERENCES idea(id)

### event (table, row count unknown)
- id: INTEGER (nullable)
- entity: TEXT (not null)
- entity_id: INTEGER (not null)
- type: TEXT (not null)
- actor: TEXT (not null)
- data: TEXT (nullable)
- created_at: TEXT (not null)
- PRIMARY KEY (id)

### feedback (table, row count unknown)
- id: INTEGER (nullable)
- idea_id: INTEGER (not null)
- stage: TEXT (not null)
- body: TEXT (not null)
- author: TEXT (not null)
- resolved_at: TEXT (nullable)
- reply: TEXT (nullable)
- created_at: TEXT (not null)
- PRIMARY KEY (id)
- FOREIGN KEY (idea_id) REFERENCES idea(id)

### idea (table, row count unknown)
- id: INTEGER (nullable)
- title: TEXT (not null)
- direction: TEXT (not null)
- status: TEXT (not null, default 'research_todo')
- proposed_angles: TEXT (nullable)
- angle: TEXT (nullable)
- slug: TEXT (nullable)
- pr_url: TEXT (nullable)
- revision: INTEGER (not null, default 0)
- claimed_by: TEXT (nullable)
- started_at: TEXT (nullable)
- lease_expires_at: TEXT (nullable)
- created_by: TEXT (not null)
- created_at: TEXT (not null)
- updated_at: TEXT (not null)
- PRIMARY KEY (id)
- UNIQUE (slug)

### idea_reference (table, row count unknown)
- idea_id: INTEGER (not null)
- reference_id: INTEGER (not null)
- PRIMARY KEY (idea_id, reference_id)
- FOREIGN KEY (reference_id) REFERENCES reference(id)
- FOREIGN KEY (idea_id) REFERENCES idea(id)

### reference (table, row count unknown)
- id: INTEGER (nullable)
- title: TEXT (not null)
- url: TEXT (nullable)
- note: TEXT (nullable)
- status: TEXT (not null, default 'new')
- reviewed_at: TEXT (nullable)
- created_by: TEXT (not null)
- created_at: TEXT (not null)
- PRIMARY KEY (id)
- UNIQUE (url)

### reference_label (table, row count unknown)
- reference_id: INTEGER (not null)
- label: TEXT (not null)
- PRIMARY KEY (reference_id, label)
- FOREIGN KEY (reference_id) REFERENCES reference(id)

Now, ask me what kind of page I want. Don't write code until I've answered and agreed to your plan.
