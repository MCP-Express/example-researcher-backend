import { useEffect, useRef, useState } from 'react'
import { query, useQuery } from '@mcpexpress/page'

// The connector this page queries, by its name on the Connectors page.
const DB = 'local_contents_db'
const PAGE_SIZE = 50
const DEFAULT_AUTHOR = 'Aanal'

// ---------------------------------------------------------------------------
// SQL

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`

const field = (name: string) => `json_extract(e.fields, '$.${name}')`

// ?1 search text, ?2 content type ('' for all), ?3 1 to show only pieces without "why it matters",
// ?4 'read', 'unread' or '' for both.
// instr() treats % and _ as ordinary characters.
const WHERE = `
  e.type = 'content'
  and (?1 = '' or instr(lower(coalesce(${field('summary')}, '') || ' ' ||
                              coalesce(${field('why_it_matters')}, '') || ' ' ||
                              coalesce(${field('url')}, '')), lower(?1)) > 0)
  and (?2 = '' or ${field('content_type')} = ?2)
  and (?3 = 0 or coalesce(${field('why_it_matters')}, '') = '')
  and (?4 = '' or (?4 = 'read') = (r.entry_id is not null))`

const FROM = `from entry e left join entry_read r on r.entry_id = e.id`

// True when idea row `i` lists entry `id` in its signal_ids.
const usesEntry = (id: string) =>
  `i.type = 'idea' and exists (select 1 from json_each(i.fields, '$.signal_ids') s where s.value = ${id})`

const SELECT_CONTENT = `
  select e.id, e.fields, e.added_by, e.added_at, e.updated_at, r.read_at,
         (select count(*) from entry i where ${usesEntry('e.id')}) as idea_count
    ${FROM}`

const LIST_SQL = `${SELECT_CONTENT}
   where ${WHERE}
   order by coalesce(${field('published_date')}, date(e.added_at)) desc, e.id desc
   limit ?5`

const ONE_SQL = `${SELECT_CONTENT}
   where e.id = ?1 and e.type = 'content'`

const COUNT_SQL = `select count(*) as total ${FROM} where ${WHERE}`

const IDEAS_SQL = `
  select i.id, json_extract(i.fields, '$.title') as title, i.status
    from entry i
   where ${usesEntry('?1')}
   order by i.id`

const BY_URL_SQL = `
  select id from entry
   where type = 'content' and json_extract(fields, '$.url') = ?1 and id != ?2`

// json_patch drops keys whose value is null, so empty optional fields are removed.
const INSERT_SQL = `
  insert into entry (type, fields, added_by, added_at, updated_at)
  values ('content', json_patch('{}', ?1), ?2, ${NOW}, ${NOW})`

const UPDATE_SQL = `
  update entry set fields = json_patch(fields, ?1), updated_at = ${NOW}
   where id = ?2 and type = 'content'`

const DELETE_SQL = `
  delete from entry
   where id = ?1 and type = 'content'
     and not exists (select 1 from entry i where ${usesEntry('?1')})`

const MARK_READ_SQL = `
  insert or ignore into entry_read (entry_id, read_at)
  select id, ${NOW} from entry where id = ?1 and type = 'content'`

const MARK_UNREAD_SQL = `delete from entry_read where entry_id = ?1`

const EXISTS_SQL = `select id from entry where id = ?1 and type = 'content'`

// ---------------------------------------------------------------------------
// Types and helpers

type ContentType = 'competitor' | 'industry'

type Item = {
  id: number
  url: string
  content_type: string
  summary: string
  why_it_matters: string
  published_date: string
  added_by: string | null
  added_at: string
  updated_at: string
  idea_count: number
  read: boolean
}

type Draft = {
  url: string
  content_type: string
  summary: string
  why_it_matters: string
  published_date: string
  added_by: string
}

const TYPE_LABELS: Record<ContentType, string> = { competitor: 'Competitor', industry: 'Industry' }
const typeLabel = (type: string) => TYPE_LABELS[type as ContentType] ?? type

function toItem(row: any): Item {
  let f: any = {}
  try {
    f = JSON.parse(row.fields) ?? {}
  } catch {}
  const str = (v: any) => (v == null ? '' : String(v))
  return {
    id: row.id,
    url: str(f.url),
    content_type: str(f.content_type),
    summary: str(f.summary),
    why_it_matters: str(f.why_it_matters),
    published_date: str(f.published_date),
    added_by: row.added_by,
    added_at: row.added_at,
    updated_at: row.updated_at,
    idea_count: row.idea_count,
    read: row.read_at != null,
  }
}

const nf = new Intl.NumberFormat()
const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function format(value: string | null, formatter: Intl.DateTimeFormat) {
  if (!value) return '—'
  const date = new Date(value)
  return isNaN(date.getTime()) ? value : formatter.format(date)
}

function listDate(c: Item) {
  return c.published_date ? format(c.published_date, dayFormat) : `Added ${format(c.added_at, dayFormat)}`
}

function site(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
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

/** Same as normalizeUrl in src/entries.ts, so the page and the MCP tools store one spelling. */
function normalizeUrl(raw: string) {
  const url = new URL(raw)
  url.hash = ''
  for (const key of [...url.searchParams.keys()]) if (key.startsWith('utm_')) url.searchParams.delete(key)
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '')
  return url.toString()
}

/** The same rules the server applies to a content entry. */
function problem(d: Draft): string | null {
  if (!isWebLink(d.url.trim())) return 'Give a full http or https link.'
  if (!(d.content_type in TYPE_LABELS)) return 'Choose competitor or industry.'
  if (!d.summary.trim()) return 'Write a summary.'
  if (d.summary.trim().length > 100_000) return 'The summary is longer than 100,000 characters.'
  if (d.why_it_matters.trim().length > 5000) return '“Why it matters” is longer than 5,000 characters.'
  return null
}

const fieldsJson = (d: Draft, url: string) =>
  JSON.stringify({
    url,
    content_type: d.content_type,
    summary: d.summary.trim(),
    why_it_matters: d.why_it_matters.trim() || null,
    published_date: d.published_date || null,
  })

class DuplicateError extends Error {
  constructor(public id: number) {
    super(`That link is already saved as entry #${id}. Nothing was saved.`)
  }
}

