import { useEffect, useRef, useState } from 'react'
import { query, useQuery } from '@mcpexpress/page'

// The connector this page queries, by its name on the Connectors page.
const DB = 'local_contents_db'
const PAGE_SIZE = 50
const PICKER_SIZE = 30
const DEFAULT_AUTHOR = 'Aanal'

// ---------------------------------------------------------------------------
// SQL

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`

// ?1 is the search text, ?2 the status ('' for any).
const WHERE = `
  e.type = 'idea'
  and (?1 = '' or instr(lower(coalesce(json_extract(e.fields, '$.title'), '') || ' ' ||
                              coalesce(json_extract(e.fields, '$.why'), '')), lower(?1)) > 0)
  and (?2 = '' or e.status = ?2)`

const SELECT_IDEA = `
  select e.id,
         json_extract(e.fields, '$.title') as title,
         json_extract(e.fields, '$.why') as why,
         coalesce(json_extract(e.fields, '$.signal_ids'), '[]') as signal_ids,
         e.status, e.added_by, e.added_at, e.updated_at
    from entry e`

const LIST_SQL = `${SELECT_IDEA}
   where ${WHERE}
   order by e.id desc
   limit ?3`

const ONE_SQL = `${SELECT_IDEA}
   where e.id = ?1 and e.type = 'idea'`

const COUNT_SQL = `select count(*) as total from entry e where ${WHERE}`

const NEWEST_SQL = `select max(id) as id from entry where type = 'idea'`

const SELECT_SIGNAL = `
  select id, type,
         coalesce(json_extract(fields, '$.summary'), json_extract(fields, '$.note')) as text,
         coalesce(json_extract(fields, '$.url'), json_extract(fields, '$.source')) as link
    from entry
   where type in ('analytics', 'content', 'trend', 'note')`

// ?1 is a JSON array of ids.
const CHOSEN_SQL = `${SELECT_SIGNAL}
   and id in (select value from json_each(?1))
   order by id`

// ?1 is the search text, ?2 the type ('' for any).
const PICKER_SQL = `${SELECT_SIGNAL}
   and (?1 = '' or instr(lower(coalesce(json_extract(fields, '$.summary'), '') || ' ' ||
                               coalesce(json_extract(fields, '$.note'), '') || ' ' ||
                               coalesce(json_extract(fields, '$.url'), '')), lower(?1)) > 0)
   and (?2 = '' or type = ?2)
   order by id desc
   limit ?3`

const RESEARCH_SQL = `
  select id,
         json_extract(fields, '$.summary') as summary,
         json_extract(fields, '$.references') as refs,
         json_extract(fields, '$.revision_note') as revision_note,
         updated_at
    from entry
   where type = 'research' and json_extract(fields, '$.idea_id') = ?1`

const INSERT_SQL = `
  insert into entry (type, fields, status, added_by, added_at, updated_at)
  values ('idea', json_object('title', ?1, 'why', ?2, 'signal_ids', json(?3)), 'open', ?4, ${NOW}, ${NOW})`

const UPDATE_SQL = `
  update entry
     set fields = json_set(fields, '$.title', ?1, '$.why', ?2, '$.signal_ids', json(?3)), updated_at = ${NOW}
   where id = ?4 and type = 'idea'`

// Only changes the status if it is still the one shown on screen (?3).
const STATUS_SQL = `
  update entry set status = ?1, updated_at = ${NOW}
   where id = ?2 and type = 'idea' and status = ?3`

const REVISION_SQL = `
  update entry set fields = json_set(fields, '$.revision_note', ?1), updated_at = ${NOW}
   where type = 'research' and json_extract(fields, '$.idea_id') = ?2`

const EXISTS_SQL = `select status from entry where id = ?1 and type = 'idea'`

// ---------------------------------------------------------------------------
// Types and helpers

type Status = 'open' | 'needs_research' | 'research_ready' | 'written' | 'rejected'

type Idea = {
  id: number
  title: string | null
  why: string | null
  signal_ids: string
  status: Status
  added_by: string | null
  added_at: string
  updated_at: string
}

type Signal = { id: number; type: string; text: string | null; link: string | null }

type Draft = { title: string; why: string; signal_ids: number[]; added_by: string }

const STATUS_LABELS: Record<Status, string> = {
  open: 'Open',
  needs_research: 'Needs research',
  research_ready: 'Research ready',
  written: 'Written',
  rejected: 'Rejected',
}

// The decisions a person can make from each status. research_ready is only set by saving research.
const ACTIONS: Record<Status, { to: Status; label: string }[]> = {
  open: [{ to: 'needs_research', label: 'Send to research' }, { to: 'rejected', label: 'Reject' }],
  needs_research: [{ to: 'open', label: 'Move back to open' }, { to: 'rejected', label: 'Reject' }],
  research_ready: [
    { to: 'written', label: 'Mark as written' },
    { to: 'needs_research', label: 'Research again' },
    { to: 'rejected', label: 'Reject' },
  ],
  written: [{ to: 'research_ready', label: 'Move back to research ready' }],
  rejected: [{ to: 'open', label: 'Reopen' }],
}

const SIGNAL_LABELS: Record<string, string> = { analytics: 'Analytics', content: 'Content', trend: 'Trend', note: 'Note' }

const nf = new Intl.NumberFormat()
const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function format(value: string | null, formatter: Intl.DateTimeFormat) {
  if (!value) return '—'
  const date = new Date(value)
  return isNaN(date.getTime()) ? value : formatter.format(date)
}

function shorten(text: string | null, max = 80) {
  const s = (text ?? '').trim()
  return s.length > max ? `${s.slice(0, max)}…` : s
}

function parseList(json: string | null | undefined): any[] {
  try {
    const value = JSON.parse(json ?? '[]')
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}

/** The same limits the server applies to an idea. */
function problem(d: Draft): string | null {
  if (!d.title.trim()) return 'Write a working title.'
  if (d.title.trim().length > 300) return 'The title is longer than 300 characters.'
  if (!d.why.trim()) return 'Say why it is worth writing.'
  if (d.why.trim().length > 5000) return '“Why” is longer than 5,000 characters.'
  if (d.signal_ids.length > 100) return 'Choose at most 100 signals.'
  return null
}

const fieldParams = (d: Draft) => [d.title.trim(), d.why.trim(), JSON.stringify(d.signal_ids)]

function StatusTag({ status }: { status: Status }) {
  return <span className={`tag ${status}`}>{STATUS_LABELS[status] ?? status}</span>
}

function SignalText({ signal, full }: { signal: Signal; full?: boolean }) {
  return (
    <span className='signal'>
      <span className='muted'>{SIGNAL_LABELS[signal.type] ?? signal.type} #{signal.id}</span>
      <span title={full ? undefined : plain(signal.text)}>{full ? plain(signal.text) : shorten(plain(signal.text), 160)}</span>
      {signal.link ? <code className='link'>{signal.link}</code> : null}
    </span>
  )
}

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
// Choosing the signals behind an idea

function SignalPicker({ chosen, onChange, disabled }: { chosen: number[]; onChange: (ids: number[]) => void; disabled: boolean }) {
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  const [type, setType] = useState('')
  const [limit, setLimit] = useState(PICKER_SIZE)

  useEffect(() => {
    const timer = setTimeout(() => {
      setTerm(search.trim())
      setLimit(PICKER_SIZE)
    }, 300)
    return () => clearTimeout(timer)
  }, [search])

  const picked = useQuery(DB, CHOSEN_SQL, [JSON.stringify(chosen)])
  const found = useQuery(DB, PICKER_SQL, [term, type, limit])

  const lastFound = useRef<Signal[]>([])
  if (found.data) lastFound.current = found.data.rows as Signal[]
  const matches = lastFound.current
  const others = matches.filter(s => !chosen.includes(s.id))

  // Chosen signals stay on top, whatever the search says.
  const known = new Map<number, Signal>()
  for (const s of [...matches, ...((picked.rows ?? []) as Signal[])]) known.set(s.id, s)

  const row = (s: Signal, checked: boolean) => (
    <li key={s.id}>
      <label className='check'>
        <input
          type='checkbox'
          checked={checked}
          disabled={disabled}
          onChange={() => onChange(checked ? chosen.filter(id => id !== s.id) : [...chosen, s.id])}
        />
        <SignalText signal={s} />
      </label>
    </li>
  )

  return (
    <fieldset>
      <legend>Signals behind it (optional, {nf.format(chosen.length)} chosen)</legend>
      <div className='row'>
        <input
          type='search'
          aria-label='Search signals'
          placeholder='Search signals'
          value={search}
          onChange={(e: any) => setSearch(e.target.value)}
          // Enter searches; it must not save the idea.
          onKeyDown={(e: any) => e.key === 'Enter' && e.preventDefault()}
        />
        <select aria-label='Signal type' value={type} onChange={(e: any) => { setType(e.target.value); setLimit(PICKER_SIZE) }}>
          <option value=''>All types</option>
          {Object.entries(SIGNAL_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      {found.error || picked.error ? (
        <span className='mx-error'>Couldn’t load signals: {(found.error || picked.error)!.message}</span>
      ) : null}
      <ul className='picker'>
        {chosen.map(id => known.get(id)).filter(Boolean).map(s => row(s as Signal, true))}
        {others.map(s => row(s, false))}
        {!others.length && !chosen.length ? (
          <li className='muted empty'>{found.loading ? 'Loading signals…' : 'No signals match.'}</li>
        ) : null}
        {matches.length === limit ? (
          <li className='empty'>
            <button type='button' className='secondary' onClick={() => setLimit(limit + PICKER_SIZE)}>Show more signals</button>
          </li>
        ) : null}
      </ul>
    </fieldset>
  )
}

// ---------------------------------------------------------------------------
// Form (used to add and to edit)

function IdeaForm({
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
  onDirty: (dirty: boolean) => void
}) {
  const [draft, setDraft] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const set = (key: keyof Draft, value: string | number[]) => {
    setDraft(d => ({ ...d, [key]: value }))
    setError(null)
    onDirty(true)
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
    <form className='idea-form' onSubmit={submit} noValidate>
      <label>
        Working title
        <input type='text' value={draft.title} onChange={(e: any) => set('title', e.target.value)} disabled={busy} autoFocus />
      </label>
      <label>
        Why it is worth writing (markdown works)
        <textarea value={draft.why} onChange={(e: any) => set('why', e.target.value)} disabled={busy} />
      </label>
      <SignalPicker chosen={draft.signal_ids} onChange={ids => set('signal_ids', ids)} disabled={busy} />
      {askAuthor ? (
        <label>
          Added by
          <input type='text' value={draft.added_by} onChange={(e: any) => set('added_by', e.target.value)} disabled={busy} />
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
// Details of one idea

function Details({
  idea,
  editing,
  onEdit,
  onStopEditing,
  onChanged,
  onDirty,
}: {
  idea: Idea
  editing: boolean
  onEdit: () => void
  onStopEditing: () => void
  onChanged: () => void
  onDirty: (dirty: boolean) => void
}) {
  const signals = useQuery(DB, CHOSEN_SQL, [idea.signal_ids])
  const research = useQuery(DB, RESEARCH_SQL, [idea.id])
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The revision note being written, or null when that form is closed.
  const [revision, setRevision] = useState<string | null>(null)

  const linked = (signals.rows ?? []) as Signal[]
  const found: any = research.rows?.[0]
  const references = parseList(found?.refs)

  function stopEditing() {
    onDirty(false)
    onStopEditing()
  }

  async function save(draft: Draft) {
    await query(DB, UPDATE_SQL, [...fieldParams(draft), idea.id])
    const still = await query(DB, EXISTS_SQL, [idea.id])
    if (!still.rows.length) throw new Error('This idea no longer exists. Nothing was saved.')
    stopEditing()
    setNote('Saved.')
    onChanged()
  }

  function openRevision() {
    setNote(null)
    setError(null)
    setRevision(found?.revision_note ?? '')
  }

  function closeRevision() {
    onDirty(false)
    setRevision(null)
  }

  async function sendBack(e: any) {
    e.preventDefault()
    const text = (revision ?? '').trim()
    if (!text) return setError('Say what needs to change.')
    if (text.length > 5000) return setError('The revision note is longer than 5,000 characters.')
    setBusy(true)
    setError(null)
    try {
      // The note goes in first, so the researcher never sees the idea without it.
      await query(DB, REVISION_SQL, [text, idea.id])
      if (idea.status === 'research_ready') await query(DB, STATUS_SQL, ['needs_research', idea.id, idea.status])
      const now = await query(DB, EXISTS_SQL, [idea.id])
      onChanged()
      research.refetch()
      if (now.rows[0]?.status !== 'needs_research') throw new Error('Not sent: the status was changed elsewhere. Check it and try again.')
      closeRevision()
      setNote('Revision note saved. The idea is waiting for research.')
    } catch (err: any) {
      setError(err?.message ?? String(err))
    }
    setBusy(false)
  }

  async function changeStatus(to: Status) {
    if (to === 'rejected' && !confirm(`Reject “${shorten(idea.title)}”?\n\nIt will not be researched. You can reopen it later.`)) return
    setBusy(true)
    setError(null)
    setNote(null)
    try {
      await query(DB, STATUS_SQL, [to, idea.id, idea.status])
      const now = await query(DB, EXISTS_SQL, [idea.id])
      onChanged()
      research.refetch()
      if (now.rows[0]?.status !== to) throw new Error('Not changed: the status was changed elsewhere. Check it and try again.')
      setNote(`Status is now “${STATUS_LABELS[to]}”.`)
    } catch (err: any) {
      setError(err?.message ?? String(err))
    }
    setBusy(false)
  }

  if (editing) {
    return (
      <section className='stack' aria-label='Edit idea'>
        <h2>Edit idea #{idea.id}</h2>
        <IdeaForm
          initial={{
            title: idea.title ?? '',
            why: idea.why ?? '',
            signal_ids: parseList(idea.signal_ids),
            added_by: idea.added_by ?? '',
          }}
          saveLabel='Save changes'
          onSave={save}
          onCancel={stopEditing}
          onDirty={onDirty}
        />
      </section>
    )
  }

  return (
    <article className='stack reading'>
      <header>
        <h2>{idea.title || 'Untitled idea'}</h2>
        <div className='row muted'>
          <StatusTag status={idea.status} />
          <span>
            #{idea.id} · added {format(idea.added_at, timeFormat)}{idea.added_by ? ` by ${idea.added_by}` : ''}
            {idea.updated_at !== idea.added_at ? ` · updated ${format(idea.updated_at, timeFormat)}` : ''}
          </span>
        </div>
      </header>

      <div className='row'>
        {(ACTIONS[idea.status] ?? []).map(({ to, label }) => (
          <button
            key={to}
            type='button'
            className={
              to === 'rejected' ? 'secondary reject' : to === 'written' || (idea.status === 'open' && to === 'needs_research') ? undefined : 'secondary'
            }
            disabled={busy || revision !== null || (to === 'needs_research' && research.loading && !research.data)}
            // Finished research goes back with a note that says why.
            onClick={() => (idea.status === 'research_ready' && to === 'needs_research' && found ? openRevision() : changeStatus(to))}
          >
            {label}
          </button>
        ))}
        {idea.status === 'needs_research' && found ? (
          <button type='button' className='secondary' disabled={busy || revision !== null} onClick={openRevision}>
            {found.revision_note ? 'Change revision note' : 'Add revision note'}
          </button>
        ) : null}
        <button type='button' className='secondary' disabled={busy || revision !== null} onClick={() => { setNote(null); onEdit() }}>Edit</button>
      </div>
      {revision !== null ? (
        <form className='idea-form' onSubmit={sendBack} noValidate>
          <label>
            What needs to change in the research? (markdown works)
            <textarea value={revision} onChange={(e: any) => { setRevision(e.target.value); setError(null); onDirty(true) }} disabled={busy} autoFocus />
          </label>
          <div className='row'>
            <button type='submit' disabled={busy}>
              {busy ? 'Saving…' : idea.status === 'research_ready' ? 'Send back for revision' : 'Save note'}
            </button>
            <button type='button' className='secondary' disabled={busy} onClick={() => { closeRevision(); setError(null) }}>Cancel</button>
          </div>
        </form>
      ) : null}
      {note ? <span className='saved' role='status'>{note}</span> : null}
      {error ? <span className='mx-error' role='alert'>{error}</span> : null}

      <section>
        <h3>Why it is worth writing</h3>
        {idea.why ? <Markdown text={idea.why} /> : <span className='muted'>Not given.</span>}
      </section>

      <section>
        <h3>Signals</h3>
        {signals.error ? (
          <span className='mx-error'>Couldn’t load signals: {signals.error.message}</span>
        ) : linked.length ? (
          <ul className='plain'>
            {linked.map(s => <li key={s.id}><SignalText signal={s} full /></li>)}
          </ul>
        ) : (
          <span className='muted'>{signals.loading ? 'Loading…' : 'No signals linked'}</span>
        )}
      </section>

      <section>
        <h3>Research</h3>
        {research.error ? (
          <span className='mx-error'>Couldn’t load research: {research.error.message}</span>
        ) : found ? (
          <div className='stack'>
            <span className='muted'>Updated {format(found.updated_at, timeFormat)}</span>
            {found.revision_note ? (
              <div className='revision'>
                <strong>Revision requested</strong>
                <Markdown text={found.revision_note} />
              </div>
            ) : null}
            <Markdown text={found.summary ?? ''} />
            {references.length ? (
              <ul className='plain'>
                {references.map((r: any, i: number) => (
                  <li key={i}>
                    <span className='signal'>
                      <span>{r.title}</span>
                      {r.what_we_used ? <span className='muted'>Used: {r.what_we_used}</span> : null}
                      <code className='link'>{r.link}</code>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <span className='muted'>No references listed.</span>
            )}
          </div>
        ) : (
          <span className='muted'>{research.loading ? 'Loading…' : 'No research yet'}</span>
        )}
      </section>
    </article>
  )
}

// ---------------------------------------------------------------------------
// Page: a list on the left, the selected idea on the right

const CSS = `
body { padding: 0; }
.ideas-page { display: grid; grid-template-columns: clamp(200px, 34%, 340px) minmax(0, 1fr); height: 100vh; }
.ideas-page aside { display: flex; flex-direction: column; min-height: 0; background: var(--mx-subtle); border-right: 1px solid var(--mx-border); }
.ideas-page .side-head { display: flex; flex-direction: column; gap: 8px; padding: 16px 12px 12px; border-bottom: 1px solid var(--mx-border); }
.ideas-page .side-head h1 { margin: 0; font-size: 1.125rem; flex: 1; }
.ideas-page .side-head input, .ideas-page .side-head select { width: 100%; }
.ideas-page .list { flex: 1; min-height: 0; overflow: auto; margin: 0; padding: 0; list-style: none; }
.ideas-page .list li { border-bottom: 1px solid var(--mx-border); }
.ideas-page .list li.current { background: var(--mx-bg); box-shadow: inset 3px 0 0 var(--mx-accent); }
.ideas-page .item { display: block; width: 100%; text-align: left; background: transparent; color: var(--mx-fg);
  border: 0; border-radius: 0; padding: 10px 12px; font-weight: 400; }
