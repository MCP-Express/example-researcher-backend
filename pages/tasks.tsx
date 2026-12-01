import { Fragment, useEffect, useRef, useState } from 'react'
import { query, useQuery } from '@mcpexpress/page'

// The connector this page queries, by its name on the Connectors page.
const DB = 'content_tasks_db_local'
const REFRESH_MS = 60_000
const PAGE_SIZE = 100
const NO_PARAMS: unknown[] = []

// ---------------------------------------------------------------------------
// SQL

// lease_expires_at may be ISO text, 'YYYY-MM-DD HH:MM:SS' or Unix seconds.
const LEASE_JD = `(
  case when typeof(lease_expires_at) in ('integer', 'real')
       then julianday(lease_expires_at, 'unixepoch')
       else julianday(lease_expires_at) end)`

const ACTIVE = `(claimed_by is not null and (lease_expires_at is null or ${LEASE_JD} >= julianday('now')))`
const EXPIRED = `(claimed_by is not null and lease_expires_at is not null and ${LEASE_JD} < julianday('now'))`

// The agent has handed these over (research_complete / writing_complete); a human has to act.
const REVIEW_STATUSES = ['research_review', 'pr_review']
const REVIEW_SQL = `(${REVIEW_STATUSES.map(s => `'${s}'`).join(', ')})`
const REVIEW_LABEL: Record<string, string> = {
  research_review: 'Approve angle and slug',
  pr_review: 'Review the PR',
}

const STATS_SQL = `
  select coalesce(sum(status not in ('done', 'cancelled')), 0) as ideas,
         coalesce(sum(status in ${REVIEW_SQL}), 0) as review,
         coalesce(sum(${ACTIVE}), 0) as claimed,
         coalesce(sum(${EXPIRED}), 0) as expired,
         max(updated_at) as last_updated
    from idea`

// Pipeline rank, earliest stage = lowest. The furthest-along ideas are listed first.
// 'done' is left out of this view. Unknown statuses rank 0 (last).
const RANK = `
  case status
    when 'research_todo' then 1
    when 'researching' then 2
    when 'research_review' then 3
    when 'writing_todo' then 4
    when 'writing' then 5
    when 'pr_review' then 6
    else 0 end`

// Furthest stage first; within a stage, oldest idea first.
const LIST_SQL = `
  select id, title, direction, status, angle, proposed_angles, slug, pr_url, revision,
         claimed_by, started_at, lease_expires_at, created_by, created_at, updated_at,
         ${ACTIVE} as is_active,
         ${EXPIRED} as is_expired
    from idea
   where status not in ('done', 'cancelled')
   order by ${RANK} desc, created_at asc, id asc
   limit ?1`

const NOW_SQL = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
const FEEDBACK_SQL = `
  select id, stage, body, author, resolved_at, reply, created_at
    from feedback where idea_id = ?1 order by id desc`
const DOCS_SQL = `
  select id, kind, title, url, content
    from document where idea_id = ?1 order by id`

// ---------------------------------------------------------------------------
// Writes (the page writes to the same file as the agents; statuses follow src/db.ts TRANSITIONS)
//   research_review → writing_todo   approve angle + slug
//   research_review → research_todo  send back (feedback stage 'research')
//   pr_review       → done           approve PR
//   pr_review       → writing_todo   request changes (feedback stage 'pr', revision + 1)

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/

async function assertStatus(id: number, expected: string) {
  const r = await query(DB, 'select status from idea where id = ?1', [id])
  const actual = r.rows[0]?.status
  if (actual !== expected) {
    throw new Error(`This idea is now “${actual ?? 'missing'}”, not “${expected}”. Nothing was changed.`)
  }
}

function logChange(id: number, from: string, to: string) {
  return query(
    DB,
    `insert into event (entity, entity_id, type, actor, data, created_at)
     values ('idea', ?1, 'idea.status_changed', 'human', ?2, ${NOW_SQL})`,
    [id, JSON.stringify({ from, to })],
  )
}