/** Returns the link as it will be stored, or throws if another entry already has it. */
async function checkedUrl(raw: string, ownId: number) {
  const url = normalizeUrl(raw.trim())
  const found = await query(DB, BY_URL_SQL, [url, ownId])
  if (found.rows.length) throw new DuplicateError(found.rows[0].id as number)
  return url
}

// ---------------------------------------------------------------------------
// Form (used to add and to edit)

function ContentForm({
  initial,
  askAuthor,
  saveLabel,
  onSave,
  onCancel,
  onDirty,
  onOpenExisting,
}: {
  initial: Draft
  askAuthor?: boolean
  saveLabel: string
  onSave: (draft: Draft) => Promise<void>
  onCancel: () => void
  onDirty: (dirty: boolean) => void
  onOpenExisting: (id: number) => void
}) {
  const [draft, setDraft] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [duplicate, setDuplicate] = useState<number | null>(null)

  const set = (key: keyof Draft) => (e: any) => {
    setDraft({ ...draft, [key]: e.target.value })
    setError(null)
    setDuplicate(null)
    onDirty(true)
  }

  async function submit(e: any) {
    e.preventDefault()
    const invalid = problem(draft)
    if (invalid) return setError(invalid)
    setBusy(true)
    setError(null)
    setDuplicate(null)
    try {
      await onSave(draft)
    } catch (err: any) {
      setError(err?.message ?? String(err))
      if (err instanceof DuplicateError) setDuplicate(err.id)
      setBusy(false)
    }
  }

  return (
    <form className='content-form' onSubmit={submit} noValidate>
      <label>
        Link
        <input type='url' value={draft.url} onChange={set('url')} disabled={busy} placeholder='https://' autoFocus />
      </label>
      <div className='row'>
        <label>
          Published by
          <select value={draft.content_type} onChange={set('content_type')} disabled={busy}>
            <option value='' disabled>Choose…</option>
            <option value='competitor'>Competitor</option>
            <option value='industry'>Industry</option>
          </select>
        </label>
        <label>
          Published date (optional)
          <input type='date' value={draft.published_date} onChange={set('published_date')} disabled={busy} />
        </label>
      </div>
      <label>
        Summary (what the piece says)
        <textarea value={draft.summary} onChange={set('summary')} disabled={busy} />
      </label>
      <label>
        Why it matters (optional: what it suggests for our own posts)
        <textarea className='short' value={draft.why_it_matters} onChange={set('why_it_matters')} disabled={busy} />
      </label>
      {askAuthor ? (
        <label>
          Added by (optional)
          <input type='text' value={draft.added_by} onChange={set('added_by')} disabled={busy} maxLength={100} />
        </label>
      ) : null}
      {error ? <p className='mx-error' role='alert'>{error}</p> : null}
      {duplicate !== null ? (
        <div>
          <button type='button' className='secondary' onClick={() => onOpenExisting(duplicate)}>Open the existing entry</button>
        </div>
      ) : null}
      <div className='row'>
        <button type='submit' disabled={busy}>{busy ? 'Saving…' : saveLabel}</button>
        <button type='button' className='secondary' onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  )
}

