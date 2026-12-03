# How the engine decides

Everything here is deterministic, versioned and testable. The same household, inventory and policy version always give the same answer. Numbers are illustrative defaults for the demo council, _Demo Borough_. A real council sets its own values in the placement policy screen, and each change is signed off with an equality note.

## 0. Checks on the household details

Before any property is looked at, `validateHousehold()` (`src/engine/validate.ts`) checks what was entered. The search refuses to run while there is an error, whether the household came from the form, an imported file ([INTEGRATION.md](INTEGRATION.md)) or any other route, so an import cannot skip it. Warnings never block; they are shown and frozen into the search result.

**Errors** (the search will not run):

- case reference blank, or over 40 characters after trimming; no last settled area;
- nobody in the household, or nobody aged 16 or over;
- an age that is not a whole number from 0 to 120; an "adult" under 16; a "child" of 18 or over;
- a partner link that is not mutual, or points to someone not in the household;
- date needed missing, not a real date, or in the past; expected stay not a whole number from 1 to 730 nights;
- a place with no name, no location, no person or an unknown person, an invalid arrive-by time, or days a week outside 1 to 7;
- what the household can pay is negative or not a number; an exclusion zone radius outside 0.1 to 50 km;
- an access question left unanswered (0.1).

**Warnings** (shown, frozen with the search, never blocking): a school set against an adult; the case already has an open search or a placement (with a link to it); equipment or a carer that could change the bedroom need; a wheelchair user answered "no" to a wheelchair-accessible home.

### 0.1 Access needs follow the person

Marking a person as a wheelchair user opens six yes/no questions for that person; the household's disability flag opens them for the household when nobody is marked as a wheelchair user. Nothing is pre-selected and an unanswered question is an error. The questions: wheelchair-accessible home, step-free access, ground floor or lift, adapted bathroom, an assistance dog, and equipment or a carer that could change the bedroom need.

The property checks use the **union of every "yes"**, and each failed check names whose need it is ("Adult 1 needs step-free access: this property does not have it"). An assistance dog drives the pets check. Equipment or a carer adds a warning only: the bedroom count does not change without a tested rule. The search records the answers against the officer who ran it (from the signed-in session, never from the form) and when. Household-level needs recorded under the earlier version are still applied, never dropped.

## 1. Hard gates

Every property is checked. A failed **block** removes it, with a reason the officer and the audit pack can see. A **warn** keeps it in but flags something to check.

