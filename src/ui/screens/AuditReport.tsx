import { useEffect, useState } from 'react'
import { useApp } from '../../store/app'
import { useNav } from '../../store/nav'
import { formatDate, formatDateTime } from '../../engine/dates'
import { canonicalize } from '../../audit/canonical'
import type { ChainCheck } from '../../audit/chain'
import { TIER_LABEL } from '../../engine/scoring'
import { BUDGET_LABEL, CRITERIA_ORDER, UNIT_LABEL } from '../criteria'
import { OVERRIDE_REASONS } from './Decide'
import {
  consentAtDecision,
  consentSummary,
  currentConsent,
  decisionRecords,
  deciderOf,
  linkedStoryOf,
  statusLine,
  storyOf,
  termsRows,
} from '../../audit/records'
import { AccessAnswers } from '../accessView'
import { ConsentText } from '../consent'
import { gbp, IS_DEMO_BUILD } from '../bits'
import { Icon } from '../icons'
import { journeyView, subsidyOfSearch } from '../../audit/provenance'
import { exportFileName } from '../../audit/exports'
import { deadlinesNow } from '../../audit/notices'
import { dataLabel, DECISION_SUPPORT, signInLabel } from '../../audit/labels'
import { IS_HOSTED } from '../../build'
import { ExportStatus, useExporter } from '../exports'
import { JourneyTag, placeSourceText, SubsidyChip } from '../provenance'