async function approveResearch(id: number, angle: string, slug: string) {
  await assertStatus(id, 'research_review')
  const taken = await query(DB, 'select id from idea where slug = ?1 and id <> ?2', [slug, id])
  if (taken.rows.length > 0) throw new Error(`The slug “${slug}” is already used by idea #${taken.rows[0].id}.`)
  await query(
    DB,
    `update idea set angle = ?1, slug = ?2, status = 'writing_todo', updated_at = ${NOW_SQL}
      where id = ?3 and status = 'research_review'`,
    [angle, slug, id],
  )
  await logChange(id, 'research_review', 'writing_todo')
}

async function sendBackResearch(id: number, comment: string) {
  await assertStatus(id, 'research_review')
  await query(
    DB,
    `insert into feedback (idea_id, stage, body, author, created_at) values (?1, 'research', ?2, 'human', ${NOW_SQL})`,
    [id, comment],
  )
  await query(
    DB,
    `update idea set status = 'research_todo', updated_at = ${NOW_SQL} where id = ?1 and status = 'research_review'`,
    [id],
  )
  await logChange(id, 'research_review', 'research_todo')
}

async function approvePr(id: number) {
  await assertStatus(id, 'pr_review')
  await query(DB, `update idea set status = 'done', updated_at = ${NOW_SQL} where id = ?1 and status = 'pr_review'`, [id])
  await logChange(id, 'pr_review', 'done')
}

async function requestPrChanges(id: number, comment: string) {
  await assertStatus(id, 'pr_review')
  await query(
    DB,
    `insert into feedback (idea_id, stage, body, author, created_at) values (?1, 'pr', ?2, 'human', ${NOW_SQL})`,
    [id, comment],
  )
  await query(
    DB,
    `update idea set status = 'writing_todo', revision = revision + 1, updated_at = ${NOW_SQL}
      where id = ?1 and status = 'pr_review'`,
    [id],
  )
  await logChange(id, 'pr_review', 'writing_todo')
}

// ---------------------------------------------------------------------------
// Helpers

function parseAngles(raw: string | null): string[] {
  if (!raw) return []
  try {
    const v = JSON.parse(raw)
    return Array.isArray(v) ? v.map(String) : []
  } catch {
    return [raw]
  }
}

const nf = new Intl.NumberFormat()
const dtf = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const tf = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })
const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })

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

