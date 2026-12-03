import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery } from '@mcpexpress/page'

// The connector this page queries, by its name on the Connectors page.
const DB = 'content_tasks_db_local'
const PAGE_SIZE = 25
// Separators inside group_concat (ASCII unit/record separators, never typed by people).
const SEP = '\u001f'
const SUB_SEP = '\u001e'
const NO_PARAMS: unknown[] = []

type Tab = 'all' | 'unread' | 'read'

type Reference = {
  id: number | string
  title: string
  url: string | null
  note: string | null
  status: string
  reviewed_at: string | null
  created_by: string
  created_at: string
  labels: string | null
  ideas: string | null
}

type LinkedIdea = { id: string; status: string; title: string }

type Composer = {
  key: number
  refs: Reference[]
  initialTitle: string
  busy: boolean
  error: string | null
  createdId: number | string | null
}

type IdeaForm = { title: string; direction: string; createdBy: string; markAsRead: boolean }

// ---------------------------------------------------------------------------
// SQL
// reviewed_at decides read or unread. status is only 'new' or 'dismissed'; dismissed
// references are neither, and show under All.
// $1 = tab ('all' | 'unread' | 'read'), $2 = search pattern for LIKE, $3 = label ('' = any)

const WHERE = `
  where ($1 = 'all' or ($1 = 'unread' and r.status = 'new' and r.reviewed_at is null)
         or ($1 = 'read' and r.status = 'new' and r.reviewed_at is not null))
    and (r.title like $2 escape '\\'
         or coalesce(r.url, '') like $2 escape '\\'
         or coalesce(r.note, '') like $2 escape '\\')
    and ($3 = '' or exists (select 1 from reference_label l where l.reference_id = r.id and l.label = $3))`

const LIST_SQL = `
  select r.id, r.title, r.url, r.note, r.status, r.reviewed_at, r.created_by, r.created_at,
         (select group_concat(l.label, char(31))
            from reference_label l
           where l.reference_id = r.id) as labels,
         (select group_concat(i.id || char(30) || i.status || char(30) || i.title, char(31))
            from idea_reference ir
            join idea i on i.id = ir.idea_id
           where ir.reference_id = r.id) as ideas
    from reference r
  ${WHERE}
   order by (r.status = 'new' and r.reviewed_at is null) desc, r.created_at desc, r.id desc
   limit $4 offset $5`

const COUNT_SQL = `select count(*) as n from reference r ${WHERE}`

const STATS_SQL = `
  select count(*) as total,
         coalesce(sum(status = 'new' and reviewed_at is null), 0) as unread,
         coalesce(sum(status = 'new' and reviewed_at is not null), 0) as read
    from reference`

const LABELS_SQL = `
  select label, count(*) as n
    from reference_label
   group by label
   order by label`

// Names already used as authors, offered as suggestions for "Created by".
const PEOPLE_SQL = `
  select name
    from (select created_by as name from idea union select created_by from reference)
   where name is not null and name <> ''
   order by name
   limit 100`

// Directions used before, offered as quick fills.
const DIRECTIONS_SQL = `
  select direction, count(*) as n
    from idea
   group by direction
   order by n desc, direction
   limit 12`

// "Now" in the same shape the idea table already uses for created_at
// (Unix seconds, 'YYYY-MM-DD HH:MM:SS', or ISO 8601 when the table is empty or uses ISO).
const NOW_LIKE_IDEAS = `
  (select case
            when typeof(x) = 'integer' then cast(strftime('%s', 'now') as integer)
            when x like '____-__-__ %' then datetime('now')
            else strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
          end
     from (select (select created_at from idea order by id desc limit 1) as x))`

// $1 = title, $2 = direction, $3 = created_by. Status and revision use the table defaults.
const INSERT_IDEA_SQL = `
  insert into idea (title, direction, created_by, created_at, updated_at)
  values ($1, $2, $3, ${NOW_LIKE_IDEAS}, ${NOW_LIKE_IDEAS})
  returning id`

// $1 = idea id, $2 = JSON array of reference ids
const LINK_REFS_SQL = `
  insert or ignore into idea_reference (idea_id, reference_id)
  select $1, value from json_each($2)`

// $1 = JSON array of reference ids
const MARK_READ_SQL = `
  update reference
     set reviewed_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
   where reviewed_at is null
     and id in (select value from json_each($1))`

// $1 = JSON array of reference ids
const MARK_UNREAD_SQL = `
  update reference
     set reviewed_at = null
   where reviewed_at is not null
     and id in (select value from json_each($1))`

// $1 = JSON array of reference ids, $2 = label
const ADD_LABEL_SQL = `
  insert or ignore into reference_label (reference_id, label)
  select value, $2 from json_each($1)`

// $1 = JSON array of reference ids, $2 = label
const REMOVE_LABEL_SQL = `
  delete from reference_label
   where label = $2
     and reference_id in (select value from json_each($1))`

// ---------------------------------------------------------------------------
// Helpers

const nf = new Intl.NumberFormat()
const dtf = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })

function escapeLike(s: string) {
  return s.replace(/[\\%_]/g, m => '\\' + m)
}

// SQLite stores dates as text or numbers; accept ISO text, "YYYY-MM-DD HH:MM:SS" (UTC) and Unix time.
function parseDate(value: unknown): Date | null {
  if (value == null || value === '') return null
  if (typeof value === 'number') return new Date(value < 1e12 ? value * 1000 : value)
  let s = String(value).trim()
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Number(s)
    return new Date(n < 1e12 ? n * 1000 : n)
  }
  if (/^\d{4}-\d{2}-\d{2} \d/.test(s)) s = s.replace(' ', 'T')
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) s += 'Z'
  const d = new Date(s)
  return isNaN(d.getTime()) ? null : d
}