| Gate                                     | Rule                                                                                                                                                                                                                                     | Basis                                                                                                                                                                                                       |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Approved supplier                        | Supplier is on the council's DPS / framework                                                                                                                                                                                             | Council's DPS / framework (Procurement Act 2023)                                                                                                                                                            |
| Availability                             | Available on the date needed; availability not ended                                                                                                                                                                                     | Council placement policy                                                                                                                                                                                    |
| Stale availability _(warn)_              | Last confirmed more than 72 hours ago                                                                                                                                                                                                    | Council placement policy                                                                                                                                                                                    |
| Already held or booked                   | Every one of the property's units is held, booked or occupied on some night of the stay (section 10). Counts and dates only: nothing about the other households                                                                          | Council placement policy: one household per unit; bookings and holds from this system                                                                                                                       |
| Too few bedrooms                         | Below the LHA size criteria (couples share; under-10s share; same-sex under-16s share; 16+ own room)                                                                                                                                     | Housing Act 1996 s210; Housing Act 1985 Part 10 (overcrowding)                                                                                                                                              |
| Too large                                | More than 1 bedroom above need (keeps large homes for large families)                                                                                                                                                                    | Council placement policy (allocation of scarce supply)                                                                                                                                                      |
| Accessible unit reserved                 | Adapted units go only to households whose access answers need a wheelchair-accessible home or an adapted bathroom                                                                                                                        | Council placement policy (allocation of scarce supply)                                                                                                                                                      |
| Capacity                                 | Sleeps at least the household size                                                                                                                                                                                                       | Housing Act 1996 s210; Housing Act 1985 Part 10 (overcrowding)                                                                                                                                              |
| Access must-haves                        | Every "yes" access answer (0.1): step-free, wheelchair accessible, ground floor or lift, adapted bathroom. The message names whose need fails                                                                                            | Equality Act 2010 (reasonable adjustments); Code of Guidance ch.17                                                                                                                                          |
| Pets                                     | An assistance dog (from the access answers, named) or a pet accommodated, where required                                                                                                                                                 | Council placement policy (assistance dogs must always be accommodated)                                                                                                                                      |
| Certificates                             | Gas (if gas), EICR, EPC band A–E, smoke and CO alarms, fire risk assessment (HMO / shared), HMO licence, council inspection; valid on the date needed                                                                                    | Each item's own regulation with "2012 Order art.3" (for example "Gas Safety (Installation and Use) Regulations 1998; 2012 Order art.3"); the inspection cites "Council policy: inspection before first use" |
| Certificate expires during stay _(warn)_ |                                                                                                                                                                                                                                          | as above                                                                                                                                                                                                    |
| Shared facilities for a family           | B&B, a shared annex or any unit marked not self-contained (the message names the unit type) for a household with children or a pregnant member. Admitted **only if nothing else passes**, then flagged "last resort" with a 6-week clock | Homelessness (Suitability of Accommodation) (England) Order 2003 (B&B and shared facilities for families)                                                                                                   |
| Safeguarding zone                        | Inside a restricted radius. The reason is never shown                                                                                                                                                                                    | Code of Guidance ch.17 (risk of violence or abuse); council safeguarding policy                                                                                                                             |
| Affordability                            | Charges the household pays (not covered by housing benefit) within its assessed amount                                                                                                                                                   | Homelessness (Suitability of Accommodation) Order 1996 (affordability)                                                                                                                                      |

## 2. Journeys

For each property: public-transport minutes to every place the household recorded (school, work, treatment, care, support), arriving by that place's arrive-by time, and to the last settled area (arriving by 09:00, for the location tier).

**The day.** Journeys are planned for the first Tuesday, Wednesday or Thursday on or after the date needed, outside the summer holiday (22 July to 31 August), Christmas (21 December to 3 January) and the fortnight around Easter. A school run is a term-time weekday trip; Tuesday to Thursday avoids bank holiday Mondays and Good Friday (the demo has no bank holiday calendar) and Monday and Friday timetables that can differ. Half-terms differ by council and are not modelled; a pilot uses the council's term dates. The day comes from the date needed, never from the clock, so the same search always plans the same journeys, and it is recorded with them.

**Where the times come from.** The engine only sees the `TravelProvider` interface:

- **TravelTime**, timetable-based public transport, through this site's own server functions so the key never reaches the browser. Used by the hosted site once the keys are set.
- **The estimate** (`estimate-v1`, `src/travel/estimate.ts`), from straight-line distance. Used by the shared demo file, the seeded history, and whenever TravelTime is not switched on or fails.

If TravelTime fails for any reason (not switched on, a refused key, a limit reached, no answer in time, an answer in an unexpected form) every journey falls back to the estimate. If it answers for only some journeys, the rest are estimates. Nothing is made up: a place TravelTime finds no route to within 4 hours is recorded as "no route", which scores 0 for that journey.

**What is recorded.** Each journey records whether its time came from TravelTime or the estimate; the search records what was asked for, the outcome (all measured, all estimated, or mixed), the reason for any fallback and how many journeys it covered, and the day planned for. The results say it at the top in plain words, as a warning when something failed and as information when the estimate was used on purpose or TravelTime is not switched on; the property page, comparison, audit pack, PDF, case note and placements CSV say it too. Searches recorded before this existed read as the estimate.

## 3. Suitability score (0–100)