// ---------------------------------------------------------------------------
// Details of one piece (the opened row)

function Details({
  item,
  editing,
  onStopEditing,
  onChanged,
  onDirty,
  onOpenExisting,
}: {
  item: Item
  editing: boolean
  onStopEditing: () => void
  onChanged: () => void
  onDirty: (dirty: boolean) => void
  onOpenExisting: (id: number) => void
}) {
  const ideas = useQuery(DB, IDEAS_SQL, [item.id])
  const [saved, setSaved] = useState(false)
  const [marking, setMarking] = useState(false)
  const [markError, setMarkError] = useState<string | null>(null)
  const used: any[] = ideas.rows ?? []

  useEffect(() => {
    if (editing) setSaved(false)
  }, [editing])

  async function toggleRead() {
    setMarking(true)
    setMarkError(null)
    try {
      await query(DB, item.read ? MARK_UNREAD_SQL : MARK_READ_SQL, [item.id])
      onChanged()
    } catch (err: any) {
      setMarkError(err?.message ?? String(err))
    }
    setMarking(false)
  }

  function stopEditing() {
    onDirty(false)
    onStopEditing()
  }

  async function save(draft: Draft) {
    const url = await checkedUrl(draft.url, item.id)
    await query(DB, UPDATE_SQL, [fieldsJson(draft, url), item.id])
    const still = await query(DB, EXISTS_SQL, [item.id])
    if (!still.rows.length) throw new Error('This entry no longer exists. Nothing was saved.')
    stopEditing()
    setSaved(true)
    onChanged()
  }

  if (editing) {
    return (
      <ContentForm
        initial={{
          url: item.url,
          content_type: item.content_type,
          summary: item.summary,
          why_it_matters: item.why_it_matters,
          published_date: item.published_date,
          added_by: item.added_by ?? '',
        }}
        saveLabel='Save changes'
        onSave={save}
        onCancel={stopEditing}
        onDirty={onDirty}
        onOpenExisting={onOpenExisting}
      />
    )
  }

  return (
    <article className='stack reading'>
      {saved ? <span className='saved' role='status'>Saved.</span> : null}

      <div className='row'>
        <button type='button' className='secondary' disabled={marking} onClick={toggleRead}>
          {marking ? 'Saving…' : item.read ? 'Mark as unread' : 'Mark as read'}
        </button>
        {markError ? <span className='mx-error' role='alert'>{markError}</span> : null}
      </div>

      <header>
        <h2>{site(item.url)}</h2>
        <div className='muted'>
          {typeLabel(item.content_type)}
          {item.published_date ? ` · published ${format(item.published_date, dayFormat)}` : ''}
        </div>
        <div className='muted'>
          Added {format(item.added_at, timeFormat)}{item.added_by ? ` by ${item.added_by}` : ''}
          {item.updated_at !== item.added_at ? ` · updated ${format(item.updated_at, timeFormat)}` : ''}
        </div>
      </header>

      <section>
        <h3>Summary</h3>
        <div className='full'>{item.summary || <span className='muted'>No summary.</span>}</div>
      </section>

      <section>
        <h3>Why it matters</h3>
        {item.why_it_matters ? <div className='full'>{item.why_it_matters}</div> : <span className='muted'>Not written yet</span>}
      </section>

      <section>
        <h3>Link</h3>
        {item.url ? <code className='link'>{item.url}</code> : <span className='muted'>None</span>}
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
// Page: a list on the left, the selected piece on the right

const CSS = `
body { padding: 0; }
.content { display: grid; grid-template-columns: clamp(200px, 34%, 340px) minmax(0, 1fr); height: 100vh; }
.content aside { display: flex; flex-direction: column; min-height: 0; background: var(--mx-subtle); border-right: 1px solid var(--mx-border); }
.content .side-head { display: flex; flex-direction: column; gap: 8px; padding: 16px 12px 12px; border-bottom: 1px solid var(--mx-border); }
.content .side-head h1 { margin: 0; font-size: 1.125rem; flex: 1; }
.content .side-head input[type='search'] { width: 100%; }
.content .tabs { display: flex; flex-wrap: wrap; gap: 4px; }
.content .tabs button { padding: 3px 6px; font-size: .75rem; }
.content .check { flex-direction: row; align-items: center; gap: 6px; font-weight: 400; font-size: .8125rem; }
.content .list { flex: 1; min-height: 0; overflow: auto; margin: 0; padding: 0; list-style: none; }
.content .list li { position: relative; border-bottom: 1px solid var(--mx-border); }
.content .item { display: block; width: 100%; text-align: left; background: transparent; color: var(--mx-fg);
  border: 0; border-radius: 0; padding: 10px 12px; font-weight: 400; }
.content .item:hover { background: #ececee; }
.content .list li.current { background: var(--mx-bg); box-shadow: inset 3px 0 0 var(--mx-accent); }
.content .actions { position: absolute; right: 8px; bottom: 6px; display: flex; gap: 4px; opacity: 0; pointer-events: none; }
.content .list li:hover .actions, .content .list li:focus-within .actions { opacity: 1; pointer-events: auto; }
.content .actions button { padding: 2px 8px; font-size: .75rem; background: var(--mx-bg); }
@media (hover: none) { .content .actions { position: static; justify-content: flex-end; padding: 0 12px 8px; opacity: 1; pointer-events: auto; } }
.content .item[aria-current='true'] { background: transparent; }
.content .item:focus-visible { outline-offset: -2px; }
.content .meta { display: flex; justify-content: space-between; gap: 8px; font-size: .75rem; color: var(--mx-muted); }
.content .site { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.content .unread { color: var(--mx-fg); font-weight: 600; white-space: nowrap; }
.content .unread::before { content: ''; display: inline-block; width: 6px; height: 6px; margin-right: 4px; border-radius: 50%; background: var(--mx-accent); vertical-align: middle; }
.content .snippet { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; margin-top: 2px; }
.content .item[aria-current='true'] .snippet { font-weight: 600; }
.content .side-foot { padding: 8px 12px; border-top: 1px solid var(--mx-border); font-size: .8125rem; justify-content: space-between; }
.content .pad { padding: 12px; }
.content main { min-width: 0; min-height: 0; overflow: auto; padding: 24px; }
.content main > * { max-width: 720px; }
.content .reading { gap: 16px; }
.content .delete:not(:disabled) { color: var(--mx-danger); }
.content h2 { margin: 0; font-size: 1.25rem; overflow-wrap: anywhere; }
.content h3 { margin: 0 0 4px; font-size: .75rem; text-transform: uppercase; letter-spacing: .04em; color: var(--mx-muted); }
.content .full { white-space: pre-wrap; overflow-wrap: anywhere; font-size: .9375rem; line-height: 1.65; }
.content .link { user-select: all; overflow-wrap: anywhere; }
.content .ideas { margin: 0; padding-left: 18px; }
.content .saved { color: #15803d; }
.content .content-form { max-width: 640px; }
.content .content-form textarea { min-height: 180px; }
.content .content-form textarea.short { min-height: 100px; }
.content .content-form p { margin: 0; }
`

const READ_TABS = [
  { value: '', label: 'All' },
  { value: 'unread', label: 'Unread' },
  { value: 'read', label: 'Read' },
]

const TABS = [
  { value: '', label: 'All' },
  { value: 'competitor', label: 'Competitor' },
  { value: 'industry', label: 'Industry' },
]

export default function Page() {
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  const [type, setType] = useState('')
  const [missing, setMissing] = useState(false)
  const [readFilter, setReadFilter] = useState('')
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

  const filters = [term, type, missing ? 1 : 0, readFilter]
  const list = useQuery(DB, LIST_SQL, [...filters, limit])
  const count = useQuery(DB, COUNT_SQL, filters)
  // Loaded by id, so the open piece stays put when a filter hides it from the list.
  const one = useQuery(DB, ONE_SQL, [openId], { enabled: openId !== null })

  // Keep the last results on screen while refetching.
  const lastList = useRef<any>(null)
  if (list.data) lastList.current = list.data
  const data = list.data ?? lastList.current
  const items: Item[] = (data?.rows ?? []).map(toItem).filter((c: Item) => !deleted.current.has(c.id))
  const total = Number(count.rows?.[0]?.total ?? items.length)

  const lastOpen = useRef<Item | null>(null)
  const fresh: Item | undefined = one.rows?.[0]?.id === openId ? toItem(one.rows[0]) : undefined
  if (fresh) lastOpen.current = fresh
  const selected =
    openId === null ? null : fresh ?? (lastOpen.current?.id === openId ? lastOpen.current : items.find(c => c.id === openId))

  // Like a mail app, show the first item until another is picked.
  const firstId = items[0]?.id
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

  function clearFilters() {
    setSearch('')
    setTerm('')
    setType('')
    setMissing(false)
    setReadFilter('')
    setLimit(PAGE_SIZE)
  }

  async function remove(item: Item) {
    if (!confirm(`Delete this content from ${site(item.url)}?\n\n“${shorten(item.summary)}”\n\nThis cannot be undone.`)) return
    setDeleting(true)
    setDeleteError(null)
    setNotice(null)
    try {
      await query(DB, DELETE_SQL, [item.id])
      const still = await query(DB, EXISTS_SQL, [item.id])
      if (still.rows.length) {
        refresh()
        throw new Error('Not deleted: an idea now uses this content.')
      }
      deleted.current.add(item.id)
      if (item.id === openId) {
        dirty.current = false
        setEditing(false)
        setOpenId(null)
      }
      setNotice('Content deleted.')
      list.refetch()
      count.refetch()
    } catch (err: any) {
      setDeleteError(err?.message ?? String(err))
    }
    setDeleting(false)
  }

  async function add(draft: Draft) {
    const url = await checkedUrl(draft.url, 0)
    await query(DB, INSERT_SQL, [fieldsJson(draft, url), draft.added_by.trim() || null])
    const added = await query(DB, BY_URL_SQL, [url, 0])
    dirty.current = false
    setAdding(false)
    clearFilters()
    setOpenId((added.rows[0]?.id as number) ?? null)
    setNotice('Content added.')
    list.refetch()
    count.refetch()
  }

  const error = list.error || count.error || one.error
  const filtered = term !== '' || type !== '' || missing || readFilter !== ''

  return (
    <div className='content'>
      <style>{CSS}</style>

      <aside aria-label='Content list'>
        <div className='side-head'>
          <div className='row'>
            <h1>Content</h1>
            <button type='button' disabled={adding} onClick={() => { if (leaveForm()) { setAdding(true); setEditing(false); setDeleteError(null); setNotice(null) } }}>
              Add content
            </button>
          </div>
          <input
            type='search'
            aria-label='Search summaries, why it matters and links'
            placeholder='Search content'
            value={search}
            onChange={(e: any) => setSearch(e.target.value)}
          />
          <div className='tabs' role='group' aria-label='Published by'>
            {TABS.map(t => (
              <button
                key={t.value}
                type='button'
                className={t.value === type ? undefined : 'secondary'}
                aria-pressed={t.value === type}
                onClick={() => { setType(t.value); setLimit(PAGE_SIZE) }}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className='tabs' role='group' aria-label='Read status'>
            {READ_TABS.map(t => (
              <button
                key={t.value}
                type='button'
                className={t.value === readFilter ? undefined : 'secondary'}
                aria-pressed={t.value === readFilter}
                onClick={() => { setReadFilter(t.value); setLimit(PAGE_SIZE) }}
              >
                {t.label}
              </button>
            ))}
          </div>
          <label className='check'>
            <input type='checkbox' checked={missing} onChange={(e: any) => { setMissing(e.target.checked); setLimit(PAGE_SIZE) }} />
            Missing why it matters
          </label>
        </div>

        {!data ? (
          <div className='list pad muted'>{list.loading ? 'Loading content…' : null}</div>
        ) : items.length === 0 ? (
          <div className='list pad stack'>
            <span className='muted'>{filtered ? 'No content matches these filters.' : 'No content yet.'}</span>
            {filtered ? <div><button type='button' className='secondary' onClick={clearFilters}>Clear filters</button></div> : null}
          </div>
        ) : (
          <ul className='list'>
            {items.map(c => {
              const current = !adding && c.id === openId
              return (
                <li key={c.id} className={current ? 'current' : undefined}>
                  <button type='button' className='item' aria-current={current} onClick={() => select(c.id)}>
                    <span className='meta'>
                      <span className='site' title={c.url}>{site(c.url)}</span>
                      {c.idea_count ? <span>{nf.format(c.idea_count)} {c.idea_count === 1 ? 'idea' : 'ideas'}</span> : null}
                    </span>
                    <span className='snippet'>{shorten(c.summary, 200) || 'No summary'}</span>
                    <span className='meta'>
                      <span>{typeLabel(c.content_type)} · {listDate(c)}</span>
                      {c.read ? null : <span className='unread'>Unread</span>}
                    </span>
                  </button>
                  <div className='actions'>
                    <button type='button' className='secondary' disabled={(current && editing) || deleting} onClick={() => edit(c.id)}>
                      Edit
                    </button>
                    <span title={c.idea_count > 0 ? 'An idea uses this content, so it can’t be deleted.' : undefined}>
                      <button type='button' className='secondary delete' disabled={c.idea_count > 0 || deleting} onClick={() => remove(c)}>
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
          <span>{nf.format(items.length)} of {nf.format(total)}</span>
          {items.length < total ? (
            <button type='button' className='secondary' disabled={list.loading} onClick={() => setLimit(limit + PAGE_SIZE)}>
              {list.loading ? 'Loading…' : 'Show more'}
            </button>
          ) : null}
        </div>
      </aside>

      <main>
        {error ? (
          <div className='mx-error row'>
            <span>Couldn’t load content: {error.message}</span>
            <button type='button' className='secondary' onClick={refresh}>Retry</button>
          </div>
        ) : null}
        {deleteError ? <p className='mx-error' role='alert'>{deleteError}</p> : null}
        {notice ? <p className='saved' role='status'>{notice}</p> : null}

        {adding ? (
          <section className='stack' aria-label='New content'>
            <h2>New content</h2>
            <ContentForm
              initial={{ url: '', content_type: type, summary: '', why_it_matters: '', published_date: '', added_by: DEFAULT_AUTHOR }}
              askAuthor
              saveLabel='Add content'
              onSave={add}
              onDirty={setDirty}
              onOpenExisting={select}
              onCancel={() => { dirty.current = false; setAdding(false) }}
            />
          </section>
        ) : selected ? (
          <Details
            key={selected.id}
            item={selected}
            editing={editing}
            onStopEditing={() => setEditing(false)}
            onChanged={refresh}
            onDirty={setDirty}
            onOpenExisting={select}
          />
        ) : (
          <p className='muted'>{items.length ? 'Select a piece to read it.' : 'Use “Add content” to record one.'}</p>
        )}
      </main>
    </div>
  )
}
