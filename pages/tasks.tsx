import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@mcpexpress/page'

// The connector this page queries, by its name on the Connectors page.
const DB = 'content_tasks_db_local'
const REFRESH_MS = 60_000
const NO_PARAMS: unknown[] = []

// Optional: list your statuses here in pipeline order to pin the order exactly.
// Statuses not listed are placed by a guess from their names (research → draft → review → PR → published).
const STATUS_ORDER: string[] = []

// ---------------------------------------------------------------------------
// SQL

// lease_expires_at may be ISO text, 'YYYY-MM-DD HH:MM:SS' or Unix seconds.
const LEASE_JD = `
  case when typeof(lease_expires_at) in ('integer', 'real')
       then julianday(lease_expires_at, 'unixepoch')
       else julianday(lease_expires_at) end`

const BY_STATUS_SQL = `
  select status,
         count(*) as ideas,
         coalesce(sum(claimed_by is not null
                      and (lease_expires_at is null or ${LEASE_JD} >= julianday('now'))), 0) as claimed,
         coalesce(sum(claimed_by is not null
                      and lease_expires_at is not null
                      and ${LEASE_JD} < julianday('now')), 0) as expired,
         max(updated_at) as last_updated
    from idea
   group by status`

// ---------------------------------------------------------------------------
// Status order

const PHASE: Record<string, number> = {
  todo: 0, queued: 0, pending: 0, waiting: 0, open: 0,
  doing: 1, in: 1, progress: 1, active: 1, wip: 1, running: 1,
  done: 2, complete: 2, completed: 2, finished: 2,
}

// Pipeline stages, earliest first. A status lands in the first stage one of its words matches.
const STAGES: string[][] = [
  ['idea', 'new', 'backlog', 'proposed', 'inbox'],
  ['research'],
  ['angle', 'pitch'],
  ['outline', 'plan', 'brief'],
  ['draft', 'writ'],
  ['review', 'feedback'],
  ['revis', 'edit', 'rework', 'changes'],
  ['approv', 'ready', 'accepted'],
  ['pr', 'pull', 'merge'],
  ['publish', 'merged', 'live', 'shipped', 'released', 'done', 'complete', 'completed'],
  ['reject', 'archiv', 'cancel', 'drop', 'abandon', 'discard', 'blocked'],
]
const UNKNOWN_STAGE = STAGES.length - 1.5 // after "published", before "rejected"

function statusRank(status: string): [number, number, number, string] {
  const pinned = STATUS_ORDER.indexOf(status)
  if (pinned >= 0) return [0, pinned, 0, status]
  const tokens = status.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  const core = tokens.filter(t => !(t in PHASE))
  const words = core.length ? core : tokens
  let stage = UNKNOWN_STAGE
  for (let i = 0; i < STAGES.length && stage === UNKNOWN_STAGE; i++) {
    if (words.some(t => STAGES[i].some(k => t === k || (k.length >= 4 && t.startsWith(k))))) stage = i
  }
  const phases = tokens.filter(t => t in PHASE).map(t => PHASE[t])
  const phase = phases.length ? Math.max(...phases) : 1
  return [1, stage, phase, status]
}

function compareStatus(a: string, b: string) {
  const ra = statusRank(a)
  const rb = statusRank(b)
  for (let i = 0; i < 3; i++) {
    if (ra[i] !== rb[i]) return (ra[i] as number) - (rb[i] as number)
  }
  return ra[3].localeCompare(rb[3])
}

// ---------------------------------------------------------------------------
// Helpers

