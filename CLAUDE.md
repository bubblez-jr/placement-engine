# Placement Engine — working rules

Decision support for council temporary accommodation placements. Read `README.md`, then `docs/HOW-IT-DECIDES.md` before changing engine behaviour.

## Before you push

- `npm run check` must pass: typecheck, tests, Prettier. CI runs the same, plus both builds, the bundle checks and the database suite.
- Hosted mode (`server/`, `supabase/migrations/`, `src/hosted/`): `npm run test:db` must pass (real Postgres; it fails rather than skips without one). After changing `server/` or anything it imports from `src/`, run `npm run build:server` and commit `api/_lib/hosted.bundle.js` (CI checks it is current). Hosted UI changes: `npm run walkthrough:hosted` too.
- Engine changes need a test. The five scenarios in `tests/scenarios.test.ts` are the regression suite; if a ranking changes, explain why in the commit message.
- UI changes: `npm run build && npm run build:demo && npm run walkthrough`, then look at the screenshots, including phone width and dark mode. The script reports horizontal overflow; it must be 0, with no console errors (failed requests to the stand-in services are counted separately), no content security policy violations, no serious or critical accessibility issues (axe runs at every full-page screenshot, in both walkthroughs) and every keyboard and reflow check passing. A new screen or state gets a full-page `shot()` so it is checked.

## Rules of the product

- **The engine is deterministic.** Gates, scores, costs and explanations are plain TypeScript in `src/engine/`. No language model computes, scores or invents anything. A model may later reword an explanation; it may not produce one.
- **The officer decides.** Never auto-book. Overrides need a reason; the review log must keep recording what the officer saw.
- **Cost never makes an unsuitable option suitable.** Cost stays on its own axis and only breaks near-ties (the policy's tie-break band).
- **Every gate and factor cites its legal basis.** Keep `legalBasis` / `legalFactor` text accurate and plain; legal wording is still to be confirmed by a solicitor (`docs/PILOT-READINESS.md`).
- **Synthetic data is labelled as synthetic** everywhere it appears. No real household, address or person goes into this repo.
- **Every journey time and subsidy figure says where it came from**, on screen and in the sealed record: TravelTime or the estimate (and why it fell back), the official table (with its citation) or illustrative figures. Nothing is shown as real or official unless it was loaded from a cited source.
- **Keys stay on the server.** Vendor keys live only in the functions in `api/` (environment variables); the browser sends coordinates and times, never names or case details, and the functions log outcome codes and counts only.
- **Policy is versioned and hashed.** Decisions reference the rule-set hash; never mutate a published rule-set.
- **Hosted mode never trusts the browser.** Council and role come from `placement.members`; the actor on a record is built on the server. Every API route is in `server/routes.ts` with its permission, and every route has an attack in `tests/db/separation.test.ts` (and is attacked by `tests/db/authz.test.ts`, which also lists every database function and who may run it). Every table has row-level security and is listed in `tests/db/schema.test.ts`. Migrations are idempotent and never edited once run: add a new file.
- **The demo stays the demo.** Without hosted configuration the build must contain no hosted code (`npm run check:bundles`).
- **The seal is append-only.** Don't change `canonicalize()` or the chain format without a migration plan; old records must still verify.

## Code style

- Prettier settings in `.prettierrc.json` (no semicolons, single quotes, 160 columns).
- Colours come from the tokens in `src/styles.css` (light and dark); never hard-code a colour in a component. A new or changed token goes into `tests/contrast.test.ts` with the backgrounds it is used on.
- Write UI copy from the officer's side: plain English, active voice, no jargon the officer wouldn't use.

## Ops

Board, plans and research live in the ops vault `bubblez-jr/bookflo-ops` (`plans/placement-engine/PLAN.md`; board tag `(placement)`).
