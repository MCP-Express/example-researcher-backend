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
  e.type = 'analytics'
  and (?1 = '' or instr(lower(coalesce(json_extract(e.fields, '$.summary'), '') || ' ' ||
                              coalesce(json_extract(e.fields, '$.key_numbers'), '') || ' ' ||
                              coalesce(json_extract(e.fields, '$.source'), '')), lower(?1)) > 0)`

// True when idea row `i` lists entry `id` in its signal_ids.
const usesEntry = (id: string) =>
  `i.type = 'idea' and exists (select 1 from json_each(i.fields, '$.signal_ids') s where s.value = ${id})`

const SELECT_ANALYTICS = `
  select e.id,
         json_extract(e.fields, '$.summary') as summary,
         json_extract(e.fields, '$.period_start') as period_start,
         json_extract(e.fields, '$.period_end') as period_end,
         json_extract(e.fields, '$.key_numbers') as key_numbers,
         json_extract(e.fields, '$.source') as source,
         e.added_by, e.added_at, e.updated_at,
         (select count(*) from entry i where ${usesEntry('e.id')}) as idea_count
    from entry e`

const LIST_SQL = `${SELECT_ANALYTICS}
   where ${WHERE}
   order by period_end desc, e.id desc
   limit ?2`

const ONE_SQL = `${SELECT_ANALYTICS}
   where e.id = ?1 and e.type = 'analytics'`

const NEWEST_SQL = `select max(id) as id from entry where type = 'analytics'`

const COUNT_SQL = `select count(*) as total from entry e where ${WHERE}`

const IDEAS_SQL = `
  select i.id, json_extract(i.fields, '$.title') as title, i.status
    from entry i
   where ${usesEntry('?1')}
   order by i.id`

// json_patch drops keys whose value is null, so an empty source is not stored.
const FIELDS_JSON = `json_object('summary', ?1, 'period_start', ?2, 'period_end', ?3, 'source', ?4, 'key_numbers', ?5)`

const INSERT_SQL = `
  insert into entry (type, fields, added_by, added_at, updated_at)
  values ('analytics', json_patch('{}', ${FIELDS_JSON}), ?6, ${NOW}, ${NOW})`

const UPDATE_SQL = `
  update entry set fields = json_patch(fields, ${FIELDS_JSON}), updated_at = ${NOW}
   where id = ?6 and type = 'analytics'`

const DELETE_SQL = `
  delete from entry
   where id = ?1 and type = 'analytics'
     and not exists (select 1 from entry i where ${usesEntry('?1')})`

const EXISTS_SQL = `select id from entry where id = ?1 and type = 'analytics'`

// ---------------------------------------------------------------------------
// Types and helpers

type Report = {
  id: number
  summary: string | null
  period_start: string | null
  period_end: string | null
  key_numbers: string | null
  source: string | null
  added_by: string | null
  added_at: string
  updated_at: string
  idea_count: number
}

type Draft = { summary: string; key_numbers: string; period_start: string; period_end: string; source: string; added_by: string }

const nf = new Intl.NumberFormat()
const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function format(value: string | null, formatter: Intl.DateTimeFormat) {
  if (!value) return '—'
  const date = new Date(value)
  return isNaN(date.getTime()) ? value : formatter.format(date)
}

function period(t: Report) {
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

/** The same rules the server applies to a report. */
function problem(d: Draft): string | null {
  if (!d.summary.trim()) return 'Write a summary.'
  if (d.summary.trim().length > 100_000) return 'The summary is longer than 100,000 characters.'
  if (d.key_numbers.trim().length > 2000) return 'Key numbers is longer than 2,000 characters.'
  if (!d.period_start || !d.period_end) return 'Give both a period start and a period end.'
  if (d.period_end < d.period_start) return 'The period end is before the period start.'
  if (d.source.trim() && !isWebLink(d.source.trim())) return 'The source must be a full http or https link.'
  return null
}

const fieldParams = (d: Draft) => [d.summary.trim(), d.period_start, d.period_end, d.source.trim() || null, d.key_numbers.trim() || null]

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

function AnalyticsForm({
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
    <form className='analytics-form' onSubmit={submit} noValidate>
      <label>
        Summary (what happened and why it matters; markdown works)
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
        Key numbers (optional)
        <textarea className='short' value={draft.key_numbers} onChange={set('key_numbers')} disabled={busy} placeholder='1,200 visits, up from 400 in October' />
      </label>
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
// Details of one entry (the opened row)

function Details({
  report,
  editing,
  onStopEditing,
  onChanged,
  onDirty,
}: {
  report: Report
  editing: boolean
  onStopEditing: () => void
  onChanged: () => void
  onDirty: (dirty: boolean) => void
}) {
  const ideas = useQuery(DB, IDEAS_SQL, [report.id])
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
    await query(DB, UPDATE_SQL, [...fieldParams(draft), report.id])
    const still = await query(DB, EXISTS_SQL, [report.id])
    if (!still.rows.length) throw new Error('This entry no longer exists. Nothing was saved.')
    stopEditing()
    setSaved(true)
    onChanged()
  }

  if (editing) {
    return (
      <AnalyticsForm
        initial={{
          summary: report.summary ?? '',
          key_numbers: report.key_numbers ?? '',
          period_start: report.period_start ?? '',
          period_end: report.period_end ?? '',
          source: report.source ?? '',
          added_by: report.added_by ?? '',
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
        <h2>{period(report)}</h2>
        <div className='muted'>
          Added {format(report.added_at, timeFormat)}{report.added_by ? ` by ${report.added_by}` : ''}
          {report.updated_at !== report.added_at ? ` · updated ${format(report.updated_at, timeFormat)}` : ''}
        </div>
      </header>

      <section>
        <h3>Key numbers</h3>
        {report.key_numbers ? <div className='full numbers'>{report.key_numbers}</div> : <span className='muted'>None</span>}
      </section>

      <section>
        <h3>Summary</h3>
        {report.summary ? <Markdown text={report.summary} /> : <span className='muted'>No summary.</span>}
      </section>

      <section>
        <h3>Source</h3>
        {report.source ? <code className='link'>{report.source}</code> : <span className='muted'>None</span>}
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
// Page: a list on the left, the selected entry on the right

const CSS = `
body { padding: 0; }
.analytics { display: grid; grid-template-columns: clamp(200px, 34%, 340px) minmax(0, 1fr); height: 100vh; }
.analytics aside { display: flex; flex-direction: column; min-height: 0; background: var(--mx-subtle); border-right: 1px solid var(--mx-border); }
.analytics .side-head { display: flex; flex-direction: column; gap: 8px; padding: 16px 12px 12px; border-bottom: 1px solid var(--mx-border); }
.analytics .side-head h1 { margin: 0; font-size: 1.125rem; flex: 1; }
.analytics .side-head input { width: 100%; }
.analytics .list { flex: 1; min-height: 0; overflow: auto; margin: 0; padding: 0; list-style: none; }
.analytics .list li { border-bottom: 1px solid var(--mx-border); }
.analytics .item { display: block; width: 100%; text-align: left; background: transparent; color: var(--mx-fg);
  border: 0; border-radius: 0; padding: 10px 12px; font-weight: 400; }