Each factor gets a **value** from 0 to 1, from a piecewise-linear scale the council sets. Score = Σ weight × value, with weights renormalised to sum to 100 over the factors that apply to this household.

| Factor               | Measure                                                              | Default scale                             | Weight | Legal factor                 |
| -------------------- | -------------------------------------------------------------------- | ----------------------------------------- | ------ | ---------------------------- |
| School journey       | Longest child's journey                                              | 15 min → 1 · 30 → 0.8 · 45 → 0.5 · 75 → 0 | 22     | 2012 Order art.2(b)          |
| Journey to work      | Longest                                                              | 20 → 1 · 45 → 0.6 · 90 → 0                | 10     | art.2(b)                     |
| Journey to treatment | Longest                                                              | 15 → 1 · 30 → 0.7 · 60 → 0.2 · 90 → 0     | 12     | art.2(c)                     |
| Care or support      | Longest                                                              | 15 → 1 · 45 → 0.5 · 90 → 0                | 8      | art.2(b)–(c)                 |
| Location             | Tier 1 in borough · 2 neighbouring · 3 within 90 min · 4 out of area | 1 · 0.75 · 0.35 · 0                       | 18     | art.2(a)                     |
| Facilities           | Self-contained / shared kitchen or bathroom / B&B                    | 1 · 0.4 · 0.15                            | 12     | Code ch.17                   |
| Condition            | Inspection grade A / B / C / none                                    | 1 · 0.7 · 0.35 · 0.5                      | 10     | art.3; s210                  |
| Covers the stay      | Share of expected nights the property is available                   | 0–1                                       | 8      | Council policy (fewer moves) |

**Priority flags** multiply weights before renormalising. Exam year ×1.5 on school; ongoing treatment ×1.75 on treatment; employment ×1.3 on work; child protection plan ×1.5 on location and ×1.3 on support; caring duties ×1.5 on support; domestic abuse ×1.3 on support; disability ×1.3 on treatment.

Factors that don't apply (for example, no school-age children) are left out and their weight is shared among the rest.

## 4. Net cost, by who pays

Cost is shown **beside** suitability, never folded into the score.

- **TA budget, net per night** = nightly charge − housing benefit subsidy.
- **Subsidy** = the lowest of: the charge; 90% × the January 2011 LHA weekly rate for the property's area (BRMA) and size (one-bed rate if facilities are shared); £500/week in inner London BRMAs, £375 elsewhere. All are rule-set parameters. The table has a status. **The shipped figures are illustrative**, and so is every policy version published before the status existed. The head of service loads the official DWP table from a CSV file (checked, previewed, compared with the table in use, cited and dated, then published as a new signed version: [INTEGRATION.md](INTEGRATION.md)). Every cost line, the cost explanation, and every screen and record that shows a subsidy figure says "illustrative" or "official", from the figures the search actually used. The formula itself (for example the one-bedroom rate for shared facilities) is to be confirmed with the council's benefits team before a pilot.
- **Education** = travel to an existing school after the move, where the council funds it: journey over 45 minutes, outside London, or a SEND taxi (£/km × 2). Under-16s ride London buses free, so most London moves cost education nothing. The bus fare and the taxi rate are the council's own assumptions, set in the policy, and are labelled so.
- **Household** = travel the family pays, plus charges housing benefit doesn't cover.
- **Public cost of the stay** = (TA net + education) × the expected stay.
- **Risks** are listed, not costed: the Ombudsman remedy range when a family stays in shared accommodation past 6 weeks, and out-of-area placements.

## 5. Recommendation

1. Rank eligible options by suitability (ties: lower public cost).
2. Among options within the **cost tie-break band** (3 points) of the top score, recommend the one with the lowest public cost. Cost can choose between suitable options; it cannot make an unsuitable option suitable.
3. **Sensitivity**: for each factor, move its weight −20% and +20%, renormalise and re-pick. If the recommendation never changes it is **robust**; otherwise it is a **close call** and the screen says so.
4. **Best trade-off** marks options where no other option is both more suitable and cheaper.