function humanize(status: string) {
  const s = String(status ?? '').replace(/_/g, ' ')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function fmt(value: unknown) {
  const d = parseDate(value)
  return d ? dtf.format(d) : '—'
}

// ---------------------------------------------------------------------------
// Styles

const CSS = `
.ideas { max-width: 960px; }
.ideas-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px 16px; }
.ideas-head h1 { margin: 0; }
.ideas-head .spacer { flex: 1; }
.stats { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); margin-top: 16px; }
.stats > div { border: 1px solid var(--mx-border); border-radius: var(--mx-radius); padding: 12px 16px; }
.stats .label { font-size: .75rem; color: var(--mx-muted); }
.stats .stat { line-height: 1.2; }
.stats .warn { color: #b45309; }
.idea-list { list-style: none; margin: 0; padding: 0; border: 1px solid var(--mx-border); border-radius: var(--mx-radius); overflow: hidden; }
.idea-list.is-refreshing { opacity: .6; }
.idea-list > li { border-bottom: 1px solid var(--mx-border); }
.idea-list > li:last-child { border-bottom: 0; }
.idea-list > li.review { box-shadow: inset 3px 0 0 var(--mx-accent); background: var(--mx-subtle); }
.tag.review { background: var(--mx-accent); border-color: var(--mx-accent); color: var(--mx-accent-fg); font-weight: 600; }
.idea-row {
  display: grid; grid-template-columns: 16px minmax(0, 1fr) auto auto; align-items: center; gap: 12px;
  width: 100%; text-align: left; background: transparent; color: var(--mx-fg);
  border: 0; border-radius: 0; padding: 8px 12px; font-weight: 400;
}
.idea-row:hover { background: var(--mx-subtle); }
.idea-row .chev { color: var(--mx-muted); font-size: .75rem; transition: transform .1s; }
.idea-row[aria-expanded='true'] .chev { transform: rotate(90deg); }
.idea-main { min-width: 0; }
.idea-title { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.idea-sub { color: var(--mx-muted); font-size: .8125rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tag { font-size: .75rem; border: 1px solid var(--mx-border); border-radius: 4px; padding: 1px 6px; white-space: nowrap; color: var(--mx-muted); }
.tag.live { color: var(--mx-fg); border-color: var(--mx-accent); }
.tag.warn { color: #b45309; border-color: #b45309; }
.idea-when { font-size: .8125rem; color: var(--mx-muted); white-space: nowrap; min-width: 84px; text-align: right; }
.idea-detail { padding: 4px 12px 16px 40px; background: var(--mx-subtle); }
.idea-detail dl { display: grid; grid-template-columns: 120px minmax(0, 1fr); gap: 6px 12px; margin: 12px 0 0; }
.idea-detail dt { color: var(--mx-muted); font-size: .8125rem; }
.idea-detail dd { margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
.more { display: flex; align-items: center; gap: 12px; }
.idea-detail h3 { font-size: .8125rem; text-transform: uppercase; letter-spacing: .04em; color: var(--mx-muted); margin: 16px 0 6px; }
.doc-box { max-height: 240px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; background: var(--mx-bg); border: 1px solid var(--mx-border); border-radius: var(--mx-radius); padding: 8px 12px; }
.fb { border-left: 2px solid var(--mx-border); padding: 2px 0 2px 10px; margin-bottom: 8px; }
.fb .meta { font-size: .75rem; color: var(--mx-muted); }
.fb .body { white-space: pre-wrap; overflow-wrap: anywhere; }
.review-panel { margin-top: 16px; padding-top: 4px; border-top: 1px solid var(--mx-border); display: flex; flex-direction: column; gap: 12px; max-width: 560px; }
.review-panel .section { display: flex; flex-direction: column; gap: 8px; }
.review-panel .section + .section { padding-top: 12px; border-top: 1px dashed var(--mx-border); }
.review-panel h3 { margin: 12px 0 0; }
.opt { flex-direction: row; align-items: flex-start; gap: 8px; font-weight: 400; }
.opt input { margin-top: 3px; }
.hint { font-size: .8125rem; color: var(--mx-muted); }
.flash { font-size: .8125rem; margin: 12px 0 0; }
.flash.ok { color: #15803d; }
@media (max-width: 640px) {
  .idea-row { grid-template-columns: 16px minmax(0, 1fr) auto; }
  .idea-row .idea-when { display: none; }
  .idea-detail { padding-left: 16px; }
  .idea-detail dl { grid-template-columns: 1fr; gap: 0; }
  .idea-detail dd { margin-bottom: 8px; }
}
`

// ---------------------------------------------------------------------------
// Page

type Idea = {
  id: number
  title: string
  direction: string
  status: string
  angle: string | null
  proposed_angles: string | null
  slug: string | null
  pr_url: string | null
  revision: number
  claimed_by: string | null
  started_at: string | null
  lease_expires_at: string | null
  created_by: string
  created_at: string
  updated_at: string
  is_active: number
  is_expired: number
}

function ReviewPanel({ idea, onChanged }: { idea: Idea; onChanged: (msg: string) => void }) {
  const angles = parseAngles(idea.proposed_angles)
  const initialPick = idea.angle && angles.includes(idea.angle) ? String(angles.indexOf(idea.angle)) : idea.angle ? 'other' : ''
  const [pick, setPick] = useState(initialPick)
  const [custom, setCustom] = useState(initialPick === 'other' ? idea.angle ?? '' : '')
  const [slug, setSlug] = useState(idea.slug ?? '')
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const research = idea.status === 'research_review'
  const angle = pick === 'other' ? custom.trim() : pick !== '' ? angles[Number(pick)] ?? '' : ''
  const slugOk = SLUG_RE.test(slug) && slug.length <= 100
  const commentOk = comment.trim().length > 0

  async function act(fn: () => Promise<void>, done: string) {
    setBusy(true)
    setErr(null)
    try {
      await fn()
      setBusy(false)
      onChanged(done)
    } catch (e: any) {
      setErr(e?.message ?? String(e))
      setBusy(false)
      onChanged('')
    }
  }

  return (
    <div className='review-panel'>
      {research ? (
        <div className='section'>
          <h3>Approve the research</h3>
          <fieldset style={{ border: 0, padding: 0, margin: 0 }} disabled={busy}>
            <legend style={{ fontWeight: 500, marginBottom: 6 }}>Angle for the article</legend>
            <div className='stack' style={{ gap: 6 }}>
              {angles.map((a, i) => (
                <label key={i} className='opt'>
                  <input type='radio' name={`angle-${idea.id}`} checked={pick === String(i)} onChange={() => setPick(String(i))} />
                  <span>{a}</span>
                </label>
              ))}
              <label className='opt'>
                <input type='radio' name={`angle-${idea.id}`} checked={pick === 'other'} onChange={() => setPick('other')} />
                <span>Write my own</span>
              </label>
              {pick === 'other' ? (
                <input
                  type='text'
                  aria-label='Your own angle'
                  value={custom}
                  onChange={e => setCustom((e.target as HTMLInputElement).value)}
                  placeholder='Describe the angle'
                />
              ) : null}
            </div>
          </fieldset>
          <label>
            Slug
            <input
              type='text'
              value={slug}
              disabled={busy}
              onChange={e => setSlug((e.target as HTMLInputElement).value.trim())}
              aria-invalid={slug !== '' && !slugOk}
              spellCheck={false}
              style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
            />
            <span className={slug !== '' && !slugOk ? 'hint mx-error' : 'hint'}>
              Lowercase words joined by hyphens, e.g. cut-ci-build-times. It must be unique.
            </span>
          </label>
          <div className='row'>
            <button
              type='button'
              disabled={busy || !angle || !slugOk}
              onClick={() => act(() => approveResearch(idea.id, angle, slug), 'Research approved. It is now waiting to be written.')}
            >
              {busy ? 'Saving…' : 'Approve research'}
            </button>
          </div>
        </div>
      ) : (
        <div className='section'>
          <h3>Approve the PR</h3>
          <div className='row'>
            <button
              type='button'
              disabled={busy}
              onClick={() => {
                if (!confirm(`Approve the PR for “${idea.title}” and mark the idea as done?`)) return
                act(() => approvePr(idea.id), 'PR approved. The idea is done.')
              }}
            >
              {busy ? 'Saving…' : 'Approve PR'}
            </button>
          </div>
        </div>
      )}

      <div className='section'>
        <h3>{research ? 'Or send it back to research' : 'Or request changes'}</h3>
        <label>
          {research ? 'Feedback for the researcher' : 'Feedback for the writer'}
          <textarea
            value={comment}
            disabled={busy}
            onChange={e => setComment((e.target as HTMLTextAreaElement).value)}
            placeholder={research ? 'What should the research cover or fix?' : 'What should change in the PR?'}
          />
        </label>
        <div className='row'>
          <button
            type='button'
            className='secondary'
            disabled={busy || !commentOk}
            onClick={() =>
              act(
                () => (research ? sendBackResearch(idea.id, comment.trim()) : requestPrChanges(idea.id, comment.trim())),
                research ? 'Sent back to research with your feedback.' : 'Sent back to the writer with your feedback.',
              )
            }
          >
            {busy ? 'Saving…' : research ? 'Send back with feedback' : 'Request changes'}
          </button>
        </div>
      </div>

      {err ? <p className='mx-error' role='alert'>{err}</p> : null}
    </div>
  )
}

function Detail({
  idea,
  flash,
  onChanged,
}: {
  idea: Idea
  flash: string | null
  onChanged: (msg: string) => void
}) {
  const fb = useQuery(DB, FEEDBACK_SQL, [idea.id])
  const docs = useQuery(DB, DOCS_SQL, [idea.id])
  const feedback: any[] = fb.rows ?? []
  const documents: any[] = docs.rows ?? []
  const summary = documents.find(d => d.kind === 'summary')
  const others = documents.filter(d => d.kind !== 'summary')

  const items: [string, string | null][] = [
    ['Direction', idea.direction],
    ['Angle', idea.angle],
    ['Proposed angles', parseAngles(idea.proposed_angles).map(a => `• ${a}`).join('\n') || null],
    ['Slug', idea.slug],
    ['Pull request', idea.pr_url],
    ['Revision', String(idea.revision ?? 0)],
    ['Claimed by', idea.claimed_by],
    ['Claim started', idea.claimed_by ? fmt(idea.started_at) : null],
    ['Lease expires', idea.claimed_by ? fmt(idea.lease_expires_at) : null],
    ['Created', `${fmt(idea.created_at)} by ${idea.created_by}`],
    ['Updated', fmt(idea.updated_at)],
  ]

  const changed = (msg: string) => {
    fb.refetch()
    docs.refetch()
    onChanged(msg)
  }

  return (
    <div className='idea-detail'>
      {flash ? <p className='flash ok' role='status'>{flash}</p> : null}

      <dl>
        {items
          .filter(([, v]) => v != null && v !== '')
          .map(([k, v]) => (
            <Fragment key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </Fragment>
          ))}
      </dl>

      {summary?.content ? (
        <>
          <h3>Research summary</h3>
          <div className='doc-box'>{summary.content}</div>
        </>
      ) : null}

      {others.length > 0 ? (
        <>
          <h3>Documents</h3>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {others.map(d => (
              <li key={d.id}>
                {d.title} <span className='muted'>· {d.kind}{d.url ? ` · ${d.url}` : ''}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {feedback.length > 0 ? (
        <>
          <h3>Feedback</h3>
          {feedback.map(f => (
            <div key={f.id} className='fb'>
              <div className='meta'>
                {f.stage === 'pr' ? 'PR' : 'Research'} · {f.author} · {fmt(f.created_at)} ·{' '}
                {f.resolved_at ? `resolved ${fmt(f.resolved_at)}` : 'open'}
              </div>
              <div className='body'>{f.body}</div>
              {f.reply ? <div className='meta'>Reply: {f.reply}</div> : null}
            </div>
          ))}
        </>
      ) : null}

      {REVIEW_STATUSES.includes(idea.status) ? <ReviewPanel idea={idea} onChanged={changed} /> : null}
    </div>
  )
}

export default function Page() {
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [open, setOpen] = useState<number | null>(null)
  const [flash, setFlash] = useState<{ id: number; text: string } | null>(null)
  const [checkedAt, setCheckedAt] = useState<Date | null>(null)

  const stats = useQuery(DB, STATS_SQL, NO_PARAMS)
  const list = useQuery(DB, LIST_SQL, [limit])

  // Keep the last results visible while refetching.
  const lastStats = useRef<any>(null)
  const lastList = useRef<any>(null)
  if (stats.data) lastStats.current = stats.data
  if (list.data) lastList.current = list.data
  const statsData = stats.data ?? lastStats.current
  const listData = list.data ?? lastList.current

  useEffect(() => {
    if (stats.data && list.data) setCheckedAt(new Date())
  }, [stats.data, list.data])

  // Refresh every minute so the page can stay open.
  useEffect(() => {
    const t = setInterval(() => {
      stats.refetch()
      list.refetch()
    }, REFRESH_MS)
    return () => clearInterval(t)
  }, [stats.refetch, list.refetch])

  const s = statsData?.rows?.[0]
  const total = Number(s?.ideas) || 0
  const review = Number(s?.review) || 0
  const claimed = Number(s?.claimed) || 0
  const expired = Number(s?.expired) || 0
  const lastUpdated = parseDate(s?.last_updated)

  const ideas: Idea[] = listData?.rows ?? []
  const loading = stats.loading || list.loading
  const error = stats.error || list.error
  const refetchAll = () => {
    stats.refetch()
    list.refetch()
  }

  return (
    <div className='ideas stack'>
      <style>{CSS}</style>

      <header className='ideas-head'>
        <h1>Ideas</h1>
        <span className='muted'>
          {checkedAt ? `Checked at ${tf.format(checkedAt)} · refreshes every minute` : 'Loading…'}
        </span>
        <span className='spacer' />
        <button type='button' className='secondary' disabled={loading} onClick={refetchAll}>
          {loading && statsData ? 'Refreshing…' : 'Refresh'}
        </button>
      </header>

      {error ? (
        <div className='mx-error row'>
          <span>Couldn’t load ideas: {error.message}</span>
          <button type='button' className='secondary' onClick={refetchAll}>
            Retry
          </button>
        </div>
      ) : null}

      {statsData ? (
        <div className='stats'>
          <div>
            <div className='label'>Open ideas (not done)</div>
            <div className='stat'>{nf.format(total)}</div>
          </div>
          <div>
            <div className='label'>Waiting for your review</div>
            <div className='stat'>{nf.format(review)}</div>
          </div>
          <div>
            <div className='label'>Claimed now</div>
            <div className='stat'>{nf.format(claimed)}</div>
          </div>
          <div>
            <div className='label'>Expired claims</div>
            <div className={expired > 0 ? 'stat warn' : 'stat'}>{nf.format(expired)}</div>
          </div>
          <div>
            <div className='label'>Last change</div>
            <div className='stat' style={{ fontSize: '1.125rem', paddingTop: 6 }} title={lastUpdated ? dtf.format(lastUpdated) : ''}>
              {lastUpdated ? relative(lastUpdated) : '—'}
            </div>
          </div>
        </div>
      ) : null}

      {listData ? (
        ideas.length === 0 ? (
          <p className='muted'>No open ideas.</p>
        ) : (
          <>
            <ul className={list.loading ? 'idea-list is-refreshing' : 'idea-list'} aria-label='Ideas'>
              {ideas.map(idea => {
                const isOpen = open === idea.id
                const updated = parseDate(idea.updated_at)
                const active = !!idea.is_active
                const expiredClaim = !!idea.is_expired
                const needsReview = REVIEW_STATUSES.includes(idea.status)
                return (
                  <li key={idea.id} className={needsReview ? 'review' : undefined}>
                    <button
                      type='button'
                      className='idea-row'
                      aria-expanded={isOpen}
                      aria-controls={`idea-${idea.id}`}
                      onClick={() => setOpen(isOpen ? null : idea.id)}
                    >
                      <span className='chev' aria-hidden='true'>▶</span>
                      <span className='idea-main'>
                        <div className='idea-title' title={idea.title}>{idea.title}</div>
                        <div className='idea-sub' title={idea.direction}>{idea.direction}</div>
                      </span>
                      <span className='row' style={{ gap: 6, flexWrap: 'nowrap' }}>
                        {needsReview ? <span className='tag review'>Needs review · {REVIEW_LABEL[idea.status]}</span> : null}
                        {active ? <span className='tag live'>In progress · {idea.claimed_by}</span> : null}
                        {expiredClaim ? <span className='tag warn'>Lease expired · {idea.claimed_by}</span> : null}
                        {idea.status === 'writing_todo' && idea.pr_url ? <span className='tag'>Rework</span> : null}
                        {idea.pr_url ? <span className='tag'>PR</span> : null}
                        <span className='tag'>{humanize(idea.status)}</span>
                      </span>
                      <span className='idea-when' title={updated ? dtf.format(updated) : ''}>
                        {updated ? relative(updated) : '—'}
                      </span>
                    </button>
                    {isOpen ? (
                      <div id={`idea-${idea.id}`}>
                        <Detail
                          idea={idea}
                          flash={flash && flash.id === idea.id ? flash.text : null}
                          onChanged={msg => {
                            setFlash(msg ? { id: idea.id, text: msg } : null)
                            refetchAll()
                          }}
                        />
                      </div>
                    ) : null}
                  </li>
                )
              })}
            </ul>

            <div className='more muted'>
              <span>
                Showing {nf.format(ideas.length)} of {nf.format(total)}
              </span>
              {ideas.length < total ? (
                <button type='button' className='secondary' disabled={list.loading} onClick={() => setLimit(limit + PAGE_SIZE)}>
                  {list.loading ? 'Loading…' : 'Show more'}
                </button>
              ) : null}
            </div>
          </>
        )
      ) : loading ? (
        <p className='muted'>Loading ideas…</p>
      ) : null}
    </div>
  )
}
