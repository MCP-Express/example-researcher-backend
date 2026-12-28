import { useEffect, useRef, useState } from 'react'
import { query, useQuery } from '@mcpexpress/page'

// The connector this page queries, by its name on the Connectors page.
const DB = 'local_contents_db'
const PAGE_SIZE = 50
const DEFAULT_AUTHOR = 'Aanal'

// ---------------------------------------------------------------------------
// SQL

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`

// ?1 is the search text; instr() treats % and _ as ordinary characters.
const WHERE = `
  e.type = 'trend'
  and (?1 = '' or instr(lower(coalesce(json_extract(e.fields, '$.summary'), '') || ' ' ||
                              coalesce(json_extract(e.fields, '$.source'), '')), lower(?1)) > 0)`

// True when idea row `i` lists trend `id` in its signal_ids.
const usesTrend = (id: string) =>
  `i.type = 'idea' and exists (select 1 from json_each(i.fields, '$.signal_ids') s where s.value = ${id})`

const SELECT_TREND = `
  select e.id,
         json_extract(e.fields, '$.summary') as summary,
         json_extract(e.fields, '$.period_start') as period_start,
         json_extract(e.fields, '$.period_end') as period_end,
         json_extract(e.fields, '$.source') as source,
         e.added_by, e.added_at, e.updated_at,
         (select count(*) from entry i where ${usesTrend('e.id')}) as idea_count
    from entry e`

const LIST_SQL = `${SELECT_TREND}
   where ${WHERE}
   order by period_end desc, e.id desc
   limit ?2`

const ONE_SQL = `${SELECT_TREND}
   where e.id = ?1 and e.type = 'trend'`

const NEWEST_SQL = `select max(id) as id from entry where type = 'trend'`

const COUNT_SQL = `select count(*) as total from entry e where ${WHERE}`

const IDEAS_SQL = `
  select i.id, json_extract(i.fields, '$.title') as title, i.status
    from entry i
   where ${usesTrend('?1')}
   order by i.id`

// json_patch drops keys whose value is null, so an empty source is not stored.
const FIELDS_JSON = `json_object('summary', ?1, 'period_start', ?2, 'period_end', ?3, 'source', ?4)`

const INSERT_SQL = `
  insert into entry (type, fields, added_by, added_at, updated_at)
  values ('trend', json_patch('{}', ${FIELDS_JSON}), ?5, ${NOW}, ${NOW})`

const UPDATE_SQL = `
  update entry set fields = json_patch(fields, ${FIELDS_JSON}), updated_at = ${NOW}
   where id = ?5 and type = 'trend'`

const DELETE_SQL = `
  delete from entry
   where id = ?1 and type = 'trend'
     and not exists (select 1 from entry i where ${usesTrend('?1')})`

const EXISTS_SQL = `select id from entry where id = ?1 and type = 'trend'`

// ---------------------------------------------------------------------------
// Types and helpers

type Trend = {
  id: number
  summary: string | null
  period_start: string | null
  period_end: string | null
  source: string | null
  added_by: string | null
  added_at: string
  updated_at: string
  idea_count: number
}

type Draft = { summary: string; period_start: string; period_end: string; source: string; added_by: string }

const nf = new Intl.NumberFormat()
const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function format(value: string | null, formatter: Intl.DateTimeFormat) {
  if (!value) return '—'
  const date = new Date(value)
  return isNaN(date.getTime()) ? value : formatter.format(date)
}

function period(t: Trend) {
  const start = format(t.period_start, dayFormat)
  const end = format(t.period_end, dayFormat)
  return start === end ? start : `${start} – ${end}`
}

function shorten(text: string | null, max = 80) {
  const s = (text ?? '').trim()
  return s.length > max ? `${s.slice(0, max)}…` : s
}

function isWebLink(value: string) {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol)
  } catch {
    return false
  }
}

/** The same rules the server applies to a trend. */
function problem(d: Draft): string | null {
  if (!d.summary.trim()) return 'Write a summary.'
  if (d.summary.trim().length > 100_000) return 'The summary is longer than 100,000 characters.'
  if (!d.period_start || !d.period_end) return 'Give both a period start and a period end.'
  if (d.period_end < d.period_start) return 'The period end is before the period start.'
  if (d.source.trim() && !isWebLink(d.source.trim())) return 'The source must be a full http or https link.'
  return null
}

const fieldParams = (d: Draft) => [d.summary.trim(), d.period_start, d.period_end, d.source.trim() || null]

// ---------------------------------------------------------------------------
// Markdown: headings, bold, italic, code, links, lists, quotes and tables.
// Builds elements (never raw HTML). Pages can't open links, so a link shows its address.

function inline(text: string): any[] {
  const out: any[] = []
  const re = /`([^`]+)`|\*\*(.+?)\*\*|\*([^*\s](?:[^*]*[^*\s])?)\*|\[([^\]]+)\]\(([^)\s]+)\)/g
  let last = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const end = re.lastIndex
    if (m[1] !== undefined) out.push(<code>{m[1]}</code>)
    else if (m[2] !== undefined) out.push(<strong>{inline(m[2])}</strong>)
    else if (m[3] !== undefined) out.push(<em>{inline(m[3])}</em>)
    else out.push(<>{inline(m[4])} (<code className='link'>{m[5]}</code>)</>)
    re.lastIndex = last = end
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim())
const isDivider = (line?: string) => !!line && line.includes('|') && /^[\s|:-]+$/.test(line) && line.includes('-')
const BULLET = /^\s*[-*+]\s+/
const NUMBER = /^\s*(\d+)[.)]\s+/
const startsBlock = (line: string) => /^\s*(```|#{1,6}\s|>)/.test(line) || BULLET.test(line) || NUMBER.test(line)

function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: any[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i++
    } else if (/^\s*```/.test(line)) {
      const code: string[] = []
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i])
      i++
      out.push(<pre><code>{code.join('\n')}</code></pre>)
    } else if (/^\s*#{1,6}\s/.test(line)) {
      const m = line.match(/^\s*(#+)\s+(.*)$/)!
      out.push(m[1].length <= 2 ? <h4>{inline(m[2])}</h4> : <h5>{inline(m[2])}</h5>)
      i++
    } else if (line.includes('|') && isDivider(lines[i + 1])) {
      const head = cells(line)
      const rows: string[][] = []
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) rows.push(cells(lines[i]))
      out.push(
        <div className='table'>
          <table>
            <thead><tr>{head.map(c => <th scope='col'>{inline(c)}</th>)}</tr></thead>
            <tbody>{rows.map(r => <tr>{r.map(c => <td>{inline(c)}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      )
    } else if (/^\s*>/.test(line)) {
      const quote: string[] = []
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) quote.push(lines[i].replace(/^\s*>\s?/, ''))
      out.push(<blockquote>{inline(quote.join('\n'))}</blockquote>)
    } else if (BULLET.test(line) || NUMBER.test(line)) {
      const marker = BULLET.test(line) ? BULLET : NUMBER
      const start = Number(line.match(NUMBER)?.[1] ?? 1)
      const items: any[] = []
      for (; i < lines.length && marker.test(lines[i]); i++) items.push(<li>{inline(lines[i].replace(marker, ''))}</li>)
      out.push(marker === BULLET ? <ul>{items}</ul> : <ol start={start}>{items}</ol>)
    } else {
      const para = [line]
      for (i++; i < lines.length && lines[i].trim() && !startsBlock(lines[i]) && !(lines[i].includes('|') && isDivider(lines[i + 1])); i++) para.push(lines[i])
      out.push(<p>{inline(para.join('\n'))}</p>)
    }
  }
  return <div className='md'>{out}</div>
}

/** Markdown as one plain line of text, for the list. */
const plain = (text: string | null) =>
  (text ?? '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/(\*\*|`)/g, '')
    .replace(/\s+/g, ' ')

// ---------------------------------------------------------------------------
// Form (used to add and to edit)

function TrendForm({
  initial,
  askAuthor,
  saveLabel,
  onSave,
  onCancel,
  onDirty,
}: {
  initial: Draft
  askAuthor?: boolean
  saveLabel: string
  onSave: (draft: Draft) => Promise<void>
  onCancel: () => void
  onDirty?: (dirty: boolean) => void
}) {
  const [draft, setDraft] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const set = (key: keyof Draft) => (e: any) => {
    setDraft({ ...draft, [key]: e.target.value })
    setError(null)
    onDirty?.(true)
  }

  async function submit(e: any) {
    e.preventDefault()
    const invalid = problem(draft)
    if (invalid) return setError(invalid)
    setBusy(true)
    setError(null)
    try {
      await onSave(draft)
    } catch (err: any) {
      setError(err?.message ?? String(err))
      setBusy(false)
    }
  }

  return (
    <form className='trend-form' onSubmit={submit} noValidate>
      <label>
        Summary (what is gaining attention; markdown works)
        <textarea value={draft.summary} onChange={set('summary')} disabled={busy} autoFocus />
      </label>
      <div className='row'>
        <label>
          Period start
          <input type='date' value={draft.period_start} onChange={set('period_start')} disabled={busy} />
        </label>
        <label>
          Period end
          <input type='date' value={draft.period_end} onChange={set('period_end')} disabled={busy} />
        </label>
      </div>
      <label>
        Source link (optional)
        <input type='url' value={draft.source} onChange={set('source')} disabled={busy} placeholder='https://' />
      </label>
      {askAuthor ? (
        <label>
          Added by
          <input type='text' value={draft.added_by} onChange={set('added_by')} disabled={busy} />
        </label>
      ) : null}
      {error ? <p className='mx-error' role='alert'>{error}</p> : null}
      <div className='row'>
        <button type='submit' disabled={busy}>{busy ? 'Saving…' : saveLabel}</button>
        <button type='button' className='secondary' onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  )
}

// ---------------------------------------------------------------------------
// Details of one trend (the opened row)

function Details({
  trend,
  editing,
  onStopEditing,
  onChanged,
  onDirty,
}: {
  trend: Trend
  editing: boolean
  onStopEditing: () => void
  onChanged: () => void
  onDirty: (dirty: boolean) => void
}) {
  const ideas = useQuery(DB, IDEAS_SQL, [trend.id])
  const [saved, setSaved] = useState(false)
  const used: any[] = ideas.rows ?? []

  useEffect(() => {
    if (editing) setSaved(false)
  }, [editing])

  function stopEditing() {
    onDirty(false)
    onStopEditing()
  }

  async function save(draft: Draft) {
    await query(DB, UPDATE_SQL, [...fieldParams(draft), trend.id])
    const still = await query(DB, EXISTS_SQL, [trend.id])
    if (!still.rows.length) throw new Error('This trend no longer exists. Nothing was saved.')
    stopEditing()
    setSaved(true)
    onChanged()
  }

  if (editing) {
    return (
      <TrendForm
        initial={{
          summary: trend.summary ?? '',
          period_start: trend.period_start ?? '',
          period_end: trend.period_end ?? '',
          source: trend.source ?? '',
          added_by: trend.added_by ?? '',
        }}
        saveLabel='Save changes'
        onSave={save}
        onCancel={stopEditing}
        onDirty={onDirty}
      />
    )
  }

  return (
    <article className='stack reading'>
      {saved ? <span className='saved' role='status'>Saved.</span> : null}

      <header>
        <h2>{period(trend)}</h2>
        <div className='muted'>
          Added {format(trend.added_at, timeFormat)}{trend.added_by ? ` by ${trend.added_by}` : ''}
          {trend.updated_at !== trend.added_at ? ` · updated ${format(trend.updated_at, timeFormat)}` : ''}
        </div>
      </header>

      {trend.summary ? <Markdown text={trend.summary} /> : <span className='muted'>No summary.</span>}

      <section>
        <h3>Source</h3>
        {trend.source ? <code className='link'>{trend.source}</code> : <span className='muted'>None</span>}
      </section>

      <section>
        <h3>Used by ideas</h3>
        {ideas.error ? (
          <span className='mx-error'>Couldn’t load ideas: {ideas.error.message}</span>
        ) : used.length ? (
          <ul className='ideas'>
            {used.map(i => (
              <li key={i.id}>{i.title} <span className='muted'>#{i.id} · {String(i.status).replace(/_/g, ' ')}</span></li>
            ))}
          </ul>
        ) : (
          <span className='muted'>{ideas.loading ? 'Loading…' : 'No ideas yet'}</span>
        )}
      </section>
    </article>
  )
}

// ---------------------------------------------------------------------------
// Page: a list on the left, the selected trend on the right

const CSS = `
body { padding: 0; }
.trends { display: grid; grid-template-columns: clamp(200px, 34%, 340px) minmax(0, 1fr); height: 100vh; }
.trends aside { display: flex; flex-direction: column; min-height: 0; background: var(--mx-subtle); border-right: 1px solid var(--mx-border); }
.trends .side-head { display: flex; flex-direction: column; gap: 8px; padding: 16px 12px 12px; border-bottom: 1px solid var(--mx-border); }
.trends .side-head h1 { margin: 0; font-size: 1.125rem; flex: 1; }
.trends .side-head input { width: 100%; }
.trends .list { flex: 1; min-height: 0; overflow: auto; margin: 0; padding: 0; list-style: none; }
.trends .list li { border-bottom: 1px solid var(--mx-border); }
.trends .item { display: block; width: 100%; text-align: left; background: transparent; color: var(--mx-fg);
  border: 0; border-radius: 0; padding: 10px 12px; font-weight: 400; }
.trends .item:hover { background: #ececee; }
.trends .list li.current { background: var(--mx-bg); box-shadow: inset 3px 0 0 var(--mx-accent); }
.trends .list li { position: relative; }
.trends .actions { position: absolute; right: 8px; bottom: 6px; display: flex; gap: 4px; opacity: 0; pointer-events: none; }
.trends .list li:hover .actions, .trends .list li:focus-within .actions { opacity: 1; pointer-events: auto; }
.trends .actions button { padding: 2px 8px; font-size: .75rem; background: var(--mx-bg); }
@media (hover: none) { .trends .actions { position: static; justify-content: flex-end; padding: 0 12px 8px; opacity: 1; pointer-events: auto; } }
.trends .item[aria-current='true'] { background: transparent; }
.trends .item:focus-visible { outline-offset: -2px; }
.trends .meta { display: flex; justify-content: space-between; gap: 8px; font-size: .75rem; color: var(--mx-muted); }
.trends .snippet { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; margin-top: 2px; }
.trends .item[aria-current='true'] .snippet { font-weight: 600; }
.trends .side-foot { padding: 8px 12px; border-top: 1px solid var(--mx-border); font-size: .8125rem; justify-content: space-between; }
.trends .pad { padding: 12px; }
.trends main { min-width: 0; min-height: 0; overflow: auto; padding: 24px; }
.trends main > * { max-width: 720px; }
.trends .reading { gap: 16px; }
.trends .delete:not(:disabled) { color: var(--mx-danger); }
.trends h2 { margin: 0; font-size: 1.25rem; }
.trends h3 { margin: 0 0 4px; font-size: .75rem; text-transform: uppercase; letter-spacing: .04em; color: var(--mx-muted); }
.trends .md { font-size: .9375rem; line-height: 1.65; overflow-wrap: anywhere; }
.trends .md > * { margin: 0 0 12px; }
.trends .md > :last-child { margin-bottom: 0; }
.trends .md p, .trends .md blockquote { white-space: pre-wrap; }
.trends .md h4 { font-size: 1.0625rem; margin-top: 20px; }
.trends .md h5 { font-size: .9375rem; margin-top: 16px; }
.trends .md > :first-child { margin-top: 0; }
.trends .md ul, .trends .md ol { padding-left: 20px; }
.trends .md blockquote { padding-left: 12px; border-left: 2px solid var(--mx-border); color: var(--mx-muted); }
.trends .md .table { overflow-x: auto; }
.trends .link { user-select: all; overflow-wrap: anywhere; }
.trends .ideas { margin: 0; padding-left: 18px; }
.trends .saved { color: #15803d; }
.trends .trend-form { max-width: 640px; }
.trends .trend-form textarea { min-height: 180px; }
.trends .trend-form p { margin: 0; }
`

export default function Page() {
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [openId, setOpenId] = useState<number | null>(null)
  const [adding, setAdding] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const dirty = useRef(false)
  const deleted = useRef(new Set<number>())

  useEffect(() => {
    const timer = setTimeout(() => {
      setTerm(search.trim())
      setLimit(PAGE_SIZE)
    }, 300)
    return () => clearTimeout(timer)
  }, [search])

  const list = useQuery(DB, LIST_SQL, [term, limit])
  const count = useQuery(DB, COUNT_SQL, [term])
  // Loaded by id, so the open trend stays put when a search hides it from the list.
  const one = useQuery(DB, ONE_SQL, [openId], { enabled: openId !== null })

  // Keep the last results on screen while refetching.
  const lastList = useRef<any>(null)
  if (list.data) lastList.current = list.data
  const data = list.data ?? lastList.current
  const trends: Trend[] = (data?.rows ?? []).filter((t: Trend) => !deleted.current.has(t.id))
  const total = Number(count.rows?.[0]?.total ?? trends.length)

  const lastOpen = useRef<Trend | null>(null)
  const fresh: Trend | undefined = one.rows?.[0]?.id === openId ? (one.rows[0] as Trend) : undefined
  if (fresh) lastOpen.current = fresh
  const selected =
    openId === null ? null : fresh ?? (lastOpen.current?.id === openId ? lastOpen.current : trends.find(t => t.id === openId))

  // Like a mail app, show the first item until another is picked.
  const firstId = trends[0]?.id
  useEffect(() => {
    if (openId === null && !adding && firstId !== undefined) setOpenId(firstId)
  }, [openId, adding, firstId])

  const refresh = () => {
    list.refetch()
    count.refetch()
    if (openId !== null) one.refetch()
  }

  const setDirty = (value: boolean) => {
    dirty.current = value
  }

  /** Ask before leaving a form with unsaved changes. */
  function leaveForm() {
    if (dirty.current && !confirm('Discard your unsaved changes?')) return false
    dirty.current = false
    return true
  }

  function select(id: number) {
    if (id === openId && !adding) return true
    if (!leaveForm()) return false
    setAdding(false)
    setEditing(false)
    setDeleteError(null)
    setNotice(null)
    setOpenId(id)
    return true
  }

  function edit(id: number) {
    if (!select(id)) return
    setEditing(true)
    setDeleteError(null)
    setNotice(null)
  }

  async function remove(trend: Trend) {
    if (!confirm(`Delete this trend?\n\n“${shorten(plain(trend.summary))}”\n\nThis cannot be undone.`)) return
    setDeleting(true)
    setDeleteError(null)
    setNotice(null)
    try {
      await query(DB, DELETE_SQL, [trend.id])
      const still = await query(DB, EXISTS_SQL, [trend.id])
      if (still.rows.length) {
        refresh()
        throw new Error('Not deleted: an idea now uses this trend.')
      }
      deleted.current.add(trend.id)
      if (trend.id === openId) {
        dirty.current = false
        setEditing(false)
        setOpenId(null)
      }
      setNotice('Trend deleted.')
      list.refetch()
      count.refetch()
    } catch (err: any) {
      setDeleteError(err?.message ?? String(err))
    }
    setDeleting(false)
  }

  async function add(draft: Draft) {
    await query(DB, INSERT_SQL, [...fieldParams(draft), draft.added_by.trim() || null])
    const newest = await query(DB, NEWEST_SQL)
    dirty.current = false
    setAdding(false)
    setSearch('')
    setTerm('')
    setOpenId((newest.rows[0]?.id as number) ?? null)
    setNotice('Trend added.')
    list.refetch()
    count.refetch()
  }

  const error = list.error || count.error || one.error

  return (
    <div className='trends'>
      <style>{CSS}</style>

      <aside aria-label='Trend list'>
        <div className='side-head'>
          <div className='row'>
            <h1>Trends</h1>
            <button type='button' disabled={adding} onClick={() => { if (leaveForm()) { setAdding(true); setEditing(false); setDeleteError(null); setNotice(null) } }}>
              Add trend
            </button>
          </div>
          <input
            type='search'
            aria-label='Search summaries and sources'
            placeholder='Search trends'
            value={search}
            onChange={(e: any) => setSearch(e.target.value)}
          />
        </div>

        {!data ? (
          <div className='list pad muted'>{list.loading ? 'Loading trends…' : null}</div>
        ) : trends.length === 0 ? (
          <div className='list pad stack'>
            <span className='muted'>{term ? `No trends match “${term}”.` : 'No trends yet.'}</span>
            {term ? <button type='button' className='secondary' onClick={() => setSearch('')}>Clear search</button> : null}
          </div>
        ) : (
          <ul className='list'>
            {trends.map(t => {
              const current = !adding && t.id === openId
              return (
                <li key={t.id} className={current ? 'current' : undefined}>
                  <button type='button' className='item' aria-current={current} onClick={() => select(t.id)}>
                    <span className='meta'>
                      <span>{period(t)}</span>
                      {t.idea_count ? <span>{nf.format(t.idea_count)} {t.idea_count === 1 ? 'idea' : 'ideas'}</span> : null}
                    </span>
                    <span className='snippet'>{shorten(plain(t.summary), 200) || 'No summary'}</span>
                  </button>
                  <div className='actions'>
                    <button type='button' className='secondary' disabled={(current && editing) || deleting} onClick={() => edit(t.id)}>
                      Edit
                    </button>
                    <span title={t.idea_count > 0 ? 'An idea uses this trend, so it can’t be deleted.' : undefined}>
                      <button type='button' className='secondary delete' disabled={t.idea_count > 0 || deleting} onClick={() => remove(t)}>
                        Delete
                      </button>
                    </span>
                  </div>
                </li>
              )
            })}
          </ul>
        )}

        <div className='row side-foot muted'>
          <span>{nf.format(trends.length)} of {nf.format(total)}</span>
          {trends.length < total ? (
            <button type='button' className='secondary' disabled={list.loading} onClick={() => setLimit(limit + PAGE_SIZE)}>
              {list.loading ? 'Loading…' : 'Show more'}
            </button>
          ) : null}
        </div>
      </aside>

      <main>
        {error ? (
          <div className='mx-error row'>
            <span>Couldn’t load trends: {error.message}</span>
            <button type='button' className='secondary' onClick={refresh}>Retry</button>
          </div>
        ) : null}
        {deleteError ? <p className='mx-error' role='alert'>{deleteError}</p> : null}
        {notice ? <p className='saved' role='status'>{notice}</p> : null}

        {adding ? (
          <section className='stack' aria-label='New trend'>
            <h2>New trend</h2>
            <TrendForm
              initial={{ summary: '', period_start: '', period_end: '', source: '', added_by: DEFAULT_AUTHOR }}
              askAuthor
              saveLabel='Add trend'
              onSave={add}
              onDirty={setDirty}
              onCancel={() => { dirty.current = false; setAdding(false) }}
            />
          </section>
        ) : selected ? (
          <Details
            key={selected.id}
            trend={selected}
            editing={editing}
            onStopEditing={() => setEditing(false)}
            onChanged={refresh}
            onDirty={setDirty}
          />
        ) : (
          <p className='muted'>{trends.length ? 'Select a trend to read it.' : 'Use “Add trend” to record one.'}</p>
        )}
      </main>
    </div>
  )
}