## 6. Explanation

`src/engine/explain.ts` builds sentences from the numbers. It names the two factors where the recommendation beats the runner-up by the most points, splits the cost difference by budget, and lists every warning. A language model may later reword these sentences. It must never compute or invent them.

## 7. The officer's decision

The officer signs in first. The record takes the decider's name and role from the signed-in session, never from a form field. In this demo the sign-in is a labelled demo sign-in with no password; a pilot uses the council's single sign-on with MFA ([pilot readiness](PILOT-READINESS.md)).

The officer must actively choose:

- **Accept**, with an optional note.
- **Choose another option**, with a reason code and their own words (at least 20 characters).
- **No suitable option**, with the search steps taken.

Where a placement is made for a household with children, they also record **consent** to tell the children's school, GP and health visitor (s213AA): given or refused (by which adult, and how: in person, by phone or in writing), or not asked yet (with the reason). Nothing is pre-selected. Not asked gives the officer a task to ask within 7 days of the start, inside the 14-day notice window; refused means no notice is drafted, and the record says so. A later answer is recorded as a new sealed record that points to the decision; the decision itself is never edited. Once a placement has ended without the household moving in (refused, cancelled or the hold lapsed), no later answer is taken: nobody is notified of a move that did not happen.

Where a family (children or a pregnant member) goes into B&B or shared accommodation, the officer also records **why** (a coded reason and their own words) and a **move-on plan**: the date to move by (no later than the six-week limit), the route being pursued, and a named owner.

Some decisions are **exceptions** that a manager must approve (section 10): a family in shared accommodation (always), an out-of-area (tier 4) placement, choosing an option other than the recommendation, a planned stay beyond the six-week limit for shared accommodation, and "no suitable option". The screen says so before the officer records it.

These rules live in `src/engine/decision.ts` and the store checks them before sealing, as it checks the permissions in section 9. Recording a decision also checks, at that moment, that nobody has taken the property since the search ran (the search may be minutes old); if they have, the store refuses and the officer is offered a fresh search.

They confirm they reviewed the full list. The record also logs when the list was opened, which property details were opened, and whether the comparison was used. This is the evidence of meaningful human involvement that UK GDPR Art.22A–D (from 5 Feb 2026) expects when health or disability data is used.

## 8. The seal

At decision time the engine freezes a snapshot (`placement-decision/2`; records sealed by the MVP are `placement-decision/1` and still verify and render): the search, every candidate with every check, the policy version and hash, the properties as held, the decision, and the statutory clocks. It is serialised as canonical JSON (sorted keys) and hashed with SHA-256 together with the previous record's hash. Editing any past record breaks its hash and every hash after it. The audit log can check the whole chain, and has a tamper demonstration.

Records sealed from phase 2 also hold the decision's **terms**: the exceptions it raised, the hold's end, the planned end, and for a family in shared accommodation the emergency reason and move-on plan. From V3 they also hold, when there is one, the placement a move replaces and the earlier offer the decision follows (each by record number and hash). They show what applied at the time, whatever later changes.

Later facts about a decision are their own records in the same chain (`placement-event/1`), each pointing to the decision's sequence number and hash: each step of the placement (a provider confirmation can carry the room or unit reference; a move-out closed by a transfer points at the decision the household moved to), a changed planned end, an approval or rejection, "placed out of hours, approval to follow", consent updates, tasks completed (with their evidence), reassigned or cancelled, and exports (who exported what, how, and a fingerprint of exactly what was exported). A task about a property rather than a case (a certificate) points to the property instead; an export of every placement points to nothing in particular.

Statutory clocks set from the start date:

- s208 notice to the receiving council (14 days).
- The 6-week limit for families in shared accommodation.
- s213AA notification to school, GP and health visitor (14 days, with consent; none if consent was refused).
- The household's 21-day window to request a review.
- The date availability ends, if that is within the stay.