const nf = new Intl.NumberFormat()
const pf = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 0 })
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
.status-table { table-layout: fixed; }
.status-table th.n, .status-table td.n { text-align: right; font-variant-numeric: tabular-nums; }
.status-table th.c-status { width: 34%; }
.status-table th.c-ideas { width: 72px; }
.status-table th.c-claimed { width: 84px; }
.status-table th.c-expired { width: 84px; }
.status-table th.c-updated { width: 130px; }
.status-table td.c-status { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.status-table code { font-size: .75rem; color: var(--mx-muted); }
.bar { display: flex; align-items: center; gap: 8px; }
.bar .track { flex: 1; height: 8px; background: var(--mx-subtle); border-radius: 2px; overflow: hidden; }
.bar .fill { height: 100%; background: var(--mx-accent); }
.bar .pct { width: 40px; text-align: right; font-size: .75rem; color: var(--mx-muted); font-variant-numeric: tabular-nums; }
.status-table td.warn { color: #b45309; font-weight: 600; }
.status-table tfoot td { font-weight: 600; border-bottom: 0; }
.is-refreshing tbody { opacity: .6; }
@media (max-width: 640px) {
  .status-table .c-updated, .status-table .c-share { display: none; }
  .status-table th.c-status { width: auto; }
}
`

// ---------------------------------------------------------------------------
// Page

type StatusRow = {
  status: string
  ideas: number
  claimed: number
  expired: number
  last_updated: string | null
}

export default function Page() {
  const byStatus = useQuery(DB, BY_STATUS_SQL, NO_PARAMS)
  const [checkedAt, setCheckedAt] = useState<Date | null>(null)

  // Keep the last result visible while refreshing.
  const last = useRef<any>(null)
  if (byStatus.data) last.current = byStatus.data
  const data = byStatus.data ?? last.current

  useEffect(() => {
    if (byStatus.data) setCheckedAt(new Date())
  }, [byStatus.data])

  // Refresh every minute so the page can stay open.
  useEffect(() => {
    const t = setInterval(() => byStatus.refetch(), REFRESH_MS)
    return () => clearInterval(t)
  }, [byStatus.refetch])

  const rows: StatusRow[] = (data?.rows ?? [])
    .map((r: any) => ({
      status: String(r.status ?? ''),
      ideas: Number(r.ideas) || 0,
      claimed: Number(r.claimed) || 0,
      expired: Number(r.expired) || 0,
      last_updated: r.last_updated ?? null,
    }))
    .sort((a: StatusRow, b: StatusRow) => compareStatus(a.status, b.status))

  const total = rows.reduce((s, r) => s + r.ideas, 0)
  const claimed = rows.reduce((s, r) => s + r.claimed, 0)
  const expired = rows.reduce((s, r) => s + r.expired, 0)
  const lastUpdated = rows
    .map(r => parseDate(r.last_updated))
    .filter((d): d is Date => d != null)
    .sort((a, b) => b.getTime() - a.getTime())[0]

  const refreshing = byStatus.loading && rows.length > 0

  return (
    <div className='ideas stack'>
      <style>{CSS}</style>

      <header className='ideas-head'>
        <h1>Ideas</h1>
        <span className='muted'>
          {checkedAt ? `Checked at ${tf.format(checkedAt)} · refreshes every minute` : 'Loading…'}
        </span>
        <span className='spacer' />
        <button type='button' className='secondary' disabled={byStatus.loading} onClick={() => byStatus.refetch()}>
          {byStatus.loading && data ? 'Refreshing…' : 'Refresh'}
        </button>
      </header>

      {byStatus.error ? (
        <div className='mx-error row'>
          <span>Couldn’t load ideas: {byStatus.error.message}</span>
          <button type='button' className='secondary' onClick={() => byStatus.refetch()}>
            Retry
          </button>
        </div>
      ) : null}

      {data ? (
        <>
          <div className='stats'>
            <div>
              <div className='label'>Ideas</div>
              <div className='stat'>{nf.format(total)}</div>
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

          <h2>By status</h2>
          {rows.length === 0 ? (
            <p className='muted'>No ideas yet.</p>
          ) : (
            <table className={refreshing ? 'status-table is-refreshing' : 'status-table'}>
              <thead>
                <tr>
                  <th scope='col' className='c-status'>Status</th>
                  <th scope='col' className='c-ideas n'>Ideas</th>
                  <th scope='col' className='c-share'>Share</th>
                  <th scope='col' className='c-claimed n'>Claimed</th>
                  <th scope='col' className='c-expired n'>Expired</th>
                  <th scope='col' className='c-updated'>Last change</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(r => {
                  const share = total ? r.ideas / total : 0
                  const updated = parseDate(r.last_updated)
                  return (
                    <tr key={r.status}>
                      <td className='c-status' title={r.status}>
                        {humanize(r.status)} <code>{r.status}</code>
                      </td>
                      <td className='c-ideas n'>{nf.format(r.ideas)}</td>
                      <td className='c-share'>
                        <div className='bar' aria-hidden='true'>
                          <div className='track'>
                            <div className='fill' style={{ width: `${Math.max(share * 100, r.ideas ? 1 : 0)}%` }} />
                          </div>
                          <span className='pct'>{pf.format(share)}</span>
                        </div>
                      </td>
                      <td className='c-claimed n'>{r.claimed ? nf.format(r.claimed) : '—'}</td>
                      <td
                        className={r.expired > 0 ? 'c-expired n warn' : 'c-expired n'}
                        title={r.expired > 0 ? `${r.expired} claim(s) past their lease` : ''}
                      >
                        {r.expired ? nf.format(r.expired) : '—'}
                      </td>
                      <td className='c-updated' title={updated ? dtf.format(updated) : String(r.last_updated ?? '')}>
                        {updated ? relative(updated) : '—'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td className='c-status'>Total</td>
                  <td className='c-ideas n'>{nf.format(total)}</td>
                  <td className='c-share' />
                  <td className='c-claimed n'>{nf.format(claimed)}</td>
                  <td className='c-expired n'>{nf.format(expired)}</td>
                  <td className='c-updated' />
                </tr>
              </tfoot>
            </table>
          )}
        </>
      ) : byStatus.loading ? (
        <p className='muted'>Loading ideas…</p>
      ) : null}
    </div>
  )
}