function relative(d: Date) {
  const sec = (d.getTime() - Date.now()) / 1000
  const abs = Math.abs(sec)
  if (abs < 45) return 'just now'
  if (abs < 3600) return rtf.format(Math.round(sec / 60), 'minute')
  if (abs < 86400) return rtf.format(Math.round(sec / 3600), 'hour')
  if (abs < 86400 * 7) return rtf.format(Math.round(sec / 86400), 'day')
  if (abs < 86400 * 30) return rtf.format(Math.round(sec / (86400 * 7)), 'week')
  if (abs < 86400 * 365) return rtf.format(Math.round(sec / (86400 * 30.44)), 'month')
  return rtf.format(Math.round(sec / (86400 * 365.25)), 'year')
}

function absolute(d: Date) {
  return dtf.format(d)
}

function safeHref(url: string): string | null {
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null
  } catch {
    return null
  }
}

function displayUrl(url: string) {
  try {
    const u = new URL(url)
    const path = u.pathname === '/' ? '' : u.pathname
    return u.host.replace(/^www\./, '') + path + u.search
  } catch {
    return url
  }
}

function humanize(status: string) {
  const s = String(status ?? '').replace(/_/g, ' ')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function readState(r: Reference): 'unread' | 'read' | 'dismissed' {
  if (r.status === 'dismissed') return 'dismissed'
  return r.reviewed_at ? 'read' : 'unread'
}

function splitLabels(v: string | null): string[] {
  return v ? String(v).split(SEP).filter(Boolean) : []
}

function splitIdeas(v: string | null): LinkedIdea[] {
  if (!v) return []
  return String(v)
    .split(SEP)
    .filter(Boolean)
    .map(part => {
      const [id, status, ...rest] = part.split(SUB_SEP)
      return { id, status, title: rest.join(SUB_SEP) }
    })
}

// Ids are numbers, but integers beyond 2^53 arrive as strings; keep them as strings then.
function idValue(key: string): number | string {
  const n = Number(key)
  return /^-?\d+$/.test(key) && Number.isSafeInteger(n) ? n : key
}

function idsJson(ids: string[]) {
  return JSON.stringify(ids.map(idValue))
}

function plural(n: number, one: string, many: string) {
  return `${nf.format(n)} ${n === 1 ? one : many}`
}

function errorText(e: any) {
  return e?.message ?? String(e)
}

// ---------------------------------------------------------------------------
// Styles (built on the stylesheet that is already loaded)

const CSS = `
.refs { max-width: 1100px; }
.refs-head p { margin: 0; }
.toolbar { margin-top: 16px; }
.tabs { display: inline-flex; border: 1px solid var(--mx-border); border-radius: var(--mx-radius); overflow: hidden; }
.tabs button { border: 0; border-radius: 0; background: transparent; color: var(--mx-fg); padding: 6px 12px; }
.tabs button + button { border-left: 1px solid var(--mx-border); }
.tabs button[aria-pressed="true"] { background: var(--mx-accent); color: var(--mx-accent-fg); }
.tabs .count { margin-left: 6px; opacity: .7; font-variant-numeric: tabular-nums; font-weight: 400; }
.search { flex: 1 1 200px; min-width: 0; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.notice { margin: 0; display: flex; align-items: center; gap: 8px; }
.bulk { padding: 8px 12px; border: 1px solid var(--mx-border); border-radius: var(--mx-radius); background: var(--mx-subtle); }
.bulk .divider { width: 1px; align-self: stretch; background: var(--mx-border); margin: 0 4px; }
.bulk input { width: 160px; }
.small-btn { padding: 4px 10px; font-size: .8125rem; }
.refs-table { table-layout: fixed; }
.refs-table .c-check { width: 40px; padding-right: 0; }
.refs-table th.c-added { width: 140px; }
.refs-table th.c-status { width: 150px; }
.refs-table tbody tr.ref-row { cursor: pointer; }
.refs-table tbody tr.is-selected { background: var(--mx-subtle); }
.refs-table.is-refreshing tbody { opacity: .6; }
.ref-cell { min-width: 0; }
.ref-title { display: block; max-width: 100%; padding: 0; border: 0; border-radius: 4px; background: none; color: var(--mx-fg); font-weight: 400; text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
tr.is-unread .ref-title { font-weight: 600; }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--mx-accent); margin-right: 8px; vertical-align: 1px; }
.ref-url { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: .8125rem; color: var(--mx-muted); text-decoration: none; }
a.ref-url:hover { color: var(--mx-fg); text-decoration: underline; }
.ref-excerpt { margin: 4px 0 0; font-size: .8125rem; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; max-width: 75ch; }
.ref-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-top: 6px; }
.ref-meta .in-ideas { font-size: .75rem; color: var(--mx-muted); margin-left: 4px; }
.tag { display: inline-flex; align-items: center; gap: 2px; font-size: .75rem; line-height: 1.6; border: 1px solid var(--mx-border); border-radius: 4px; padding: 0 6px; color: var(--mx-muted); background: var(--mx-bg); }
.tag-edit { color: var(--mx-fg); padding-right: 2px; }
.tag-x { display: inline-flex; padding: 2px; border: 0; border-radius: 4px; background: none; color: var(--mx-muted); line-height: 1; }
.tag-x:hover { color: var(--mx-fg); background: var(--mx-subtle); }
.ref-added-inline { display: none; font-size: .75rem; margin-top: 4px; }
.ref-details { margin-top: 8px; padding-top: 12px; border-top: 1px solid var(--mx-border); cursor: auto; display: flex; flex-direction: column; gap: 12px; }
.detail-title { font-size: .75rem; font-weight: 600; text-transform: uppercase; letter-spacing: .04em; color: var(--mx-muted); margin-bottom: 4px; }
.ref-note { white-space: pre-wrap; margin: 0; font-size: .8125rem; max-width: 75ch; }
.url-field { font-weight: 400; font-size: .75rem; color: var(--mx-muted); max-width: 640px; }
.url-field input { width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .8125rem; color: var(--mx-fg); background: var(--mx-subtle); }
.label-editor input { width: 180px; }
.idea-list { margin: 0; padding-left: 18px; font-size: .8125rem; }
.small { font-size: .75rem; }
.status { font-size: .8125rem; font-weight: 500; }
.status-cell button { margin-top: 8px; padding: 4px 10px; font-size: .8125rem; }
.empty-row:hover { background: none !important; }
.empty-row td { padding: 24px 10px; color: var(--mx-muted); }
.pager { margin-top: 12px; }
.pager .spacer { flex: 1; }
.pager .page-of { font-variant-numeric: tabular-nums; }
.composer { max-width: 720px; }
.composer h2 { margin: 0 0 8px; }
.composer form { max-width: none; }
.composer input[type="text"], .composer textarea { width: 100%; }
.composer-refs { list-style: none; margin: 0 0 16px; padding: 0; border: 1px solid var(--mx-border); border-radius: var(--mx-radius); }
.composer-refs li { display: flex; align-items: center; gap: 8px; padding: 6px 6px 6px 10px; }
.composer-refs li + li { border-top: 1px solid var(--mx-border); }
.composer-refs .t { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
label.check { flex-direction: row; align-items: center; gap: 8px; font-weight: 400; }
@media (max-width: 700px) {
  .refs-table .c-added { display: none; }
  .ref-added-inline { display: block; }
  .refs-table th.c-status { width: 124px; }
}
`

// ---------------------------------------------------------------------------
// Page

export default function Page() {
  const [tab, setTab] = useState<Tab>('all')
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [labelFilter, setLabelFilter] = useState('')
  const [page, setPage] = useState(0)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set())
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [bulkLabel, setBulkLabel] = useState('')
  const [composer, setComposer] = useState<Composer | null>(null)
  const [createdBy, setCreatedBy] = useState('')
  const composerRef = useRef<HTMLElement>(null)
  const composerKey = useRef(0)

  // Debounce the search box by 300 ms.
  useEffect(() => {
    if (searchInput === search) return
    const t = setTimeout(() => {
      setSearch(searchInput)
      setPage(0)
      setSelected(new Set())
    }, 300)
    return () => clearTimeout(t)
  }, [searchInput, search])

  // Clear success notes after a few seconds.
  useEffect(() => {
    if (!notice || notice.kind !== 'ok') return
    const t = setTimeout(() => setNotice(null), 5000)
    return () => clearTimeout(t)
  }, [notice])

  // Bring the new-idea form into view when it opens.
  const composerOpenKey = composer?.key
  useEffect(() => {
    if (composerOpenKey != null && composerRef.current) {
      composerRef.current.scrollIntoView({ block: 'start', behavior: 'smooth' })
    }
  }, [composerOpenKey])

  const filterParams = useMemo(
    () => [tab, `%${escapeLike(search.trim())}%`, labelFilter],
    [tab, search, labelFilter]
  )
  const listParams = useMemo(
    () => [...filterParams, PAGE_SIZE, page * PAGE_SIZE],
    [filterParams, page]
  )

  const stats = useQuery(DB, STATS_SQL, NO_PARAMS)
  const labels = useQuery(DB, LABELS_SQL, NO_PARAMS)
  const count = useQuery(DB, COUNT_SQL, filterParams)
  const list = useQuery(DB, LIST_SQL, listParams)
  const people = useQuery(DB, PEOPLE_SQL, NO_PARAMS, { enabled: composer != null })
  const directions = useQuery(DB, DIRECTIONS_SQL, NO_PARAMS, { enabled: composer != null })

  const markRead = useMutation(DB, MARK_READ_SQL)
  const markUnread = useMutation(DB, MARK_UNREAD_SQL)
  const addLabelM = useMutation(DB, ADD_LABEL_SQL)
  const removeLabelM = useMutation(DB, REMOVE_LABEL_SQL)
  const insertIdea = useMutation(DB, INSERT_IDEA_SQL)
  const linkRefs = useMutation(DB, LINK_REFS_SQL)

  // Keep the previous results on screen while a new page or filter loads.
  const lastList = useRef<any>(null)
  if (list.data) lastList.current = list.data
  const lastCount = useRef<any>(null)
  if (count.data) lastCount.current = count.data

  const rows: Reference[] = (list.data ?? lastList.current)?.rows ?? []
  const countRow = (count.data ?? lastCount.current)?.rows?.[0]
  const total = countRow ? Number(countRow.n) || 0 : null
  const pageCount = Math.max(1, Math.ceil((total ?? 0) / PAGE_SIZE))

  const statsRow = stats.rows[0]
  const allTotal = statsRow ? Number(statsRow.total) || 0 : null
  const unreadTotal = statsRow ? Number(statsRow.unread) || 0 : null
  const readTotal = statsRow ? Number(statsRow.read) || 0 : null

  // If a change empties the last page, step back to the new last page.
  useEffect(() => {
    if (total != null && page > pageCount - 1) setPage(pageCount - 1)
  }, [total, pageCount, page])

  const pageIds = rows.map(r => String(r.id))
  const selectedRows = rows.filter(r => selected.has(String(r.id)))
  const selectedIds = selectedRows.map(r => String(r.id))
  const selUnread = selectedRows.filter(r => readState(r) === 'unread').map(r => String(r.id))
  const selRead = selectedRows.filter(r => readState(r) === 'read').map(r => String(r.id))
  const allSelected = pageIds.length > 0 && pageIds.every(id => selected.has(id))
  const someSelected = pageIds.some(id => selected.has(id))
  const writing =
    markRead.loading || markUnread.loading || addLabelM.loading || removeLabelM.loading
  const composerIds = new Set((composer?.refs ?? []).map(r => String(r.id)))

  const selectAllRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someSelected && !allSelected
  })

  const hasFilters = search !== '' || labelFilter !== '' || tab !== 'all'

  function refreshAll() {
    list.refetch()
    count.refetch()
    stats.refetch()
    labels.refetch()
  }

  function changeTab(next: Tab) {
    setTab(next)
    setPage(0)
    setSelected(new Set())
  }

  function changeLabelFilter(next: string) {
    setLabelFilter(next)
    setPage(0)
    setSelected(new Set())
  }

  function clearFilters() {
    setSearchInput('')
    setSearch('')
    setLabelFilter('')
    setTab('all')
    setPage(0)
    setSelected(new Set())
  }

  function goToPage(next: number) {
    setPage(Math.min(Math.max(0, next), pageCount - 1))
    setSelected(new Set())
    window.scrollTo(0, 0)
  }

  function toggleSelect(id: string) {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleSelectAll() {
    setSelected(allSelected ? new Set() : new Set(pageIds))
  }

  function toggleExpand(id: string) {
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  // Runs one write for some references, shows the outcome, then reloads the data.
  async function runWrite(ids: string[], action: () => Promise<unknown>, okText: string) {
    if (ids.length === 0) return false
    setBusyIds(prev => new Set([...prev, ...ids]))
    setNotice(null)
    try {
      await action()
      setNotice({ kind: 'ok', text: okText })
      refreshAll()
      return true
    } catch (e) {
      setNotice({ kind: 'error', text: `Couldn’t save: ${errorText(e)}` })
      return false
    } finally {
      setBusyIds(prev => {
        const next = new Set(prev)
        ids.forEach(id => next.delete(id))
        return next
      })
    }
  }

  async function setRead(ids: string[], read: boolean) {
    const done = await runWrite(
      ids,
      () => (read ? markRead.run([idsJson(ids)]) : markUnread.run([idsJson(ids)])),
      `Marked ${plural(ids.length, 'reference', 'references')} as ${read ? 'read' : 'unread'}.`
    )
    if (done) {
      setSelected(prev => {
        const next = new Set(prev)
        ids.forEach(id => next.delete(id))
        return next
      })
    }
  }

  function addLabel(ids: string[], label: string) {
    const l = label.trim()
    if (!l) return Promise.resolve(false)
    return runWrite(
      ids,
      () => addLabelM.run([idsJson(ids), l]),
      ids.length === 1
        ? `Added the label “${l}”.`
        : `Added the label “${l}” to ${plural(ids.length, 'reference', 'references')}.`
    )
  }

  function removeLabel(ids: string[], label: string) {
    const l = label.trim()
    if (!l) return Promise.resolve(false)
    return runWrite(
      ids,
      () => removeLabelM.run([idsJson(ids), l]),
      ids.length === 1
        ? `Removed the label “${l}”.`
        : `Removed the label “${l}” from ${plural(ids.length, 'reference', 'references')}.`
    )
  }

  async function bulkAddLabel() {
    if (await addLabel(selectedIds, bulkLabel)) setBulkLabel('')
  }

  async function bulkRemoveLabel() {
    const l = bulkLabel.trim()
    if (!l) return
    const ok = confirm(
      `Remove the label “${l}” from ${plural(selectedIds.length, 'selected reference', 'selected references')}?`
    )
    if (ok && (await removeLabel(selectedIds, l))) setBulkLabel('')
  }

  // --- New idea ------------------------------------------------------------

  function openComposer(refs: Reference[]) {
    if (refs.length === 0) return
    if (composer) {
      setComposer(c => {
        if (!c) return c
        const have = new Set(c.refs.map(r => String(r.id)))
        return { ...c, refs: [...c.refs, ...refs.filter(r => !have.has(String(r.id)))] }
      })
      return
    }
    composerKey.current += 1
    setComposer({
      key: composerKey.current,
      refs,
      initialTitle: refs.length === 1 ? refs[0].title ?? '' : '',
      busy: false,
      error: null,
      createdId: null,
    })
  }

  function removeFromComposer(id: string) {
    setComposer(c => (c ? { ...c, refs: c.refs.filter(r => String(r.id) !== id) } : c))
  }

  async function createIdea(form: IdeaForm) {
    if (!composer || composer.busy) return
    const refIds = composer.refs.map(r => String(r.id))
    if (refIds.length === 0) return
    const json = idsJson(refIds)
    let ideaId = composer.createdId
    setComposer(c => (c ? { ...c, busy: true, error: null } : c))
    setNotice(null)
    try {
      if (ideaId == null) {
        const res: any = await insertIdea.run([
          form.title.trim(),
          form.direction.trim(),
          form.createdBy.trim(),
        ])
        ideaId = res?.rows?.[0]?.id ?? null
        if (ideaId == null) {
          throw new Error(
            'The idea was saved, but its id did not come back, so the references were not linked. Link them by hand.'
          )
        }
        const created = ideaId
        setComposer(c => (c ? { ...c, createdId: created } : c))
      }
      await linkRefs.run([ideaId, json])
      if (form.markAsRead) await markRead.run([json])

      setNotice({
        kind: 'ok',
        text: `Created idea #${ideaId} “${form.title.trim()}” from ${plural(refIds.length, 'reference', 'references')}.`,
      })
      setComposer(null)
      setSelected(new Set())
      refreshAll()
    } catch (e) {
      const msg =
        ideaId != null
          ? `Idea #${ideaId} was created, but linking the references failed: ${errorText(e)}`
          : `Couldn’t create the idea: ${errorText(e)}`
      setComposer(c => (c ? { ...c, busy: false, error: msg } : c))
    }
  }

  function cancelComposer() {
    if (composer?.createdId != null) {
      const ok = confirm(
        `Idea #${composer.createdId} exists but its references aren’t linked yet. Close the form anyway?`
      )
      if (!ok) return
      refreshAll()
    }
    setComposer(null)
  }

  // --- Render --------------------------------------------------------------

  const firstLoad = rows.length === 0 && list.loading && !lastList.current
  const refreshing = list.loading && rows.length > 0

  let emptyText = 'No references yet.'
  if (search) emptyText = `No references match “${search}”`
  else if (labelFilter) emptyText = `No references labelled “${labelFilter}”`
  if (!search && !labelFilter && tab === 'unread') emptyText = 'No unread references. You’re all caught up.'
  if (!search && !labelFilter && tab === 'read') emptyText = 'No references have been read yet.'
  if ((search || labelFilter) && tab !== 'all') emptyText += ` in ${tab === 'unread' ? 'Unread' : 'Read'}`
  if (search || labelFilter) emptyText += '.'

  const from = page * PAGE_SIZE + 1
  const to = page * PAGE_SIZE + rows.length
  const allLabelNames: string[] = labels.rows.map((l: any) => String(l.label))
  const bulkLabelValue = bulkLabel.trim()

  return (
    <div className='refs stack'>
      <style>{CSS}</style>

      {/* Suggestions shared by every label input on the page */}
      <datalist id='label-options'>
        {allLabelNames.map(l => (
          <option key={l} value={l} />
        ))}
      </datalist>

      <header className='refs-head'>
        <h1>References</h1>
        <p className='muted'>
          {stats.error
            ? `Couldn’t load counts: ${stats.error.message}`
            : allTotal == null
              ? 'Loading counts…'
              : `${nf.format(unreadTotal ?? 0)} unread · ${nf.format(allTotal)} total`}
        </p>
      </header>

      {composer ? (
        <IdeaComposer
          key={composer.key}
          sectionRef={composerRef}
          composer={composer}
          createdBy={createdBy}
          onCreatedByChange={setCreatedBy}
          people={people.rows.map((p: any) => String(p.name))}
          directions={directions.rows
            .map((d: any) => String(d.direction ?? ''))
            .filter(d => d && d.length <= 60)}
          onRemoveRef={removeFromComposer}
          onCancel={cancelComposer}
          onSubmit={createIdea}
        />
      ) : null}

      <div className='toolbar row'>
        <div className='tabs' role='group' aria-label='Show references'>
          <button type='button' aria-pressed={tab === 'all'} onClick={() => changeTab('all')}>
            All{allTotal != null ? <span className='count'>{nf.format(allTotal)}</span> : null}
          </button>
          <button type='button' aria-pressed={tab === 'unread'} onClick={() => changeTab('unread')}>
            Unread{unreadTotal != null ? <span className='count'>{nf.format(unreadTotal)}</span> : null}
          </button>
          <button type='button' aria-pressed={tab === 'read'} onClick={() => changeTab('read')}>
            Read
            {readTotal != null ? <span className='count'>{nf.format(readTotal)}</span> : null}
          </button>
        </div>

        <label htmlFor='ref-search' className='sr-only'>Search references</label>
        <input
          id='ref-search'
          className='search'
          type='search'
          placeholder='Search title, URL or note'
          value={searchInput}
          onChange={e => setSearchInput(e.currentTarget.value)}
        />

        <label htmlFor='ref-label' className='sr-only'>Filter by label</label>
        <select id='ref-label' value={labelFilter} onChange={e => changeLabelFilter(e.currentTarget.value)}>
          <option value=''>All labels</option>
          {labels.rows.map((l: any) => (
            <option key={String(l.label)} value={String(l.label)}>
              {String(l.label)} ({nf.format(Number(l.n) || 0)})
            </option>
          ))}
        </select>

        {hasFilters ? (
          <button type='button' className='secondary' onClick={clearFilters}>
            Clear filters
          </button>
        ) : null}
      </div>

      {notice ? (
        <p role='status' aria-live='polite' className={notice.kind === 'error' ? 'notice error' : 'notice'}>
          {notice.kind === 'ok' ? <CheckIcon /> : null}
          {notice.text}
        </p>
      ) : null}

      {selectedRows.length > 0 ? (
        <div className='bulk row' role='group' aria-label='Actions for selected references'>
          <strong>{nf.format(selectedRows.length)} selected</strong>
          {selUnread.length > 0 ? (
            <button type='button' className='small-btn' disabled={writing} onClick={() => setRead(selUnread, true)}>
              Mark {nf.format(selUnread.length)} as read
            </button>
          ) : null}
          {selRead.length > 0 ? (
            <button
              type='button'
              className='secondary small-btn'
              disabled={writing}
              onClick={() => setRead(selRead, false)}
            >
              Mark {nf.format(selRead.length)} as unread
            </button>
          ) : null}
          <button
            type='button'
            className='secondary small-btn'
            disabled={composer?.busy}
            onClick={() => openComposer(selectedRows.filter(r => !composerIds.has(String(r.id))))}
          >
            {composer
              ? `Add ${nf.format(selectedRows.filter(r => !composerIds.has(String(r.id))).length)} to the new idea`
              : `Create idea from ${nf.format(selectedRows.length)}`}
          </button>

          <span className='divider' aria-hidden='true' />

          <label htmlFor='bulk-label' className='sr-only'>Label for the selected references</label>
          <input
            id='bulk-label'
            list='label-options'
            placeholder='Label'
            value={bulkLabel}
            onChange={e => setBulkLabel(e.currentTarget.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault()
                bulkAddLabel()
              }
            }}
          />
          <button
            type='button'
            className='secondary small-btn'
            disabled={writing || !bulkLabelValue}
            onClick={bulkAddLabel}
          >
            Add label
          </button>
          <button
            type='button'
            className='secondary small-btn'
            disabled={writing || !bulkLabelValue}
            onClick={bulkRemoveLabel}
          >
            Remove label
          </button>

          <span className='divider' aria-hidden='true' />
          <button type='button' className='secondary small-btn' onClick={() => setSelected(new Set())}>
            Clear selection
          </button>
        </div>
      ) : null}

      {list.error ? (
        <div className='mx-error row'>
          <span>Couldn’t load references: {list.error.message}</span>
          <button type='button' className='secondary' onClick={() => list.refetch()}>
            Retry
          </button>
        </div>
      ) : null}

      <table className={refreshing ? 'refs-table is-refreshing' : 'refs-table'} aria-busy={list.loading}>
        <thead>
          <tr>
            <th scope='col' className='c-check'>
              <input
                ref={selectAllRef}
                type='checkbox'
                aria-label='Select all references on this page'
                checked={allSelected}
                disabled={rows.length === 0}
                onChange={toggleSelectAll}
              />
            </th>
            <th scope='col'>Reference</th>
            <th scope='col' className='c-added'>Added</th>
            <th scope='col' className='c-status'>Status</th>
          </tr>
        </thead>
        <tbody>
          {firstLoad ? (
            <tr className='empty-row'>
              <td colSpan={4}>Loading references…</td>
            </tr>
          ) : rows.length === 0 && !list.loading && !list.error ? (
            <tr className='empty-row'>
              <td colSpan={4}>
                <div className='row'>
                  <span>{emptyText}</span>
                  {hasFilters ? (
                    <button type='button' className='secondary' onClick={clearFilters}>
                      Clear filters
                    </button>
                  ) : null}
                </div>
              </td>
            </tr>
          ) : (
            rows.map(r => {
              const id = String(r.id)
              return (
                <RefRow
                  key={id}
                  r={r}
                  isSelected={selected.has(id)}
                  isExpanded={expanded.has(id)}
                  busy={busyIds.has(id)}
                  composerOpen={composer != null}
                  inComposer={composerIds.has(id)}
                  onToggleSelect={toggleSelect}
                  onToggleExpand={toggleExpand}
                  onSetRead={setRead}
                  onAddLabel={(l: string) => addLabel([id], l)}
                  onRemoveLabel={(l: string) => removeLabel([id], l)}
                  onUseForIdea={() => openComposer([r])}
                />
              )
            })
          )}
        </tbody>
      </table>

      {total != null && total > 0 ? (
        <nav className='pager row' aria-label='Pagination'>
          <span className='muted'>
            Showing {nf.format(from)}–{nf.format(to)} of {plural(total, 'reference', 'references')}
            {refreshing ? ' · Updating…' : ''}
          </span>
          <span className='spacer' />
          <button type='button' className='secondary' disabled={page === 0} onClick={() => goToPage(page - 1)}>
            Previous
          </button>
          <span className='page-of'>
            Page {nf.format(page + 1)} of {nf.format(pageCount)}
          </span>
          <button
            type='button'
            className='secondary'
            disabled={page >= pageCount - 1}
            onClick={() => goToPage(page + 1)}
          >
            Next
          </button>
        </nav>
      ) : null}
    </div>
  )
}