.ideas-page .item:hover { background: #ececee; }
.ideas-page .item[aria-current='true'] { background: transparent; }
.ideas-page .item:focus-visible { outline-offset: -2px; }
.ideas-page .meta { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: .75rem; color: var(--mx-muted); }
.ideas-page .snippet { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; margin-top: 4px; }
.ideas-page .item[aria-current='true'] .snippet { font-weight: 600; }
.ideas-page .tag { font-size: .75rem; padding: 0 6px; border: 1px solid var(--mx-border); border-radius: 4px; background: var(--mx-bg); color: var(--mx-fg); }
.ideas-page .tag.needs_research { color: #92400e; border-color: #fcd34d; }
.ideas-page .tag.research_ready { color: #166534; border-color: #86efac; }
.ideas-page .tag.written { color: var(--mx-accent-fg); background: var(--mx-accent); border-color: var(--mx-accent); }
.ideas-page .tag.rejected { color: var(--mx-muted); }
.ideas-page .side-foot { padding: 8px 12px; border-top: 1px solid var(--mx-border); font-size: .8125rem; justify-content: space-between; }
.ideas-page .pad { padding: 12px; }
.ideas-page main { min-width: 0; min-height: 0; overflow: auto; padding: 24px; }
.ideas-page main > * { max-width: 720px; }
.ideas-page .reading { gap: 16px; }
.ideas-page .reject:not(:disabled) { color: var(--mx-danger); }
.ideas-page h2 { margin: 0 0 4px; font-size: 1.25rem; overflow-wrap: anywhere; }
.ideas-page h3 { margin: 0 0 4px; font-size: .75rem; text-transform: uppercase; letter-spacing: .04em; color: var(--mx-muted); }
.ideas-page .md { font-size: .9375rem; line-height: 1.65; overflow-wrap: anywhere; }
.ideas-page .md > * { margin: 0 0 12px; }
.ideas-page .md > :last-child { margin-bottom: 0; }
.ideas-page .md p, .ideas-page .md blockquote { white-space: pre-wrap; }
.ideas-page .md h4 { font-size: 1.0625rem; margin-top: 20px; }
.ideas-page .md h5 { font-size: .9375rem; margin-top: 16px; }
.ideas-page .md > :first-child { margin-top: 0; }
.ideas-page .md ul, .ideas-page .md ol { padding-left: 20px; }
.ideas-page .md blockquote { padding-left: 12px; border-left: 2px solid var(--mx-border); color: var(--mx-muted); }
.ideas-page .md .table { overflow-x: auto; }
.ideas-page .link { user-select: all; overflow-wrap: anywhere; }
.ideas-page .plain { list-style: none; margin: 0; padding: 0; }
.ideas-page .plain li { padding: 8px 0; border-bottom: 1px solid var(--mx-border); }
.ideas-page .signal { display: flex; flex-direction: column; min-width: 0; overflow-wrap: anywhere; font-weight: 400; }
.ideas-page .saved { color: #15803d; }
.ideas-page .revision { border-left: 3px solid #f59e0b; padding: 4px 0 4px 12px; }
.ideas-page .idea-form { max-width: 640px; }
.ideas-page .idea-form textarea { min-height: 140px; }
.ideas-page .idea-form p { margin: 0; }
.ideas-page fieldset { display: flex; flex-direction: column; gap: 8px; margin: 0; padding: 0; border: 0; min-width: 0; }
.ideas-page legend { font-weight: 500; padding: 0; margin-bottom: 4px; }
.ideas-page .picker { list-style: none; margin: 0; padding: 0; max-height: 280px; overflow: auto; border: 1px solid var(--mx-border); border-radius: var(--mx-radius); }
.ideas-page .picker li { border-bottom: 1px solid var(--mx-border); }
.ideas-page .picker .check { flex-direction: row; align-items: flex-start; gap: 8px; padding: 8px 10px; }
.ideas-page .picker .empty { padding: 8px 10px; }
`

export default function Page() {
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  const [status, setStatus] = useState('')
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [openId, setOpenId] = useState<number | null>(null)
  const [adding, setAdding] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const dirty = useRef(false)

  useEffect(() => {
    const timer = setTimeout(() => {
      setTerm(search.trim())
      setLimit(PAGE_SIZE)
    }, 300)
    return () => clearTimeout(timer)
  }, [search])

  const list = useQuery(DB, LIST_SQL, [term, status, limit])
  const count = useQuery(DB, COUNT_SQL, [term, status])
  // Loaded by id, so the open idea stays put when a filter hides it from the list.
  const one = useQuery(DB, ONE_SQL, [openId], { enabled: openId !== null })

  // Keep the last results on screen while refetching.
  const lastList = useRef<any>(null)
  if (list.data) lastList.current = list.data
  const data = list.data ?? lastList.current
  const ideas: Idea[] = data?.rows ?? []
  const total = Number(count.rows?.[0]?.total ?? ideas.length)

  const lastOpen = useRef<Idea | null>(null)
  const fresh: Idea | undefined = one.rows?.[0]?.id === openId ? (one.rows[0] as Idea) : undefined
  if (fresh) lastOpen.current = fresh
  const selected =
    openId === null ? null : fresh ?? (lastOpen.current?.id === openId ? lastOpen.current : ideas.find(i => i.id === openId))

  // Like a mail app, show the first item until another is picked.
  const firstId = ideas[0]?.id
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
    if (id === openId && !adding) return
    if (!leaveForm()) return
    setAdding(false)
    setEditing(false)
    setNotice(null)
    setOpenId(id)
  }

  function startAdding() {
    if (!leaveForm()) return
    setAdding(true)
    setEditing(false)
    setNotice(null)
  }

  async function add(draft: Draft) {
    await query(DB, INSERT_SQL, [...fieldParams(draft), draft.added_by.trim() || null])
    const newest = await query(DB, NEWEST_SQL)
    dirty.current = false
    setAdding(false)
    setSearch('')
    setTerm('')
    setStatus('')
    setOpenId((newest.rows[0]?.id as number) ?? null)
    setNotice('Idea added as open.')
    list.refetch()
    count.refetch()
  }

  const error = list.error || count.error || one.error
  const filtered = Boolean(term || status)

  return (
    <div className='ideas-page'>
      <style>{CSS}</style>

      <aside aria-label='Idea list'>
        <div className='side-head'>
          <div className='row'>
            <h1>Ideas</h1>
            <button type='button' disabled={adding} onClick={startAdding}>Add idea</button>
          </div>
          <input
            type='search'
            aria-label='Search titles and reasons'
            placeholder='Search ideas'
            value={search}
            onChange={(e: any) => setSearch(e.target.value)}
          />
          <select aria-label='Status' value={status} onChange={(e: any) => { setStatus(e.target.value); setLimit(PAGE_SIZE) }}>
            <option value=''>All statuses</option>
            {Object.entries(STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>

        {!data ? (
          <div className='list pad muted'>{list.loading ? 'Loading ideas…' : null}</div>
        ) : ideas.length === 0 ? (
          <div className='list pad stack'>
            <span className='muted'>{filtered ? 'No ideas match.' : 'No ideas yet.'}</span>
            {filtered ? (
              <button type='button' className='secondary' onClick={() => { setSearch(''); setTerm(''); setStatus('') }}>
                Clear filters
              </button>
            ) : null}
          </div>
        ) : (
          <ul className='list'>
            {ideas.map(i => {
              const current = !adding && i.id === openId
              const signalCount = parseList(i.signal_ids).length
              return (
                <li key={i.id} className={current ? 'current' : undefined}>
                  <button type='button' className='item' aria-current={current} onClick={() => select(i.id)}>
                    <span className='meta'>
                      <StatusTag status={i.status} />
                      <span>
                        {nf.format(signalCount)} {signalCount === 1 ? 'signal' : 'signals'} · {format(i.added_at, dayFormat)}
                      </span>
                    </span>
                    <span className='snippet'>{i.title || 'Untitled idea'}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}

        <div className='row side-foot muted'>
          <span>{nf.format(ideas.length)} of {nf.format(total)}</span>
          {ideas.length < total ? (
            <button type='button' className='secondary' disabled={list.loading} onClick={() => setLimit(limit + PAGE_SIZE)}>
              {list.loading ? 'Loading…' : 'Show more'}
            </button>
          ) : null}
        </div>
      </aside>

      <main>
        {error ? (
          <div className='mx-error row'>
            <span>Couldn’t load ideas: {error.message}</span>
            <button type='button' className='secondary' onClick={refresh}>Retry</button>
          </div>
        ) : null}
        {notice ? <p className='saved' role='status'>{notice}</p> : null}

        {adding ? (
          <section className='stack' aria-label='New idea'>
            <h2>New idea</h2>
            <IdeaForm
              initial={{ title: '', why: '', signal_ids: [], added_by: DEFAULT_AUTHOR }}
              askAuthor
              saveLabel='Add idea'
              onSave={add}
              onDirty={setDirty}
              onCancel={() => { dirty.current = false; setAdding(false) }}
            />
          </section>
        ) : selected ? (
          <Details
            key={selected.id}
            idea={selected}
            editing={editing}
            onEdit={() => { setEditing(true); setNotice(null) }}
            onStopEditing={() => setEditing(false)}
            onChanged={refresh}
            onDirty={setDirty}
          />
        ) : (
          <p className='muted'>{ideas.length ? 'Select an idea to read it.' : 'Use “Add idea” to record one.'}</p>
        )}
      </main>
    </div>
  )
}