The six-week deadline is shown counted from the move-in once one is recorded (provisional, from the planned start, until then). If the placement ends before anyone moves in (refused, cancelled, a lapsed hold), the notices, the six-week deadline and the availability deadline are shown as no longer applying, with the reason, and no draft is offered; the review window is left as sealed.

The product drafts the notices for the officer to send ([audit/notices.ts](../src/audit/notices.ts)): one s208 notice to the receiving council, and for s213AA one draft per school (naming only that school's pupils, by age), one for the children's GP practice and one for the health visitor (neither recorded here, so neither named). Where the household has a domestic abuse flag or a safeguarding exclusion zone, the drafts leave the new address out and say how the recipient can ask for it; the officer can include it, per notice, only by a recorded choice with a reason.

## 9. Who may do what

`src/engine/permissions.ts` holds the rules as a role × action table, tested in full. The store checks them before every change, so a hidden button is never the only safeguard.

|                                          | TA / out-of-hours officer | Team manager | Head of service | Supply and compliance | Auditor | Admin |
| ---------------------------------------- | :-----------------------: | :----------: | :-------------: | :-------------------: | :-----: | :---: |
| Run a search, record a decision, consent |            Yes            |     Yes      |       Yes       |                       |         |       |
| Act on a placement (each step)           |            Yes            |     Yes      |       Yes       |                       |         |       |
| Approve an exception                     |                           |     Yes      |       Yes       |                       |         |       |
| Complete a task (their own or queue's)   |            Yes            |     Yes      |       Yes       |          Yes          |         |       |
| Reassign a task                          |                           |     Yes      |       Yes       |                       |         |  Yes  |
| Cancel a task                            |                           |     Yes      |       Yes       |                       |         |       |
| Publish placement policy                 |                           |              |       Yes       |                       |         |  Yes  |
| Import or edit properties                |                           |              |                 |          Yes          |         |  Yes  |
| Confirm availability                     |            Yes            |     Yes      |       Yes       |          Yes          |         |  Yes  |
| Import a household from a file           |            Yes            |     Yes      |       Yes       |                       |         |  Yes  |
| Load the official subsidy table          |                           |              |       Yes       |                       |         |  Yes  |
| View the audit log, export records       |            Yes            |     Yes      |       Yes       |          Yes          |   Yes   |  Yes  |
| Run the tamper demonstration             |            Yes            |     Yes      |       Yes       |          Yes          |         |  Yes  |
| Reset the demo data                      |                           |              |                 |                       |         |  Yes  |

Nobody approves their own decision. A manager can complete a task assigned to someone else; an officer can complete only their own and their role queue's. The auditor reads everything and changes nothing; an export the auditor makes is still recorded, as an access log entry. Loading the subsidy table is part of publishing policy.

## 10. After the decision: placements, approvals and tasks

None of this is stored as a status that could drift: the placement, who occupies which property, the approval and the task list are all worked out from the sealed records, the inventory and the time now. Only new facts are stored, as sealed records. The engine never reads the clock; the time is passed in.

### The placement

A decision that chooses a property starts a placement, **held** for the policy's hold length (24 hours). Then:

| Step                      | From                                 | Records                                                                    |
| ------------------------- | ------------------------------------ | -------------------------------------------------------------------------- |
| Provider confirmed        | Held                                 | Who confirmed at the provider, and their booking reference                 |
| Offered                   | Provider confirmed                   | How the offer was made (in person, by phone, in writing), an optional note |
| Accepted                  | Offered                              | An optional note                                                           |
| Refused                   | Offered                              | The household's reason in their words. A manager reviews it (below)        |
| Moved in                  | Accepted                             | The date (not in the future, not before the decision)                      |
| Moved out                 | Moved in                             | The date, why, and where they went (settled home, other TA, left, other)   |
| Cancelled                 | Held, confirmed, offered or accepted | A reason                                                                   |
| Hold expired (worked out) | Held, at the hold's end              | Nothing is written: the property is simply free again                      |

Providers can give a room or unit reference when they confirm ("Room 12"); it is recorded with the confirmation and shown against the booking.

**Changing the planned end.** While the placement is live (held to moved in) the officer can shorten or extend the stay, with a reason of at least 10 characters. The placement page always shows the planned stay, and a saved change says "Planned end changed from X to Y. Saved as record #N". The new end must be after the stay starts, different from the current end, and not in the past (for a household still living there: "If the household has already left, record the move-out instead"). Shortening needs no other check. Extending checks only the nights being added against everyone else's holds, bookings and stays, counting rooms; if they clash, the refusal gives the latest end that is free now and suggests finding a move. Going past the six-week limit for shared accommodation, or past the date the provider says the property is available until, is a warning shown before saving, never a refusal. Every refusal says why and what to do instead, next to the field.

A refusal is recorded faithfully and goes to a manager to review; the product draws no conclusion from it about the council's duty. The refused placement's page offers **Search again for this case**: a new search filled in from the sealed household and linked to the refusal, so the record shows what the officer did next. The same applies after a cancellation or a lapsed hold.

When a placement ends before anyone moves in (refused, cancelled, hold lapsed), the tasks that were open just before close with it, each saying why ("Closed: the placement was cancelled by Sam Okafor on 2 Nov 2026 (record #12)"; a pending approval says "Nothing left to approve: …"). A task completed before the end keeps its sealed completion.

### Transfers

Moving a household from one placement to another (out of B&B into a self-contained flat, or away from a problem) is how an emergency placement is meant to end.

- On a placement where the household has moved in, **Find a move** starts a search for the same case, filled in from the sealed household for the officer to review, linked to the placement it would replace. The case reference is kept, and the old placement is not raised as a duplicate.
- The decision seals the link in its terms. The old placement stays live, and keeps its room, until the household has actually moved. Only one move from a placement can be live at a time.
- Recording the move-in at the new placement also closes the old one as moved out on the same date, in the same step, its move-out pointing at the new decision: the two records point at each other, and the household is never without a room on the record. The move-in date cannot be before the household moved in at the old placement.
- Out of shared accommodation, that completes the move-on plan and stops the six-week count and its tasks at the real move date.
- If the new placement is refused, cancelled or its hold lapses, the old one is exactly as it was. A move decided after the household has already left the old placement is refused ("this is no longer a move").
- The audit pack and its PDF tell linked decisions as one story, in the order the records were sealed.

### No double bookings

A held placement occupies its nights until the hold ends; a confirmed, offered or accepted one is booked; a household that has moved in occupies from its move-in date, with no end while it stays past the planned end. Refused, cancelled and expired placements free the dates. Nights are counted so that a household leaving on the 10th and one arriving on the 10th do not clash. The check runs in every search (the gate above), again when the decision is recorded, and when a stay is extended. The properties screen shows who holds or occupies each unit, by case reference, and until when; availability stays the supplier's statement.

**Rooms and units.** A property can stand for several identical rooms or flats (`units`; a hotel's family rooms, a block of studios). Data from before room quantities has no `units` and is one unit. Which room a household is in is not tracked, because the rooms are the same: occupancy is a count over time. A property is ruled out only when every unit is taken on some night of the requested stay, working out the most taken on any one night, so three stays that each overlap the request but never all at once do not fill three rooms. The message gives counts and dates only ("All 3 rooms are taken from 5 Dec until 8 Dec, or sooner if a hold ends unconfirmed at 10:00 on 2 Dec"); a property with one unit keeps the messages it always had. The properties screen says "2 of 3 rooms free today". A property import cannot remove a property, or give it fewer units, while more of them are held, booked or lived in than the file leaves.

### Manager approval

A decision with an exception is recorded as **awaiting approval** and the property is held. Provider confirmation, the offer and move-in wait until a team manager or the head of service, never the person who decided, approves (with reasons). A rejection before move-in releases the hold. For a household that cannot wait, the officer can mark it **placed out of hours, approval to follow**, with a reason: the placement goes ahead, the record says so prominently (and notes if it was used during working hours), and an urgent task goes to the managers, due 10:00 the next working day. The hold still ends while a decision waits, so an approval that is never given lets the property go.

### Families in B&B or shared accommodation

The placement page counts the days used against the six-week limit, from the move-in date (or the planned start until a move-in is recorded). One function, `sixWeekLimit()` in `engine/placement.ts`, gives the limit date to the counter, the deadlines table, the move-on plan line in the audit pack, PDF and case note, the tasks and the decision form: before a move-in is recorded it is provisional, counted from the planned start, and labelled so; afterwards it is counted from the move-in, everywhere. The sealed decision keeps the date worked out at the time; screens show the current one. Tasks follow the policy's ladder: a move-on review every week for the plan's owner; on day 28 the team manager; on day 35 urgent, a week left; on day 42, the last day within the limit, the head of service ("act before the family goes over it"), and from day 43 the record shows the breach, worked out from the sealed dates.

### Tasks

Every warning that needs action becomes a task with an owner (a person or a role's queue), a due time and an escalation level worked out from the due time and now: due soon (24 hours before), overdue, then escalated to the manager after 2 days (to the head of service for a manager's task). Every count of tasks in the product (the Tasks summary, the menu badge, the overview, a placement's tasks, supply tasks) uses one definition (`taskCounts`): **open**; **due soon**; **overdue**, which includes escalated, because an escalated task is overdue by definition; and **escalated**, the overdue tasks raised to a manager. Date-only deadlines fall due at 17:00 UK time. Working days are Monday to Friday; bank holidays are not in the demo.

| Task                                         | Owner                       | Due                                                  |
| -------------------------------------------- | --------------------------- | ---------------------------------------------------- |
| s208 notice to the receiving council         | Deciding officer            | 14 days from the start                               |
| s213AA notification, once consent is given   | Deciding officer            | 14 days from the start                               |
| Ask for consent, when it was not asked       | Deciding officer            | 7 days from the start                                |
| Confirm with the provider before a hold ends | Deciding officer            | The hold's end (appears 4 hours before)              |
| Approve or reject an exception               | Team manager queue          | The hold's end; out of hours, 10:00 next working day |
| Review a refusal                             | Team manager queue          | The next 17:00 on a working day                      |
| Move-on reviews and the six-week ladder      | Plan owner, managers        | Days 7, 14, 21, 28, 35 and 42                        |
| Planned stay or availability ending          | Deciding officer            | The end date (appears 14 days before)                |
| Certificate expiring within 60 days          | Supply and compliance queue | The expiry date; urgent during a placement           |

Completing a task needs evidence: what was done and a reference (a document, email or call). A manager can reassign a task with a note, or cancel it with a reason. An approval closes only by approving or rejecting. The household's 21-day review window is shown as information on the record, not as a task. In the demo reminders are in the app only (counts in the menu and the due, overdue and escalated states). In hosted mode, with email switched on, the server also emails them: each person once when their task is due soon (an urgent task as soon as it opens), once when it is overdue, and the next role up the ladder once it is escalated; urgent ones straight away and at any hour, the rest only in working hours (09:00 to 17:00 UK, Monday to Friday); one email per person per run, with the kind of task, the case reference, the due time and a link, never household details ([ARCHITECTURE.md](ARCHITECTURE.md#email-reminders-v3-phase-c1-design)). Done, cancelled and closed tasks are never reminded.

### Decisions recorded before placements were tracked

A decision sealed by an earlier version has no hold or exceptions in it. It is read as a placement held from its decision time under the default policy, with no approval needed; usually that hold has long expired and the property is free. The record itself is not changed.