.analytics .item:hover { background: #ececee; }
.analytics .list li.current { background: var(--mx-bg); box-shadow: inset 3px 0 0 var(--mx-accent); }
.analytics .list li { position: relative; }
.analytics .actions { position: absolute; right: 8px; bottom: 6px; display: flex; gap: 4px; opacity: 0; pointer-events: none; }
.analytics .list li:hover .actions, .analytics .list li:focus-within .actions { opacity: 1; pointer-events: auto; }
.analytics .actions button { padding: 2px 8px; font-size: .75rem; background: var(--mx-bg); }
@media (hover: none) { .analytics .actions { position: static; justify-content: flex-end; padding: 0 12px 8px; opacity: 1; pointer-events: auto; } }
.analytics .item[aria-current='true'] { background: transparent; }
.analytics .item:focus-visible { outline-offset: -2px; }
.analytics .meta { display: flex; justify-content: space-between; gap: 8px; font-size: .75rem; color: var(--mx-muted); }
.analytics .key { display: block; margin-top: 2px; font-weight: 600; font-variant-numeric: tabular-nums; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.analytics .numbers { font-weight: 600; font-variant-numeric: tabular-nums; }
.analytics .snippet { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; margin-top: 2px; }
.analytics .side-foot { padding: 8px 12px; border-top: 1px solid var(--mx-border); font-size: .8125rem; justify-content: space-between; }
.analytics .pad { padding: 12px; }
.analytics main { min-width: 0; min-height: 0; overflow: auto; padding: 24px; }
.analytics main > * { max-width: 720px; }
.analytics .reading { gap: 16px; }
.analytics .delete:not(:disabled) { color: var(--mx-danger); }
.analytics h2 { margin: 0; font-size: 1.25rem; }
.analytics h3 { margin: 0 0 4px; font-size: .75rem; text-transform: uppercase; letter-spacing: .04em; color: var(--mx-muted); }
.analytics .full { white-space: pre-wrap; overflow-wrap: anywhere; font-size: .9375rem; line-height: 1.65; }
.analytics .md { font-size: .9375rem; line-height: 1.65; overflow-wrap: anywhere; }
.analytics .md > * { margin: 0 0 12px; }
.analytics .md > :last-child { margin-bottom: 0; }
.analytics .md p, .analytics .md blockquote { white-space: pre-wrap; }
.analytics .md h4 { font-size: 1.0625rem; margin-top: 20px; }
.analytics .md h5 { font-size: .9375rem; margin-top: 16px; }
.analytics .md > :first-child { margin-top: 0; }
.analytics .md ul, .analytics .md ol { padding-left: 20px; }
.analytics .md blockquote { padding-left: 12px; border-left: 2px solid var(--mx-border); color: var(--mx-muted); }
.analytics .md .table { overflow-x: auto; }
.analytics .link { user-select: all; overflow-wrap: anywhere; }
.analytics .ideas { margin: 0; padding-left: 18px; }
.analytics .saved { color: #15803d; }
.analytics .analytics-form { max-width: 640px; }
.analytics .analytics-form textarea { min-height: 180px; }
.analytics .analytics-form textarea.short { min-height: 80px; }
.analytics .analytics-form p { margin: 0; }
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
  // Loaded by id, so the open entry stays put when a search hides it from the list.
  const one = useQuery(DB, ONE_SQL, [openId], { enabled: openId !== null })

  // Keep the last results on screen while refetching.
  const lastList = useRef<any>(null)
  if (list.data) lastList.current = list.data
  const data = list.data ?? lastList.current
  const reports: Report[] = (data?.rows ?? []).filter((t: Report) => !deleted.current.has(t.id))
  const total = Number(count.rows?.[0]?.total ?? reports.length)

  const lastOpen = useRef<Report | null>(null)
  const fresh: Report | undefined = one.rows?.[0]?.id === openId ? (one.rows[0] as Report) : undefined
  if (fresh) lastOpen.current = fresh
  const selected =
    openId === null ? null : fresh ?? (lastOpen.current?.id === openId ? lastOpen.current : reports.find(t => t.id === openId))

  // Like a mail app, show the first item until another is picked.
  const firstId = reports[0]?.id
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

  async function remove(report: Report) {
    if (!confirm(`Delete this analytics entry?\n\n“${shorten(report.summary)}”\n\nThis cannot be undone.`)) return
    setDeleting(true)
    setDeleteError(null)
    setNotice(null)
    try {
      await query(DB, DELETE_SQL, [report.id])
      const still = await query(DB, EXISTS_SQL, [report.id])
      if (still.rows.length) {
        refresh()
        throw new Error('Not deleted: an idea now uses this report.')
      }
      deleted.current.add(report.id)
      if (report.id === openId) {
        dirty.current = false
        setEditing(false)
        setOpenId(null)
      }
      setNotice('Analytics deleted.')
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
    setNotice('Analytics added.')
    list.refetch()
    count.refetch()
  }

  const error = list.error || count.error || one.error

  return (
    <div className='analytics'>
      <style>{CSS}</style>

      <aside aria-label='Analytics list'>
        <div className='side-head'>
          <div className='row'>
            <h1>Analytics</h1>
            <button type='button' disabled={adding} onClick={() => { if (leaveForm()) { setAdding(true); setEditing(false); setDeleteError(null); setNotice(null) } }}>
              Add analytics
            </button>
          </div>
          <input
            type='search'
            aria-label='Search summaries, key numbers and sources'
            placeholder='Search analytics'
            value={search}
            onChange={(e: any) => setSearch(e.target.value)}
          />
        </div>

        {!data ? (
          <div className='list pad muted'>{list.loading ? 'Loading analytics…' : null}</div>
        ) : reports.length === 0 ? (
          <div className='list pad stack'>
            <span className='muted'>{term ? `No analytics match “${term}”.` : 'No analytics yet.'}</span>
            {term ? <button type='button' className='secondary' onClick={() => setSearch('')}>Clear search</button> : null}
          </div>
        ) : (
          <ul className='list'>
            {reports.map(t => {
              const current = !adding && t.id === openId
              return (
                <li key={t.id} className={current ? 'current' : undefined}>
                  <button type='button' className='item' aria-current={current} onClick={() => select(t.id)}>
                    <span className='meta'>
                      <span>{period(t)}</span>
                      {t.idea_count ? <span>{nf.format(t.idea_count)} {t.idea_count === 1 ? 'idea' : 'ideas'}</span> : null}
                    </span>
                    {t.key_numbers ? <span className='key' title={t.key_numbers}>{t.key_numbers}</span> : null}
                    <span className='snippet'>{shorten(plain(t.summary), 200) || 'No summary'}</span>
                  </button>
                  <div className='actions'>
                    <button type='button' className='secondary' disabled={(current && editing) || deleting} onClick={() => edit(t.id)}>
                      Edit
                    </button>
                    <span title={t.idea_count > 0 ? 'An idea uses this entry, so it can’t be deleted.' : undefined}>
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
          <span>{nf.format(reports.length)} of {nf.format(total)}</span>
          {reports.length < total ? (
            <button type='button' className='secondary' disabled={list.loading} onClick={() => setLimit(limit + PAGE_SIZE)}>
              {list.loading ? 'Loading…' : 'Show more'}
            </button>
          ) : null}
        </div>
      </aside>

      <main>
        {error ? (
          <div className='mx-error row'>
            <span>Couldn’t load analytics: {error.message}</span>
            <button type='button' className='secondary' onClick={refresh}>Retry</button>
          </div>
        ) : null}
        {deleteError ? <p className='mx-error' role='alert'>{deleteError}</p> : null}
        {notice ? <p className='saved' role='status'>{notice}</p> : null}

        {adding ? (
          <section className='stack' aria-label='New analytics'>
            <h2>New analytics</h2>
            <AnalyticsForm
              initial={{ summary: '', key_numbers: '', period_start: '', period_end: '', source: '', added_by: DEFAULT_AUTHOR }}
              askAuthor
              saveLabel='Add analytics'
              onSave={add}
              onDirty={setDirty}
              onCancel={() => { dirty.current = false; setAdding(false) }}
            />
          </section>
        ) : selected ? (
          <Details
            key={selected.id}
            report={selected}
            editing={editing}
            onStopEditing={() => setEditing(false)}
            onChanged={refresh}
            onDirty={setDirty}
          />
        ) : (
          <p className='muted'>{reports.length ? 'Select a period to read it.' : 'Use “Add analytics” to record one.'}</p>
        )}
      </main>
    </div>
  )
}