// ---------------------------------------------------------------------------
// New idea form

function IdeaComposer(props: {
  sectionRef: any
  composer: Composer
  createdBy: string
  onCreatedByChange: (v: string) => void
  people: string[]
  directions: string[]
  onRemoveRef: (id: string) => void
  onCancel: () => void
  onSubmit: (form: IdeaForm) => void
}) {
  const { sectionRef, composer, createdBy, onCreatedByChange, people, directions, onRemoveRef, onCancel, onSubmit } =
    props
  const [title, setTitle] = useState(composer.initialTitle)
  const [direction, setDirection] = useState('')
  const [markAsRead, setMarkAsRead] = useState(true)
  const uid = useId()
  const locked = composer.createdId != null
  const missing: string[] = []
  if (!title.trim()) missing.push('a title')
  if (!direction.trim()) missing.push('a direction')
  if (!createdBy.trim()) missing.push('who it’s created by')
  if (composer.refs.length === 0) missing.push('at least one reference')
  const ready = locked ? composer.refs.length > 0 : missing.length === 0

  function submit(e: any) {
    e.preventDefault()
    if (!ready || composer.busy) return
    onSubmit({ title, direction, createdBy, markAsRead })
  }

  return (
    <section className='card composer' ref={sectionRef} aria-labelledby={`${uid}-h`}>
      <h2 id={`${uid}-h`}>
        New idea from {plural(composer.refs.length, 'reference', 'references')}
      </h2>

      {composer.refs.length > 0 ? (
        <ul className='composer-refs'>
          {composer.refs.map(r => (
            <li key={String(r.id)}>
              <span className='t' title={r.title}>{r.title}</span>
              <button
                type='button'
                className='secondary small-btn'
                disabled={composer.busy || locked}
                aria-label={`Remove “${r.title}” from the new idea`}
                onClick={() => onRemoveRef(String(r.id))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className='muted'>Select references in the table and choose “Add to the new idea”.</p>
      )}

      <form onSubmit={submit}>
        <label>
          Title
          <input
            type='text'
            value={title}
            disabled={locked}
            onChange={e => setTitle(e.currentTarget.value)}
          />
        </label>

        <label>
          Direction
          <textarea
            rows={3}
            value={direction}
            disabled={locked}
            onChange={e => setDirection(e.currentTarget.value)}
          />
        </label>
        {directions.length > 0 && !locked ? (
          <div className='row'>
            <span className='muted small'>Used before:</span>
            {directions.map(d => (
              <button
                key={d}
                type='button'
                className='secondary small-btn'
                aria-pressed={direction === d}
                onClick={() => setDirection(d)}
              >
                {d}
              </button>
            ))}
          </div>
        ) : null}

        <label>
          Created by
          <input
            type='text'
            list={`${uid}-people`}
            value={createdBy}
            disabled={locked}
            onChange={e => onCreatedByChange(e.currentTarget.value)}
          />
        </label>
        <datalist id={`${uid}-people`}>
          {people.map(p => (
            <option key={p} value={p} />
          ))}
        </datalist>

        <label className='check'>
          <input type='checkbox' checked={markAsRead} onChange={e => setMarkAsRead(e.currentTarget.checked)} />
          Mark these references as read
        </label>

        <p className='muted small' style={{ margin: 0 }}>
          The idea gets the table’s default status (research_todo) and is linked to every reference listed above.
        </p>

        {composer.error ? <p className='error' role='alert' style={{ margin: 0 }}>{composer.error}</p> : null}

        <div className='row'>
          <button type='submit' disabled={!ready || composer.busy}>
            {composer.busy
              ? 'Saving…'
              : locked
                ? `Link references to idea #${composer.createdId}`
                : 'Create idea'}
          </button>
          <button type='button' className='secondary' disabled={composer.busy} onClick={onCancel}>
            Cancel
          </button>
          {!ready && !locked ? <span className='muted small'>Still needed: {missing.join(', ')}.</span> : null}
        </div>
      </form>
    </section>
  )
}

// ---------------------------------------------------------------------------
// One reference row

function RefRow(props: {
  r: Reference
  isSelected: boolean
  isExpanded: boolean
  busy: boolean
  composerOpen: boolean
  inComposer: boolean
  onToggleSelect: (id: string) => void
  onToggleExpand: (id: string) => void
  onSetRead: (ids: string[], read: boolean) => void
  onAddLabel: (label: string) => Promise<boolean>
  onRemoveLabel: (label: string) => Promise<boolean>
  onUseForIdea: () => void
}) {
  const {
    r,
    isSelected,
    isExpanded,
    busy,
    composerOpen,
    inComposer,
    onToggleSelect,
    onToggleExpand,
    onSetRead,
    onAddLabel,
    onRemoveLabel,
    onUseForIdea,
  } = props
  const id = String(r.id)
  const state = readState(r)
  const unread = state === 'unread'
  const title = r.title || 'Untitled'
  const url = r.url ? String(r.url) : ''
  const href = url ? safeHref(url) : null
  const created = parseDate(r.created_at)
  const reviewed = parseDate(r.reviewed_at)
  const labelList = splitLabels(r.labels)
  const ideas = splitIdeas(r.ideas)
  const detailsId = `ref-details-${id}`

  // Clicking anywhere on the row opens or closes it, except on controls, inside the details, or while selecting text.
  function onRowClick(e: any) {
    const target = e.target as HTMLElement
    if (target.closest('a, button, input, select, textarea, label, .ref-details')) return
    const sel = window.getSelection ? window.getSelection() : null
    if (sel && sel.toString()) return
    onToggleExpand(id)
  }

  const rowClass = ['ref-row', unread ? 'is-unread' : '', isSelected ? 'is-selected' : '']
    .filter(Boolean)
    .join(' ')

  return (
    <tr className={rowClass} onClick={onRowClick}>
      <td className='c-check'>
        <input
          type='checkbox'
          aria-label={`Select “${title}”`}
          checked={isSelected}
          onChange={() => onToggleSelect(id)}
        />
      </td>

      <td className='ref-cell'>
        <button
          type='button'
          className='ref-title'
          title={title}
          aria-expanded={isExpanded}
          aria-controls={isExpanded ? detailsId : undefined}
          onClick={() => onToggleExpand(id)}
        >
          {unread ? <span className='dot' aria-hidden='true' /> : null}
          {title}
        </button>

        {url ? (
          href ? (
            <a className='ref-url' href={href} target='_blank' rel='noopener noreferrer' title={url}>
              {displayUrl(url)}
            </a>
          ) : (
            <span className='ref-url' title={url}>{url}</span>
          )
        ) : (
          <span className='ref-url'>No URL</span>
        )}

        {r.note && !isExpanded ? <p className='ref-excerpt'>{r.note}</p> : null}

        {!isExpanded && (labelList.length > 0 || ideas.length > 0) ? (
          <div className='ref-meta'>
            {labelList.map(l => (
              <span className='tag' key={l}>{l}</span>
            ))}
            {ideas.length > 0 ? (
              <span className='in-ideas'>In {plural(ideas.length, 'idea', 'ideas')}</span>
            ) : null}
          </div>
        ) : null}

        <div className='ref-added-inline muted'>
          Added {created ? relative(created) : '—'} by {r.created_by}
        </div>

        {isExpanded ? (
          <div id={detailsId} className='ref-details'>
            <div>
              <div className='detail-title'>Note</div>
              {r.note ? <p className='ref-note'>{r.note}</p> : <span className='muted small'>No note.</span>}
            </div>

            {url ? (
              <label className='url-field'>
                Full URL: click to select, then press Ctrl+C or ⌘C to copy
                <input
                  readOnly
                  value={url}
                  onFocus={e => e.currentTarget.select()}
                  onClick={e => e.currentTarget.select()}
                />
              </label>
            ) : null}

            <LabelEditor
              title={title}
              labels={labelList}
              busy={busy}
              onAdd={onAddLabel}
              onRemove={onRemoveLabel}
            />

            <div>
              <div className='detail-title'>Ideas</div>
              {ideas.length > 0 ? (
                <ul className='idea-list'>
                  {ideas.map(i => (
                    <li key={i.id}>
                      #{i.id} {i.title} <span className='muted'>· {humanize(i.status)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <span className='muted small'>Not used in any idea yet.</span>
              )}
              <div className='row' style={{ marginTop: 8 }}>
                <button
                  type='button'
                  className='secondary small-btn'
                  disabled={inComposer}
                  onClick={onUseForIdea}
                >
                  {inComposer
                    ? 'In the new idea'
                    : composerOpen
                      ? 'Add to the new idea'
                      : 'Create idea from this reference'}
                </button>
              </div>
            </div>

            <p className='muted small' style={{ margin: 0 }}>
              Added {created ? absolute(created) : r.created_at} by {r.created_by}
              {reviewed ? ` · Read ${absolute(reviewed)}` : ''}
            </p>
          </div>
        ) : null}
      </td>

      <td className='c-added'>
        <div title={created ? absolute(created) : String(r.created_at)}>
          {created ? relative(created) : String(r.created_at)}
        </div>
        <div
          className='muted small'
          title={r.created_by}
          style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
        >
          {r.created_by}
        </div>
      </td>

      <td className='status-cell'>
        <div className='status'>{humanize(state)}</div>
        {state === 'read' && reviewed ? (
          <div className='muted small' title={absolute(reviewed)}>{relative(reviewed)}</div>
        ) : null}
        {state !== 'dismissed' ? (
          <button type='button' className='secondary' disabled={busy} onClick={() => onSetRead([id], unread)}>
            {busy ? 'Saving…' : unread ? 'Mark as read' : 'Mark as unread'}
          </button>
        ) : null}
      </td>
    </tr>
  )
}

// ---------------------------------------------------------------------------
// Labels of one reference: remove with ×, add from the input (suggests existing labels)

function LabelEditor(props: {
  title: string
  labels: string[]
  busy: boolean
  onAdd: (label: string) => Promise<boolean>
  onRemove: (label: string) => Promise<boolean>
}) {
  const { title, labels, busy, onAdd, onRemove } = props
  const [value, setValue] = useState('')
  const inputId = useId()
  const v = value.trim()
  const exists = labels.includes(v)

  async function submit() {
    if (!v || exists || busy) return
    if (await onAdd(v)) setValue('')
  }

  return (
    <div className='label-editor'>
      <div className='detail-title'>Labels</div>
      <div className='row' style={{ gap: 4, marginBottom: 8 }}>
        {labels.length === 0 ? <span className='muted small'>No labels yet.</span> : null}
        {labels.map(l => (
          <span className='tag tag-edit' key={l}>
            {l}
            <button
              type='button'
              className='tag-x'
              aria-label={`Remove the label “${l}”`}
              title={`Remove “${l}”`}
              disabled={busy}
              onClick={() => onRemove(l)}
            >
              <XIcon />
            </button>
          </span>
        ))}
      </div>
      <div className='row'>
        <label htmlFor={inputId} className='sr-only'>New label for “{title}”</label>
        <input
          id={inputId}
          list='label-options'
          placeholder='New label'
          value={value}
          onChange={e => setValue(e.currentTarget.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault()
              submit()
            }
          }}
        />
        <button type='button' className='secondary small-btn' disabled={busy || !v || exists} onClick={submit}>
          Add label
        </button>
        {exists ? <span className='muted small'>Already has this label.</span> : null}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Icons

function CheckIcon() {
  return (
    <svg width='16' height='16' viewBox='0 0 16 16' aria-hidden='true' focusable='false'>
      <path
        d='M3 8.5l3 3 7-7'
        fill='none'
        stroke='currentColor'
        strokeWidth='1.75'
        strokeLinecap='round'
        strokeLinejoin='round'
      />
    </svg>
  )
}

function XIcon() {
  return (
    <svg width='12' height='12' viewBox='0 0 12 12' aria-hidden='true' focusable='false'>
      <path d='M3 3l6 6M9 3l-6 6' fill='none' stroke='currentColor' strokeWidth='1.5' strokeLinecap='round' />
    </svg>
  )
}