export function AuditReport({ seq }: { seq: number }) {
  const { data, verify, now } = useApp()
  const { go } = useNav()
  const [check, setCheck] = useState<ChainCheck | null>(null)
  const ex = useExporter()
  useEffect(() => {
    verify().then(setCheck)
  }, [verify, data.chain])
  const r = decisionRecords(data.chain).find(x => x.seq === seq)
  if (!r) return <p>Decision record #{seq} not found.</p>
  const { search: s, decision: d, ruleset: rs, properties } = r.snapshot
  const clocks = deadlinesNow(data.chain, r, now)
  const by = deciderOf(r.snapshot)
  const consent = currentConsent(data.chain, r)
  const story = storyOf(data.chain, r)
  const linked = linkedStoryOf(data.chain, r)
  const linkedSeqs = [...new Set(linked.map(e => e.decisionSeq))]
  const terms = termsRows(r, data.chain)
  const eligible = s.candidates.filter(c => c.eligible).sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0))
  const rejected = s.candidates.filter(c => !c.eligible)
  const chosen = s.candidates.find(c => c.propertyId === d.chosenPropertyId)
  const prop = properties.find(p => p.id === d.chosenPropertyId)
  const rec = s.candidates.find(c => c.propertyId === s.recommendedId)
  const person = (id: string) => s.household.members.find(m => m.id === id)?.label ?? id
  const intact = check ? check.ok || (check.brokenAt !== undefined && check.brokenAt > r.seq) : null
  const journeys = journeyView(s)
  const subsidy = subsidyOfSearch(s, rs)
  const can = ex.allowed.ok && !ex.busy
  const pdf = () =>
    ex.pdf(
      r!.seq,
      async () => {
        const { renderAuditPdf } = await import('../../pdf/AuditPdf')
        return renderAuditPdf(r!, data.chain, new Date().toISOString(), IS_HOSTED ? 'hosted' : 'demo')
      },
      exportFileName('audit_pdf', r!, new Date().toISOString()),
    )

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button className="flex items-center gap-1.5 text-sm font-medium text-muted hover:text-ink" onClick={() => go({ view: 'decision', seq })}>
          <Icon name="arrow-left" size={15} />
          Back to the decision
        </button>
        <div className="flex flex-wrap items-center gap-2" id="exports">
          {!IS_DEMO_BUILD && (
            <>
              <button id="export-pdf" className="btn btn-primary" onClick={pdf} disabled={!can} aria-describedby="pdf-note">
                <Icon name="download" size={15} />
                {ex.busy === 'audit_pdf' ? 'Preparing PDF…' : 'Download PDF'}
              </button>
              <button id="export-json-download" className="btn" onClick={() => ex.run('decision_json', 'download', seq)} disabled={!can}>
                Download record (JSON)
              </button>
              <button id="export-note-download" className="btn" onClick={() => ex.run('case_note', 'download', seq)} disabled={!can}>
                Download case note
              </button>
            </>
          )}
          <button id="export-note-copy" className="btn" onClick={() => ex.run('case_note', 'clipboard', seq)} disabled={!can}>
            <Icon name="copy" size={15} />
            Copy case note
          </button>
          <button id="export-json-copy" className="btn" onClick={() => ex.run('decision_json', 'clipboard', seq)} disabled={!can}>
            Copy record (JSON)
          </button>
        </div>
        {!IS_DEMO_BUILD && (
          <p id="pdf-note" className="w-full text-xs text-muted">
            The PDF is a copy for printing and filing. It is not tagged for screen readers: this page shows the same sealed record and is the accessible
            version.
          </p>
        )}
      </div>
      <div className="grid gap-2">
        <ExportStatus ex={ex} id="export-status" />
        <p className="text-xs text-muted">Every export is recorded with who made it, when, and a fingerprint of exactly what was exported.</p>
      </div>

      <article className="doc panel mx-auto w-full max-w-[880px] p-5 sm:p-8">
        <header className="grid gap-3 border-b-2 border-ink pb-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="eyebrow">{rs.councilName} · Housing Needs</div>
              <h1 className="display text-2xl">Placement decision record</h1>
            </div>
            <div className="text-right text-sm">
              <div className="num font-bold">Record #{r.seq}</div>
              <div>Case {s.household.caseRef}</div>
              <div className="num text-muted">Sealed {formatDateTime(r.snapshot.frozenAt)}</div>
            </div>
          </div>
          <div className={`rounded-md px-3 py-2 text-sm ${intact === null ? 'bg-sunken' : intact ? 'bg-good-soft text-good' : 'bg-bad-soft text-bad'}`}>
            {intact === null
              ? 'Checking the seal…'
              : intact
                ? `Seal intact: this record matches its hash and links to the records before it (${check!.checked} checked).`
                : `Seal broken: ${check!.reason}. This record cannot be relied on.`}
          </div>
          <p className="text-sm text-muted">{[dataLabel(r), DECISION_SUPPORT].filter(Boolean).join(' ')}</p>
        </header>

        <h2>1. Decision</h2>
        <table className="table mt-2">
          <tbody>
            <tr>
              <td className="w-48 text-muted">Outcome</td>
              <td>
                {d.outcome === 'accepted'
                  ? 'Recommendation accepted'
                  : d.outcome === 'override'
                    ? 'Officer chose another option'
                    : 'No suitable option available'}
              </td>
            </tr>
            <tr>
              <td className="text-muted">Placement</td>
              <td>{chosen && prop ? `${chosen.label}, ${prop.address}` : '—'}</td>
            </tr>
            <tr>
              <td className="text-muted">Starts</td>
              <td className="num">{chosen ? formatDate(d.startDate) : '—'}</td>
            </tr>
            <tr>
              <td className="text-muted">Decided by</td>
              <td>
                {by.name}, {by.roleLabel}, {formatDateTime(d.decidedAt)}
                <div className="text-xs text-muted">
                  {by.signedIn ? signInLabel(IS_HOSTED ? 'hosted' : 'demo') : 'Name typed on the form under the earlier version, before sign-in.'}
                </div>
              </td>
            </tr>
            {s.searchedBy && (
              <tr>
                <td className="text-muted">Search run by</td>
                <td>
                  {s.searchedBy.name}, {formatDateTime(s.createdAt)}
                </td>
              </tr>
            )}
            {consentAtDecision(r.snapshot).kind !== 'not_applicable' && (
              <tr>
                <td className="text-muted">Consent to notify school, GP and health visitor</td>
                <td>
                  <ConsentText view={consent.now} />
                  {consent.updates.length > 0 && (
                    <div className="mt-1 text-xs text-muted">
                      Changed after the decision in record{consent.updates.length === 1 ? '' : 's'} {consent.updates.map(u => `#${u.seq}`).join(', ')}. At the
                      decision: {consentSummary(consentAtDecision(r.snapshot))}.
                    </div>
                  )}
                </td>
              </tr>
            )}
            {d.outcome === 'override' && (
              <tr>
                <td className="text-muted">Recommended instead</td>
                <td>{rec?.label}</td>
              </tr>
            )}
            {d.overrideReason && (
              <tr>
                <td className="text-muted">Reason</td>
                <td>{OVERRIDE_REASONS.find(([k]) => k === d.overrideReason)?.[1]}</td>
              </tr>
            )}
            {d.reasonText && (
              <tr>
                <td className="text-muted">{d.outcome === 'no_suitable' ? 'Search steps' : 'Officer’s words'}</td>
                <td>“{d.reasonText}”</td>
              </tr>
            )}
            {terms.map(([k, v]) => (
              <tr key={k}>
                <td className="text-muted">{k}</td>
                <td>{v}</td>
              </tr>
            ))}
            <tr>
              <td className="text-muted">Review before deciding</td>
              <td>
                Opened all options {formatDateTime(d.reviewed.resultsOpenedAt)}; details opened:{' '}
                {d.reviewed.propertiesOpened.length
                  ? d.reviewed.propertiesOpened.map(id => s.candidates.find(c => c.propertyId === id)?.label ?? id).join(', ')
                  : 'none'}
                ; comparison {d.reviewed.comparisonOpened ? 'opened' : 'not opened'}; officer confirmed reviewing {eligible.length} eligible and{' '}
                {rejected.length} ruled-out options: {d.reviewed.confirmedFullListReviewed ? 'yes' : 'no'}.
              </td>
            </tr>
          </tbody>
        </table>

        <h2>2. Household needs</h2>
        <p className="mt-2 text-sm">
          Needed from {formatDate(s.household.needFrom)} for about {s.household.expectedNights} nights. Last settled area: {s.household.homeAreaLabel}. Bedroom
          need: {s.bedroomNeed}.{' '}
          {s.household.petsMustBeAccommodated
            ? s.household.accessAssessments
              ? 'A pet must be accommodated. '
              : 'A pet or assistance dog must be accommodated. '
            : ''}
          Priority flags: {s.household.flags.length ? s.household.flags.join(', ').replaceAll('_', ' ') : 'none'}. Safeguarding exclusion zones:{' '}
          {s.household.safeguardingZones.length} (details restricted). Affordable charges: {gbp(s.household.maxHouseholdContributionWeekly)}/week.
        </p>
        <div className="scroll-x">
          <table className="table mt-2">
            <thead>
              <tr>
                <th>Person</th>
                <th>Age</th>
                <th>Places that matter</th>
              </tr>
            </thead>
            <tbody>
              {s.household.members.map(m => (
                <tr key={m.id}>
                  <td>
                    {m.label}
                    <div className="text-xs text-muted">
                      {[m.pregnant && 'pregnant', m.examYear && 'exam year', m.send && 'SEND', m.employed && 'in work', m.wheelchairUser && 'wheelchair user']
                        .filter(Boolean)
                        .join(', ')}
                    </div>
                  </td>
                  <td className="num">{m.age}</td>
                  <td>
                    {s.household.destinations
                      .filter(x => x.personId === m.id)
                      .map(x => `${x.name} (arrive ${x.arriveBy}, ${x.daysPerWeek} days/week; ${placeSourceText(x).toLowerCase()})`)
                      .join('; ') || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {s.household.notes && <p className="mt-2 text-sm">Notes: {s.household.notes}</p>}
        {s.household.importedFrom && (
          <p className="mt-2 text-sm" id="imported-from">
            Details imported from {s.household.importedFrom.system ?? 'a case system file'} ({s.household.importedFrom.format}) by{' '}
            {s.household.importedFrom.importedBy.name}, {formatDateTime(s.household.importedFrom.importedAt)}, then reviewed on the form before the search.
          </p>
        )}
        <h3>Access needs</h3>
        <div className="mt-1">
          <AccessAnswers household={s.household} />
        </div>
        {s.validation && s.validation.length > 0 && (
          <>
            <h3>Warnings shown when the search ran</h3>
            <ul className="mt-1 list-disc pl-5 text-sm">
              {s.validation.map((w, i) => (
                <li key={i}>{w.message}</li>
              ))}
            </ul>
          </>
        )}

        <h2>3. Policy applied</h2>
        <p className="mt-2 text-sm">
          {rs.name}, version {rs.version}, effective {formatDate(rs.effectiveFrom)}. Signed off by {rs.signOff.by} ({rs.signOff.role}) on{' '}
          {formatDate(rs.signOff.at)}. {rs.signOff.equalityNote}
        </p>
        <p className="hash mt-1 break-all text-muted">Policy hash {rs.hash}</p>
        <div className="scroll-x">
          <table className="table mt-2">
            <thead>
              <tr>
                <th>Factor</th>
                <th>Legal basis</th>
                <th className="text-right">Base weight</th>
                <th className="text-right">For this household</th>
              </tr>
            </thead>
            <tbody>
              {CRITERIA_ORDER.map(k => {
                const base = rs.criteria.find(c => c.key === k.key)!
                return (
                  <tr key={k.key}>
                    <td>{base.label}</td>
                    <td className="text-sm text-muted">{base.legalFactor}</td>
                    <td className="num text-right">{base.weight}</td>
                    <td className="num text-right">{s.effectiveWeights[k.key] > 0 ? s.effectiveWeights[k.key].toFixed(1) : 'n/a'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        <h2>4. Recommendation</h2>
        <p className="mt-2 font-bold">{s.explanation.headline}</p>
        <ul className="mt-1 list-disc pl-5 text-sm">
          {[...s.explanation.reasons, ...s.explanation.cost, ...s.explanation.caveats].map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
        <p className="mt-1 text-sm text-muted">
          Sensitivity:{' '}
          {s.sensitivity.status === 'robust'
            ? 'the recommendation holds when any weight moves by 20%'
            : s.sensitivity.status === 'close_call'
              ? `close call (${s.sensitivity.flips.length} weight changes alter it)`
              : 'not applicable'}
          .{s.tieBreakApplied ? ' The cost tie-break was applied.' : ''}
        </p>

        <h2>5. Options considered ({eligible.length} eligible)</h2>
        <div className="scroll-x">
          <table className="table mt-2 min-w-[600px]">
            <thead>
              <tr>
                <th>Rank</th>
                <th>Property</th>
                <th>Location</th>
                <th className="text-right">Score</th>
                <th className="text-right">TA £/night</th>
                <th className="text-right">Public cost of stay</th>
              </tr>
            </thead>
            <tbody>
              {eligible.map(c => (
                <tr key={c.propertyId}>
                  <td className="num">{c.rank}</td>
                  <td>
                    {c.label}
                    {c.propertyId === s.recommendedId ? ' (recommended)' : ''}
                    {c.propertyId === d.chosenPropertyId ? ' (chosen)' : ''}
                    {c.lastResort ? ' (last resort)' : ''}
                  </td>
                  <td>
                    {c.district}, {TIER_LABEL[c.tier].toLowerCase()}
                  </td>
                  <td className="num text-right">{c.score.toFixed(1)}</td>
                  <td className="num text-right">{gbp(c.cost.taNetPerNight, 2)}</td>
                  <td className="num text-right">{gbp(c.cost.publicStay)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h2>6. Options ruled out ({rejected.length})</h2>
        <div className="scroll-x">
          <table className="table mt-2 min-w-[600px]">
            <tbody>
              {rejected.map(c => (
                <tr key={c.propertyId}>
                  <td className="w-56">
                    {c.label}
                    <div className="text-xs text-muted">{c.district}</div>
                  </td>
                  <td className="text-sm">{c.blocks.map(b => b.message).join('; ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {chosen && prop && (
          <>
            <h2>7. Evidence for the chosen property</h2>
            <p className="mt-2 text-sm">
              {UNIT_LABEL[prop.unitType]}, {prop.bedrooms} bedrooms, sleeps {prop.maxOccupants}. UPRN {prop.uprn}. Availability confirmed{' '}
              {formatDateTime(prop.availabilityConfirmedAt)} by {prop.availabilityConfirmedBy}.
            </p>
            <h3>Checks</h3>
            <ul className="mt-1 grid gap-0.5 text-sm">
              {chosen.checks.map((c, i) => (
                <li key={i}>
                  {c.severity === 'warn' ? '!' : c.passed ? '✓' : '✕'} {c.message} <span className="text-muted">({c.legalBasis})</span>
                </li>
              ))}
            </ul>
            <h3>Journeys</h3>
            <p className="mt-1 text-sm text-muted">{journeys.headline}</p>
            <ul className="mt-1 grid gap-0.5 text-sm">
              {chosen.journeys.map(j => (
                <li key={j.destinationId}>
                  {person(j.personId)} → {j.name}: {j.minutes === null ? 'no public transport route found' : `${j.minutes} min`}, {j.distanceKm} km{' '}
                  <JourneyTag j={j} s={s} />
                </li>
              ))}
            </ul>
            <h3 className="flex flex-wrap items-center gap-2">
              Cost <SubsidyChip sub={subsidy} />
            </h3>
            <ul className="mt-1 grid gap-0.5 text-sm">
              {chosen.cost.lines.map(l => (
                <li key={l.key}>
                  {l.label} ({BUDGET_LABEL[l.budgetHolder]}): {gbp(l.perUnit, 2)}/{l.unit} → {gbp(l.stayTotal)} over the stay.{' '}
                  <span className="text-muted">{l.basis}</span>
                </li>
              ))}
            </ul>
          </>
        )}

        {clocks.length > 0 && (
          <>
            <h2>8. Deadlines</h2>
            <ul className="mt-2 grid gap-0.5 text-sm">
              {clocks.map(c => (
                <li key={c.key}>
                  <b className="num">{formatDate(c.due)}</b>: {c.label}. <span className="text-muted">{c.basis}</span>
                  {c.noLongerApplies && <b> {c.noLongerApplies}</b>}
                </li>
              ))}
            </ul>
          </>
        )}

        <h2>9. What happened next</h2>
        <p className="mt-2 text-sm text-muted">
          The decision, then every later record about it, in the order they were sealed: approval, each step of the placement, consent changes and tasks
          completed with their evidence. Each is its own record in the chain; the decision record is never edited.
        </p>
        <ol className="mt-2 grid gap-2 text-sm" id="story">
          {story.map(e => (
            <li key={e.seq} className="grid grid-cols-[3rem_1fr] gap-2">
              <b className="num">#{e.seq}</b>
              <span>
                <span className="text-muted">
                  {formatDateTime(e.at)}, {e.who}
                </span>
                <span className="block">{e.text}</span>
                <span className="hash block break-all text-muted">{e.rowHash}</span>
              </span>
            </li>
          ))}
        </ol>
        {linked.length > 0 && (
          <>
            <h3 className="mt-4 font-semibold" id="linked-story-title">
              The whole case, across linked records
            </h3>
            <p className="mt-1 text-sm text-muted">
              This decision is linked to {linkedSeqs.length - 1 === 1 ? 'another' : `${linkedSeqs.length - 1} other`} decision
              {linkedSeqs.length - 1 === 1 ? '' : 's'} for case {s.household.caseRef} (a move, or a new search after an offer ended). Every record about each of
              them, in the order sealed:
            </p>
            <ol className="mt-2 grid gap-2 text-sm" id="linked-story">
              {linked.map(e => (
                <li key={e.seq} className="grid grid-cols-[3rem_1fr] gap-2">
                  <b className="num">#{e.seq}</b>
                  <span>
                    <span className="text-muted">
                      {formatDateTime(e.at)}, {e.who} · {e.propertyLabel} (decision #{e.decisionSeq}
                      {e.decisionSeq === r.seq ? ', this one' : ''})
                    </span>
                    <span className="block">{e.text}</span>
                  </span>
                </li>
              ))}
            </ol>
          </>
        )}
        <p className="mt-2 rounded-md bg-sunken px-3 py-2 text-sm">
          Where things stand when this page was opened ({formatDateTime(now)}): {statusLine(data.chain, r, now)}{' '}
          <span className="text-muted">Worked out from the records above; not part of any sealed record.</span>
        </p>

        <h2>10. Method, data and seal</h2>
        <ul className="mt-2 grid gap-1 text-sm">
          <li id="method-journeys">
            Journeys: {journeys.label}. {journeys.disclaimer} {journeys.assumptions}.
            {journeys.legacy && ' Recorded before searches said where each journey time came from.'}
          </li>
          <li>
            Data: {s.dataVersions.properties}; {s.dataVersions.reference}.
          </li>
          <li id="method-subsidy">
            Subsidy figures: {subsidy.label}. {subsidy.detail}
          </li>
          <li>
            Record {r.seq}: <span className="hash break-all">{r.rowHash}</span>
          </li>
          <li>
            Previous record: <span className="hash break-all">{r.prevHash}</span>
          </li>
          <li>
            Canonical record size: <span className="num">{canonicalize(r.snapshot).length.toLocaleString('en-GB')}</span> characters
          </li>
        </ul>
      </article>
    </div>
  )
}
