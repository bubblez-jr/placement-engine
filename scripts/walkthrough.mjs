// Clicks through every flow and saves screenshots to screenshots/.
// Usage: node scripts/walkthrough.mjs [url]   (default: dist-demo/index.html)
// Needs both builds: `npm run build:demo` (the single-file demo, most flows)
// and `npm run build` (the hosted build, served here on a local port, for
// journey times through the site's functions and real file downloads).
// The postcode service and the site's travel functions are answered by
// Playwright routes, so those flows run the same every time, failures included.
// Prints a JSON summary: the widest horizontal overflow seen at phone width,
// console errors, and the checks below. Exits non-zero if a check fails.
import { createRequire } from 'node:module'
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { extname, join, resolve } from 'node:path'
import { siteHeaders, watchCsp } from './lib/site-headers.mjs'
import { axeCheck, axeSummary } from './lib/axe.mjs'
import { focusKept, tabTo } from './lib/keyboard.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

const url = process.argv[2] ?? pathToFileURL(resolve('dist-demo/index.html')).href
const out = p => resolve('screenshots', p)
const errors = []
const cspViolations = []
const axeFound = []
const simulatedFailures = []
const checks = {}
const expect = (name, ok) => {
  checks[name] = !!ok
}
const browser = await chromium.launch()

// The hosted build, served from dist/ with the app's own fallback to index.html.
const DIST = resolve('dist')
if (!existsSync(join(DIST, 'index.html'))) {
  console.error('dist/index.html is missing: run `npm run build` first.')
  process.exit(1)
}
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' }
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
  if (path.startsWith('/api/')) {
    res.writeHead(404)
    return res.end('Not routed by the walkthrough')
  }
  let file = join(DIST, path)
  if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html')
  // Served with the headers vercel.json gives the deployed site, Content-Security-Policy included.
  res.writeHead(200, { ...siteHeaders(path), 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' })
  createReadStream(file).pipe(res)
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const hosted = `http://127.0.0.1:${server.address().port}/`

// Stand-ins for the outside services. TravelTime is never called: these answer the site's own function URLs.
const km = (a, b) => {
  const r = d => (d * Math.PI) / 180
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2
  return 2 * 6371 * Math.asin(Math.sqrt(h))
}
const json = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
const travelStatus = configured => route => json(route, 200, { configured, provider: 'traveltime', region: configured ? 'lhr1' : null })
const travelMeasured = route => {
  const b = route.request().postDataJSON()
  const cells = b.destinations.map(d => b.origins.map(o => ({ minutes: Math.min(240, Math.round(9 + km(o, d) * 3.4)), km: Math.round(km(o, d) * 12.5) / 10 })))
  return json(route, 200, { ok: true, source: 'traveltime', partial: false, cells })
}
const travelBadKey = route => json(route, 502, { ok: false, code: 'bad_key', message: 'TravelTime did not accept the key' })
const postcodes = {
  'E15 1AA': { status: 200, body: { status: 200, result: { postcode: 'E15 1AA', latitude: 51.5418, longitude: 0.0015, admin_district: 'Newham' } } },
  'E7 9ZZ': { status: 404, body: { status: 404, error: 'Postcode not found' } },
}
const postcodeRoute = route => {
  const pc = decodeURIComponent(route.request().url().split('/postcodes/')[1] ?? '')
  if (pc === 'E1 1AB') return route.abort('failed')
  const a = postcodes[pc] ?? { status: 404, body: { status: 404, error: 'Invalid postcode' } }
  return json(route, a.status, a.body)
}
const lhaCsv = [
  'brma,1_bed,2_bed,3_bed,4_bed',
  'Inner East London,262.50,312.00,365.00,430.00',
  'Outer North East London,185.00,226.00,272.00,338.00',
  'Outer East London,172.00,213.00,255.00,316.00',
  'Outer South London,178.00,219.00,264.00,331.00',
  '"Harlow & Stortford",142.00,173.00,214.00,276.00',
  'Basildon,137.00,168.00,204.00,259.00',
  'Luton,117.00,142.00,168.00,219.00',
  'Milton Keynes,127.00,153.00,183.00,239.00',
  'Chelmsford,142.00,178.00,219.00,280.00',
].join('\n')

async function open(options, name) {
  const ctx = await browser.newContext(options)
  const page = await ctx.newPage()
  await watchCsp(page, cspViolations, name)
  page.on('console', m => {
    if (m.type() !== 'error') return
    // A failed request to a stand-in service is the failure being tested (an unknown postcode, a refused
    // key, a blocked lookup); the browser logs it. Counted apart, never mixed with the app's own errors.
    if (m.text().startsWith('Failed to load resource') && /api\.postcodes\.io|\/api\/travel-/.test(m.location()?.url ?? ''))
      return simulatedFailures.push(`[${name}] ${m.location().url}`)
    errors.push(`[${name}] ${m.text()}`)
  })
  page.on('pageerror', e => errors.push(`[${name}] ${String(e)}`))
  return { ctx, page }
}
const signIn = async (page, userId) => {
  await page.waitForSelector('text=Demo sign-in, not security')
  await page.click(`#signin-${userId}`)
  await page.waitForSelector('nav[aria-label="Main"]')
}
const switchUser = async (page, userId) => {
  await page.click('#switch-user:visible, #switch-user-phone:visible')
  await signIn(page, userId)
}
// Full-page shots from the top, so the sticky rail sits where an officer sees it.
// Every full-page shot is a screen or state: checked with axe as well (light or dark, desktop or phone, as the page is).
const shot = async (page, name) => {
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: out(name), fullPage: true })
  await axeCheck(page, name, axeFound)
  axeFound.checked = (axeFound.checked ?? 0) + 1
}
const focusedId = page => page.evaluate(() => document.activeElement?.id ?? '')
// UK calendar date, as the app works it out (the engine uses Europe/London).
const ukToday = (offsetDays = 0) => {
  const d = new Date(Date.now() + offsetDays * 86_400_000)
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)
}
const submitIn = async (page, formId) => page.click(`#${formId} button[type="submit"]`)
// A step is sealed when its form closes and the saved line shows (not an earlier line still on screen).
const sealed = async page => {
  await page.waitForSelector('#placement-step', { state: 'detached' })
  await page.waitForSelector('#placement-actions-saved')
}
// Change the planned end through the real form. Returns what the officer sees: the saved line, or the refusal next to the field.
const changeEnd = async (page, date, reason = 'Settled home offer moved by the landlord.') => {
  await page.click('#extend-stay')
  await page.fill('#ext-newEnd', date)
  await page.fill('#ext-reason', reason)
  await submitIn(page, 'extend-form')
  await page.waitForSelector('#extend-saved, #ext-newEnd-error, #ext-reason-error')
  const saved = await page.locator('#extend-saved').count()
  if (saved) return { saved: await page.textContent('#extend-saved'), planned: await page.textContent('#planned-stay') }
  const error = (await page.locator('#ext-newEnd-error, #ext-reason-error').allTextContents()).join(' ')
  await page.click('#extend-form button:has-text("Cancel")')
  return { error }
}
const ukShort = iso => {
  const d = new Date(`${iso}T12:00:00Z`)
  return `${d.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]} ${d.getUTCFullYear()}`
}
const answerAll = async (page, subject, answer = 'yes', except = {}) => {
  for (const q of ['wheelchair_accessible', 'step_free', 'ground_floor_or_lift', 'adapted_bathroom', 'assistance_dog', 'equipment_or_carer']) {
    const a = except[q] ?? answer
    await page.check(a === 'yes' ? `#access-${subject}-${q}` : `#access-${subject}-${q}-no`)
  }
}

// ---------- Desktop, light ----------
const { page } = await open({ viewport: { width: 1360, height: 900 } }, 'desktop')
await page.goto(url)
await page.waitForSelector('text=Demo sign-in, not security')
expect('appUnusableUntilSignedIn', (await page.locator('nav[aria-label="Main"]').count()) === 0)
await shot(page, '00-sign-in.png')
await signIn(page, 'u-ta-1')
await page.waitForSelector('text=Start from an example household')
expect('seededHistoryShowsMyTasks', await page.locator('section:has-text("My tasks") [data-task]').first().isVisible())
expect('approvalsHiddenFromOfficer', (await page.locator('#nav-approvals').count()) === 0)
expect('tasksCountInRail', /Tasks, \d+ open/.test((await page.getAttribute('#nav-tasks', 'aria-label')) ?? ''))
await shot(page, '01-home.png')

// A failed submit: blank form, error summary takes focus, no search runs
await page.click('nav >> text=New placement')
await page.click('button:has-text("Find placements")')
await page.waitForSelector('#error-summary')
expect('errorSummaryFocused', (await focusedId(page)) === 'error-summary')
expect('failedSubmitStaysOnForm', (await page.locator('text=Placement options').count()) === 0)
expect('ageFieldMarkedInvalid', (await page.getAttribute('#age-a1', 'aria-invalid')) === 'true')
await shot(page, '02-form-errors.png')
// Errors update live as fields are corrected; the summary link moves focus to the field
await page.click('#error-summary a:has-text("case reference")')
expect('summaryLinkFocusesField', (await focusedId(page)) === 'caseRef')
await page.fill('#caseRef', 'HN-26-0901')
await page.fill('#age-a1', '38')
expect('errorsClearLive', (await page.locator('#error-summary').count()) === 0)

// Access needs follow the person: ticking wheelchair user opens the panel, unanswered blocks the search
await page.check('#wheelchairUser-a1')
await page.waitForSelector('#access-panel-a1')
await page.click('button:has-text("Find placements")')
await page.waitForSelector('#error-summary')
expect('unansweredAccessBlocksSearch', (await page.locator('#error-summary li').count()) === 6)
await shot(page, '03-access-panel-unanswered.png')
await answerAll(page, 'a1', 'yes', { assistance_dog: 'no', equipment_or_carer: 'no' })
await page.locator('#access-panel-a1').screenshot({ path: out('03b-access-panel-answered.png') })
await page.click('button:has-text("Find placements")')
await page.waitForSelector('text=Placement options')
expect('accessNeedNamedInResults', await page.locator('text=Adult 1 needs a wheelchair-accessible home').first().isVisible())
await shot(page, '04-results-access.png')

// The brief example: results, detail, compare, decide with consent
await page.click('nav >> text=Overview')
await page.click('text=Parent and three children, needed tonight')
await page.waitForSelector('text=Find placements')
await shot(page, '05-form-example.png')
await page.click('button:has-text("Find placements")')
await page.waitForSelector('text=Placement options')
await shot(page, '06-results.png')
await page.click('text=Why this property')
await page.waitForSelector('text=Every check run')
await shot(page, '07-property.png')
await page.click('text=Back to options')
await page.click('button:has-text("Compare top options")')
await page.waitForSelector('text=Side by side')
await page.click('button.chip:has-text("Becontree Heath 22")')
await shot(page, '08-compare.png')
await page.click('text=Back to options')
await page.click('text=Review and record decision')
await page.waitForSelector('text=Record the placement decision')
expect('noFreeTextOfficerName', (await page.locator('#officer, #role').count()) === 0)
expect('consentHasNoDefault', (await page.locator('input[name="consent-status"]:checked').count()) === 0)
await page.check('#confirm')
await page.click('button:has-text("Record decision")')
await page.waitForSelector('#error-summary')
expect('decisionNeedsConsent', await page.locator('#error-summary >> text=Record whether an adult in the household consents').isVisible())
await shot(page, '09-decide-consent-missing.png')
await page.check('#consent-status')
await page.selectOption('#consent-givenBy', 'Adult 1')
await page.check('#consent-method')
await shot(page, '10-decide.png')
await page.click('button:has-text("Record decision")')
await page.waitForSelector('#placement')
expect('decisionShowsSignedInOfficer', await page.locator('dd:has-text("Sam Okafor, Temporary accommodation officer")').isVisible())
expect('newPlacementIsHeld', await page.locator('#placement li[aria-current="step"]:has-text("Held")').isVisible())
await shot(page, '11-decision.png')
await page.click('text=Open the audit pack')
await page.waitForSelector('text=Seal intact')
await shot(page, '12-audit-pack.png')

// A second search for another case: the held property is ruled out, with its message and nothing about the other household
await page.click('nav >> text=Overview')
await page.click('text=Parent and three children, needed tonight')
await page.fill('#caseRef', 'HN-26-0999')
await page.click('button:has-text("Find placements")')
await page.waitForSelector('text=Placement options')
await page.click('text=Show every ruled-out property and why')
const heldMsg = page.locator('text=/Held for another case until \\d\\d:\\d\\d on/').first()
expect('heldPropertyRuledOut', await heldMsg.isVisible())
expect('occupiedPropertyRuledOut', await page.locator('text=/Occupied \\d+ \\w+ to \\d+ \\w+/').first().isVisible())
expect('ruledOutSaysNothingAboutOtherCase', (await page.locator('text=HN-26-0317').count()) === 0)
await heldMsg.scrollIntoViewIfNeeded()
await shot(page, '12b-results-held-ruled-out.png')
await page.locator('section.panel:has(h2:has-text("Ruled out by the checks"))').screenshot({ path: out('12b-ruled-out-section.png') })

// The full placement, from hold to move-out, each step sealed with who and when
await page.click('nav >> text=Overview')
await page.click('tbody tr:has-text("HN-26-0317")')
await page.waitForSelector('#placement')
await page.click('#act-confirm_provider')
await submitIn(page, 'placement-step')
expect('providerConfirmationNeedsContact', await page.locator('#placement-step-errors >> text=Enter the name of the person at the provider').isVisible())
await page.fill('#pl-contactName', 'Mo Patel, Northside Lettings')
await page.fill('#pl-providerReference', 'NL-2611-04')
await submitIn(page, 'placement-step')
await sealed(page)
// A.1: the planned end changes in every live state, shortened and extended, and the page says so
const endChecks = []
const endIn = async (state, i) => {
  const longer = await changeEnd(page, ukToday(200 + i))
  const shorter = await changeEnd(page, ukToday(150 + i))
  endChecks.push(!!longer.saved && !!shorter.saved && shorter.planned.includes(ukShort(ukToday(150 + i))) && /Saved as record #\d+/.test(shorter.saved))
}
await endIn('provider_confirmed', 1)
await page.click('#act-offer')
await page.check('#pl-method-phone')
await submitIn(page, 'placement-step')
await sealed(page)
await endIn('offered', 2)
await page.click('#act-accept')
await submitIn(page, 'placement-step')
await sealed(page)
await endIn('accepted', 3)
await page.click('#act-check_in')
await submitIn(page, 'placement-step')
await sealed(page)
await endIn('checked_in', 4)
expect('plannedEndChangesInEveryLaterState', endChecks.length === 4 && endChecks.every(Boolean))
await shot(page, '12c-placement-moved-in.png')
await page.click('#act-move_out')
await page.fill('#pl-moveReason', 'Offered a council tenancy')
await page.selectOption('#pl-destination', 'settled_home')
await submitIn(page, 'placement-step')
await sealed(page)
expect('fullLifecycleToMoveOut', await page.locator('#placement li[aria-current="step"]:has-text("Moved out")').isVisible())
expect('historyListsEachStep', (await page.locator('#history li').count()) >= 6)
await shot(page, '12d-placement-moved-out.png')
await page.click('text=Open the audit pack')
await page.waitForSelector('text=Seal intact')
expect(
  'auditPackTellsTheStory',
  (await page.locator('#story li').count()) >= 6 && (await page.locator('#story >> text=The household moved out on').isVisible()),
)
await page.locator('#story').scrollIntoViewIfNeeded()
await shot(page, '12e-audit-pack-story.png')

// Second decision: an override with consent not asked yet, then consent recorded later as a new record
await page.click('nav >> text=Overview')
await page.click('text=Two adults and five children, exam year')
await page.click('button:has-text("Find placements")')
await page.waitForSelector('text=Placement options')
await shot(page, '13-results-large.png')
await page.click('text=Review and record decision')
await page.click('label:has-text("Seven Kings 8")')
await page.selectOption('#reason', 'household_preference')
await page.fill('#reasonText', 'Household asked for Seven Kings: the father works nights nearby and the eldest is settled at a youth club there.')
await page.check('#consent-status-not_asked')
await page.fill('#consent-reason', 'Both parents at the hospital with the youngest; will ask at the evening visit.')
await page.check('#confirm')
expect('overrideShowsApprovalNeeded', await page.locator('#exceptions >> text=Not the recommended option').isVisible())
await page.click('button:has-text("Record decision")')
await page.waitForSelector('#placement')
expect('notAskedCreatesFollowUp', await page.locator('#tasks >> text=Ask an adult in the household for consent').first().isVisible())
expect('overrideAwaitsApproval', await page.locator('header >> text=Awaiting approval').isVisible())
expect('confirmBlockedUntilApproval', await page.isDisabled('#act-confirm_provider'))
expect('officerCannotApprove', await page.locator('#approval >> text=cannot approve an exception').isVisible())
await shot(page, '13b-override-awaiting-approval.png')
await page.click('#update-consent')
expect('consentAsksTheHousehold', await page.locator('legend:has-text("What did the household say?")').isVisible())
expect('consentNeverSaysParent', !/parent/i.test(await page.textContent('#consent form')))
await page.check('#consent-status')
await page.selectOption('#consent-givenBy', 'Adult 2')
expect('consentNamesThePerson', (await page.textContent('#consent-givenBy-named')).includes('consent was given by Adult 2'))
await page.check('#consent-method-phone')
await page.click('button:has-text("Save consent")')
await page.waitForSelector('text=The decision record is unchanged')
expect('consentUpdateIsNewRecord', await page.locator('text=/Record #\\d+: changed by Sam Okafor/').isVisible())
{
  // Legal review 9.3: a draft per recipient; each school sees only its own pupils.
  const drafts = await page.locator('#notice-s213aa textarea').evaluateAll(els => els.map(e => e.value))
  const schools = drafts.filter(t => !/^To: the (children's GP|health visitor)/.test(t)).map(t => t.split('\n')[0].slice(4))
  expect(
    'notificationPerRecipient',
    drafts.length >= 4 && drafts.some(t => t.startsWith("To: the children's GP practice")) && drafts.some(t => t.startsWith('To: the health visitor')),
  )
  expect(
    'eachSchoolOnlyItsOwn',
    drafts.every(t => schools.filter(sc => t.includes(sc)).length <= 1),
  )
  expect(
    'consentLineNamesAdult',
    drafts.every(t => t.includes('With the consent of Adult 2 (an adult in the household)')),
  )
}
await shot(page, '14-decision-consent-updated.png')

// Out-of-hours example: last resort and the six-week clock
await page.click('nav >> text=Overview')
await page.click('text=Pregnant, alone, out of hours')
await page.click('button:has-text("Find placements")')
await page.waitForSelector('text=Placement options')
await shot(page, '15-results-outofhours.png')

// Emergency B&B for a pregnant woman: a reason, a move-on plan with a named owner, then "placed out of hours, approval to follow"
await page.click('text=Review and record decision')
await page.waitForSelector('#six-week')
await page.check('#confirm')
await page.click('button:has-text("Record decision")')
await page.waitForSelector('#error-summary')
expect(
  'sixWeekNeedsPlan',
  (await page.locator('#error-summary >> text=named person who owns the move-on plan').isVisible()) && (await page.locator('#error-summary li').count()) >= 4,
)
await page.selectOption('#emergency-reasonCode', 'out_of_hours')
await page.fill('#emergency-reasonText', 'Excluded by family at 23:40, pregnant, nowhere safe tonight; no self-contained unit free.')
await page.selectOption('#moveon-owner', 'u-ta-2')
await page.fill('#moveon-targetDate', ukToday(28))
await page.selectOption('#moveon-route', 'self_contained_ta')
expect('sharedFamilyNeedsApproval', await page.locator('#exceptions >> text=A family in B&B or shared accommodation').isVisible())
// Placed from yesterday (the night before), moving in today: the six-week limit moves with the real move-in.
await page.fill('#startDate', ukToday(-1))
expect('moveOnLimitSaysProvisional', (await page.textContent('#moveon-targetDate-hint')).includes('provisional until the move-in is recorded'))
await shot(page, '15b-decide-bnb-plan.png')
await page.click('button:has-text("Record decision")')
await page.waitForSelector('#placement')
await page.click('#out-of-hours')
await page.fill('#ooh-reason', 'Pregnant and alone at 23:40; the duty manager did not answer two calls.')
await submitIn(page, 'ooh-form')
await page.waitForSelector('#ooh-banner')
expect('outOfHoursBannerShown', await page.locator('#ooh-banner >> text=A manager must approve or reject by').isVisible())
expect('oohUnblocksConfirmation', !(await page.isDisabled('#act-confirm_provider')))
expect('dayCounterShown', await page.locator('#shared-stay-counter >> text=/\\d+ of 42 days used/').isVisible())
await page.click('#act-confirm_provider')
await page.fill('#pl-contactName', 'Night desk, Oakfield Annex')
await page.fill('#pl-providerReference', 'OA-26-118')
await submitIn(page, 'placement-step')
await sealed(page)
await shot(page, '15c-placement-out-of-hours.png')

// Legal review 4.4: one six-week limit date everywhere. Before the move-in it is provisional, counted from the planned
// start (yesterday); once the household has moved in (today) it is counted from the move-in, on every view.
const limitBefore = ukShort(ukToday(41))
const limitAfter = ukShort(ukToday(42))
const limitRow = () => page.textContent('#deadlines tr:has-text("Move the family out")')
expect('sixWeekProvisionalOnCounter', (await page.textContent('#shared-stay-limit')).includes(`${limitBefore} (provisional: counted from the planned start`))
expect('sixWeekProvisionalInDeadlines', (await limitRow()).includes(limitBefore) && (await limitRow()).includes('provisional'))
await page.click('#act-offer')
await page.check('#pl-method')
await submitIn(page, 'placement-step')
await sealed(page)
await page.click('#act-accept')
await submitIn(page, 'placement-step')
await sealed(page)
await page.click('#act-check_in')
await page.fill('#pl-checkedInOn', ukToday())
await submitIn(page, 'placement-step')
await sealed(page)
const moved = `${limitAfter} (counted from the move-in on ${ukShort(ukToday())})`
expect('sixWeekFromMoveInOnCounter', (await page.textContent('#shared-stay-limit')).includes(moved))
expect('sixWeekFromMoveInInDeadlines', (await limitRow()).includes(limitAfter) && (await limitRow()).includes('counted from the move-in'))
expect('sixWeekLadderFromMoveIn', (await page.textContent('#tasks li[data-task$=":1"][data-task^="bnb-review:"]')).includes(ukShort(ukToday(7))))
await page.locator('#deadlines').scrollIntoViewIfNeeded()
await shot(page, '15e-six-week-from-move-in.png')
await page.click('text=Open the audit pack')
await page.waitForSelector('text=Seal intact')
expect('sixWeekSameInAuditPack', (await page.textContent('body')).includes(`Six-week limit`) && (await page.textContent('body')).includes(moved))

// Completing a task needs evidence
await page.click('#nav-tasks')
await page.waitForSelector('#reminders-mode >> text=Reminders are in this app only')
expect('inAppOnlyNoticeShown', true)
const s213 = page.locator('li[data-task^="s213aa:"]:has-text("HN-26-0350")')
await s213.locator('button[data-action="complete"]').click()
await submitIn(page, 'task-form')
expect('taskNeedsEvidence', await page.locator('#task-form-errors >> text=Say what was done').isVisible())
await page.fill('#task-evidence', 'Emailed the school and the GP practice with the new address; health visitor told by phone.')
await page.fill('#task-reference', 'EMAIL-S213-0350')
await submitIn(page, 'task-form')
await page.waitForSelector('text=/Task done\\. Sealed as record #\\d+/')
await page.click('#tasks-filter-done')
expect('taskCompletedWithEvidence', await page.locator('li[data-task^="s213aa:"]:has-text("EMAIL-S213-0350")').isVisible())
await page.click('#tasks-filter-open')
await shot(page, '15d-tasks-officer.png')

// Legal review 9.5: a household fleeing abuse. The drafts withhold the new address until the officer records a deliberate choice.
await page.click('nav >> text=Overview')
await page.click('text=Wheelchair user and two children, fleeing abuse')
await page.click('button:has-text("Find placements")')
await page.waitForSelector('text=Placement options')
await page.click('text=Review and record decision')
await page.check('#consent-status')
await page.selectOption('#consent-givenBy', 'Adult 1')
await page.check('#consent-method')
await page.check('#confirm')
await page.click('button:has-text("Record decision")')
await page.waitForSelector('#placement')
expect('safeguardingWarningShown', await page.locator('#safeguarding-s213aa >> text=The household has a safeguarding flag').isVisible())
const withheld = await page.locator('#notice-s213aa textarea').evaluateAll(els => els.map(e => e.value))
expect(
  'addressWithheldInEveryDraft',
  withheld.length >= 3 &&
    withheld.every(t => /New address: withheld\. The household has a safeguarding flag/.test(t) && t.includes('To obtain it, contact Sam Okafor')),
)
await page.locator('#notice-s213aa').scrollIntoViewIfNeeded()
await shot(page, '19a-safeguarding-address-withheld.png')
await page.click('#release-s213aa-open')
await page.fill('#release-s213aa-reason', 'The school safeguarding lead needs it; checked with the DA coordinator today.')
await page.click('#notice-s213aa form button[type="submit"]')
await page.waitForSelector('#notice-s213aa >> text=chose to include the address')
const released = await page.locator('#notice-s213aa textarea').evaluateAll(els => els.map(e => e.value))
expect(
  'addressOnlyAfterRecordedChoice',
  released.every(t => /New address: (?!withheld)\S/.test(t)),
)
expect('releaseIsSealed', await page.locator('#history >> text=chose to include the new address').isVisible())
// Legal review 9.2: that placement does not go ahead. No live draft remains, and the deadlines say why they no longer apply.
await page.click('#act-cancel')
await page.fill('#pl-cancelReason', 'The household was offered a refuge place through the domestic abuse service.')
await submitIn(page, 'placement-step')
await sealed(page)
expect(
  'endedPlacementOffersNoDraft',
  (await page.locator('#notices-ended').isVisible()) && (await page.locator('#notice-s213aa textarea, #notice-s208 textarea').count()) === 0,
)
expect('endedPlacementDeadlinesStruck', await page.locator('#deadlines >> text=No longer applies. The placement was cancelled').first().isVisible())
expect(
  'endedPlacementOffersNoConsentChange',
  (await page.locator('#consent-closed >> text=consent can no longer be changed here').isVisible()) &&
    (await page.locator('#consent button:has-text("Record a change to consent")').count()) === 0,
)
await page.locator('#deadlines').scrollIntoViewIfNeeded()
await shot(page, '19b-placement-cancelled-no-notice.png')

// Switch to a manager: the audit log, tamper demo, and a policy screen they cannot publish from
await switchUser(page, 'u-mgr-1')
expect('railShowsManager', (await page.locator('aside :text("Hannah Clarke"):visible').count()) > 0)
expect('approvalsCountShown', /Approvals, \d+ waiting/.test((await page.getAttribute('#nav-approvals', 'aria-label')) ?? ''))
await page.click('#nav-approvals')
await page.waitForSelector('text=Waiting (')
expect('oohWaitsForManager', await page.locator('li[data-approval]:has-text("Placed out of hours: approval to follow")').first().isVisible())
await shot(page, '16a-approvals.png')
const large = page.locator('li[data-approval]:has-text("Seven Kings 8")')
await large.locator('button:has-text("Approve or reject")').click()
await page.check('#ap-outcome')
await page.fill('#ap-reason', 'The work and youth club reasons outweigh the score gap; agreed.')
await submitIn(page, 'approval-form')
await large.waitFor({ state: 'detached' })
expect('managerApproves', await page.locator('section:has-text("Recently decided") li:has-text("HN-26-0291"):has-text("Exception approved")').isVisible())
await page.click('#nav-tasks')
expect('oohApprovalTaskUrgent', await page.locator('li[data-task^="approval:"]:has-text("Placed out of hours")').first().isVisible())
await shot(page, '16b-tasks-manager.png')
await page.click('nav >> text=Audit log')
await page.click('text=Edit record #1 behind the system’s back')
await page.click('section >> button:has-text("Check every seal")')
await page.waitForSelector('text=cannot be relied on')
await shot(page, '16-audit-log-tampered.png')
await page.click('text=Put record #1 back')
await page.click('nav >> text=Placement policy')
await page.waitForSelector('text=Version history')
expect('managerCannotPublish', await page.isDisabled('#publish'))
await shot(page, '17-rules-manager.png')

// Switch to the auditor: reads everything, is refused every write
await switchUser(page, 'u-aud-1')
await page.click('nav >> text=New placement')
expect('auditorCannotSearch', await page.isDisabled('button:has-text("Find placements")'))
expect('auditorToldWhy', await page.locator('text=Your role (Auditor (read only)) cannot run a placement search.').first().isVisible())
await shot(page, '18-auditor-refused.png')
await page.click('nav >> text=Audit log')
expect('auditorCannotTamper', await page.isDisabled('#tamper'))
expect('auditorCannotReset', await page.isDisabled('#reset'))
await page.click('nav >> text=Overview')
await page.click('tbody tr:has-text("HN-26-0350")')
await page.waitForSelector('#placement')
expect('auditorCannotChangeConsent', (await page.locator('#update-consent').count()) === 0)
expect('auditorCannotActOnPlacement', (await page.locator('#act-move_out').count()) === 0)
await page.click('nav >> text=Properties')
await page.waitForSelector('text=Import from a spreadsheet')
await shot(page, '19-properties-auditor.png')
await page.click('nav >> text=Overview')
await shot(page, '20-home-after.png')

// ---------- Schema-1 data from the live demo: migrated, verified, rendered ----------
const fixture = readFileSync(resolve('tests/fixtures/schema1-localstorage.json'), 'utf8')
const { page: old } = await open({ viewport: { width: 1360, height: 900 } }, 'schema1')
await old.addInitScript(raw => {
  if (!localStorage.getItem('placement-engine/v2')) localStorage.setItem('placement-engine/v1', raw)
}, fixture)
await old.goto(url)
await signIn(old, 'u-ta-2')
await old.click('nav >> text=Audit log')
await old.click('section >> button:has-text("Check every seal")')
expect('schema1ChainVerifies', await old.locator('text=All 2 records intact.').isVisible())
await old.click('td >> button.link:has-text("2")')
await old.waitForSelector('text=Seal intact')
expect('schema1ConsentReadsHonestly', await old.locator('text=under the earlier version').first().isVisible())
await shot(old, '21-schema1-audit-pack.png')
await old.click('text=Back to the decision')
await old.waitForSelector('#placement')
expect('schema1ReadsAsExpiredHold', await old.locator('#placement >> text=Recorded before placements were tracked').isVisible())
await shot(old, '22-schema1-decision.png')

// ---------- Phase 3 in the shared demo file: places by postcode, a household import, the subsidy table, exports ----------
const { ctx: p3ctx, page: p3 } = await open({ viewport: { width: 1360, height: 900 } }, 'phase3')
await p3ctx.route('https://api.postcodes.io/**', postcodeRoute)
let travelCalls = 0
await p3ctx.route('**/api/**', route => {
  travelCalls++
  return route.abort()
})
await p3.goto(url)
await signIn(p3, 'u-ta-1')

// A place by postcode: found, unknown, the lookup failing; the form stays usable throughout
await p3.click('text=Parent and three children, needed tonight')
await p3.waitForSelector('text=Find placements')
expect('examplePlacesLabelledSynthetic', await p3.locator('text=Synthetic example place').first().isVisible())
await p3.click('#pc-open')
await p3.fill('#pc-postcode', 'e7 9zz')
await p3.click('#pc-lookup')
await p3.waitForSelector('#pc-message')
expect('unknownPostcodeExplained', /No postcode E7 9ZZ was found/.test(await p3.textContent('#pc-message')))
await p3.fill('#pc-postcode', 'E1 1AB')
await p3.click('#pc-lookup')
await p3.waitForSelector('#pc-message:has-text("not available just now")')
expect('postcodeLookupFailureExplained', true)
await p3.locator('#postcode-panel').screenshot({ path: out('50-postcode-failed.png') })
await p3.fill('#pc-postcode', 'e15 1aa')
await p3.click('#pc-lookup')
await p3.waitForSelector('#pc-found')
await p3.fill('#pc-name', 'Stratford library homework club')
await p3.selectOption('#pc-kind', 'support')
await p3.selectOption('#pc-who', 'c1')
await p3.click('#pc-add')
expect('postcodePlaceAdded', await p3.locator('text=Located from postcode E15 1AA (postcodes.io)').isVisible())
await p3.locator('section:has(h2:has-text("Places that matter"))').screenshot({ path: out('51-postcode-place-added.png') })
await p3.click('button:has-text("Find placements")')
await p3.waitForSelector('text=Placement options')
expect('demoBuildUsesEstimate', (await p3.getAttribute('#journey-source', 'data-outcome')) === 'estimated' && travelCalls === 0)
expect('subsidyIllustrativeBeforeImport', (await p3.getAttribute('#subsidy-status', 'data-status')) === 'illustrative')
await shot(p3, '52-results-demo-estimate.png')
await p3.click('text=Why this property')
await p3.waitForSelector('text=Every check run')
expect('postcodePlaceJourneyShown', await p3.locator('td:has-text("Located from postcode E15 1AA")').first().isVisible())
await p3.click('text=Back to options')

// A household imported from the case system: reported, not searched, fixed on the form, then searched
await p3.click('nav >> text=New placement')
await p3.click('#import-open')
await p3.click('#import-example-wheelchair')
await p3.waitForSelector('#import-report')
expect('importNeverSearches', (await p3.locator('text=Placement options').count()) === 0)
expect('importReportsWhatWasNotUsed', await p3.locator('#import-report >> text=no coordinates (postcode E15 1XX)').isVisible())
expect('importedWheelchairUserBlocked', (await p3.locator('#error-summary li').count()) === 7)
await shot(p3, '53-import-report.png')
await p3.click('button:has-text("Find placements")')
expect('importedSearchRefusedUntilAnswered', (await p3.locator('text=Placement options').count()) === 0)
await answerAll(p3, 'a1', 'yes', { assistance_dog: 'no', equipment_or_carer: 'no' })
await p3.fill('#needFrom', ukToday(2))
expect('importErrorsClearWhenFixed', (await p3.locator('#error-summary').count()) === 0)
await p3.click('button:has-text("Find placements")')
await p3.waitForSelector('text=Placement options')
expect('importedHouseholdSearched', await p3.locator('text=Case HN-26-0561').first().isVisible())
await shot(p3, '54-results-imported.png')

// The head of service loads the official subsidy table: a bad file is refused, a good one checked, compared and published
await switchUser(p3, 'u-hos-1')
await p3.click('nav >> text=Placement policy')
await p3.click('#lha-open')
await p3.fill('#lha-file', lhaCsv + '\nluton,1,2,3,4')
await p3.click('#lha-check')
await p3.waitForSelector('#lha-errors')
expect('subsidyFileChecked', await p3.locator('#lha-errors >> text=luton appears twice').isVisible())
expect('subsidyNeedsCitationAndConfirmation', (await p3.locator('#lha-errors li').count()) >= 4)
await p3.locator('#lha-import').screenshot({ path: out('55-subsidy-import-errors.png') })
await p3.fill('#lha-file', lhaCsv)
await p3.fill('#lha-citation', 'DWP, Local Housing Allowance rates, January 2011 (walkthrough copy)')
await p3.fill('#lha-sourceDate', '2011-01-01')
await p3.check('#lha-confirm')
await p3.click('#lha-check')
await p3.waitForSelector('#lha-preview')
expect('subsidyDiffShown', /9 areas changed, 0 added, 0 removed/.test(await p3.textContent('#lha-diff')))
await p3.fill('#lha-equality', 'Official rates replace illustrative ones; costs only break near-ties, so no group is newly disadvantaged.')
await p3.locator('#lha-import').screenshot({ path: out('56-subsidy-import-preview.png') })
await p3.click('#lha-publish')
await p3.waitForSelector('text=with the official table')
expect('subsidyPublishedAsOfficial', (await p3.getAttribute('#subsidy-status-policy', 'data-status')) === 'official')
await p3.locator('#subsidy-table').screenshot({ path: out('57-subsidy-official.png') })
await p3.click('nav >> text=Overview')
await p3.click('text=Parent and three children, needed tonight')
await p3.fill('#caseRef', 'HN-26-0777')
await p3.click('button:has-text("Find placements")')
await p3.waitForSelector('text=Placement options')
expect('newSearchSaysOfficial', (await p3.getAttribute('#subsidy-status', 'data-status')) === 'official')
expect('costExplanationSaysOfficial', await p3.locator('text=/After housing benefit subsidy \\(official table\\)/').first().isVisible())

// Exports in the demo file: copy only, and each one recorded
await p3.click('nav >> text=Overview')
await p3.click('tbody tr:has-text("HN-26-0412")')
await p3.waitForSelector('#placement')
await p3.click('text=Open the audit pack')
await p3.waitForSelector('text=Seal intact')
expect('demoBuildHasNoDownloads', (await p3.locator('#export-pdf, #export-note-download').count()) === 0)
await p3.click('#export-note-copy')
await p3.waitForSelector('#export-status')
expect('caseNoteExportRecorded', /recorded as #\d+/.test(await p3.textContent('#export-status')))
expect('exportJoinsTheStory', await p3.locator('#story >> text=Exported a case note').isVisible())
await p3.click('nav >> text=Audit log')
await p3.click('#export-csv-copy')
await p3.waitForSelector('#export-csv-status')
expect('csvExportRecorded', /recorded as #\d+/.test(await p3.textContent('#export-csv-status')))
expect('exportsListedInAuditLog', await p3.locator('td >> text=All placements').first().isVisible())
await p3.click('section >> button:has-text("Check every seal")')
expect('chainVerifiesAfterExports', await p3.locator('text=/All \\d+ records intact/').isVisible())
await shot(p3, '58-audit-log-exports.png')

// ---------- The hosted build: journey times through the site's functions, and real downloads ----------
const { ctx: hctx, page: hp } = await open({ viewport: { width: 1360, height: 900 }, acceptDownloads: true }, 'hosted')
await hctx.route('**/api/travel-status', travelStatus(true))
await hctx.route('**/api/travel-matrix', travelMeasured)
await hp.goto(hosted)
await signIn(hp, 'u-ta-1')
await hp.click('text=Parent and three children, needed tonight')
await hp.click('button:has-text("Find placements")')
await hp.waitForSelector('text=Placement options')
expect('travelTimeUsedWhenConfigured', (await hp.getAttribute('#journey-source', 'data-outcome')) === 'measured')
expect('travelTimeProvenanceShown', await hp.locator('#journey-source >> text=Public transport times from TravelTime').isVisible())
await shot(hp, '60-results-traveltime.png')
await hp.click('text=Why this property')
await hp.waitForSelector('text=Every check run')
expect('journeyTaggedTravelTime', await hp.locator('td .chip:has-text("TravelTime")').first().isVisible())
await shot(hp, '61-property-traveltime.png')
await hp.click('text=Back to options')
await hp.click('text=Review and record decision')
await hp.check('#confirm')
await hp.check('#consent-status')
await hp.selectOption('#consent-givenBy', 'Adult 1')
await hp.check('#consent-method')
await hp.click('button:has-text("Record decision")')
await hp.waitForSelector('#placement')
await hp.click('text=Open the audit pack')
await hp.waitForSelector('text=Seal intact')
expect('auditPackSaysTravelTime', await hp.locator('#method-journeys >> text=Public transport times from TravelTime').isVisible())
const download = async (sel, name) => {
  const [d] = await Promise.all([hp.waitForEvent('download'), hp.click(sel)])
  const path = out(`download-${name}`)
  await d.saveAs(path)
  return { name: d.suggestedFilename(), text: readFileSync(path, 'utf8') }
}
const note = await download('#export-note-download', 'case-note.txt')
expect(
  'caseNoteDownloaded',
  /case-note\.txt$/.test(note.name) && note.text.startsWith('PLACEMENT DECISION: CASE HN-26-0317') && note.text.includes('from TravelTime'),
)
const rec = await download('#export-json-download', 'record.json')
expect('recordJsonDownloaded', JSON.parse(rec.text).snapshot.schema === 'placement-decision/2')
const pdfDl = await download('#export-pdf', 'audit.pdf')
expect('pdfDownloaded', pdfDl.name.endsWith('.pdf') && pdfDl.text.startsWith('%PDF'))
await hp.waitForSelector('#story >> text=Exported the audit pack as a PDF')
expect('eachDownloadRecorded', (await hp.locator('#story li:has-text("Exported ")').count()) === 3)
await shot(hp, '62-audit-pack-exports.png')
await hp.click('nav >> text=Audit log')
const csv = await download('#export-csv-download', 'placements.csv')
expect(
  'placementsCsvDownloaded',
  csv.text.split('\n')[0].startsWith('decision_record,case_reference,outcome') && csv.text.includes(',measured,illustrative,yes'),
)

// TravelTime failing: the estimate is used, and the results say why
await hctx.unroute('**/api/travel-matrix')
await hctx.route('**/api/travel-matrix', travelBadKey)
await hp.click('nav >> text=Overview')
await hp.click('text=Single adult on dialysis, working')
await hp.click('button:has-text("Find placements")')
await hp.waitForSelector('text=Placement options')
expect('travelFallbackRecorded', (await hp.getAttribute('#journey-source', 'data-fallback')) === 'bad_key')
expect('travelFallbackShown', await hp.locator('#journey-source >> text=TravelTime did not accept this site’s key').isVisible())
await shot(hp, '63-results-traveltime-failed.png')

// Not switched on (no keys on the server): the estimate, said calmly
const { ctx: nctx, page: np } = await open({ viewport: { width: 1360, height: 900 } }, 'hosted-off')
await nctx.route('**/api/travel-status', travelStatus(false))
await nctx.route('**/api/travel-matrix', route => {
  travelCalls++
  return route.abort()
})
await np.goto(hosted)
await signIn(np, 'u-ta-2')
await np.click('text=Single adult on dialysis, working')
await np.click('button:has-text("Find placements")')
await np.waitForSelector('text=Placement options')
expect('notConfiguredSaysSo', (await np.getAttribute('#journey-source', 'data-fallback')) === 'not_configured' && travelCalls === 0)
await np.locator('#journey-source').screenshot({ path: out('64-journeys-not-switched-on.png') })

// ---------- V3 phase A: planned end, task counts, room quantities, transfers, refusals, cancellations, imports ----------
const { page: v3 } = await open({ viewport: { width: 1360, height: 900 } }, 'v3')
await v3.goto(url)
await signIn(v3, 'u-ta-1')
const openCase = async (pg, ref) => {
  await pg.click('#nav-home')
  await pg.click(`tbody tr:has-text("${ref}")`)
  await pg.waitForSelector('#placement')
}

// A.1 on the seeded placements: a held one waiting for approval, and the family in B&B
await openCase(v3, 'HN-26-0471')
let r1 = await changeEnd(v3, ukToday(90))
expect('heldPlacementShowsChangedEnd', /Planned end changed from .* to /.test(r1.saved ?? '') && r1.planned.includes(ukShort(ukToday(90))))
r1 = await changeEnd(v3, ukToday(60))
expect('heldPlacementShortened', !!r1.saved && r1.planned.includes(ukShort(ukToday(60))))
await v3.click('#extend-stay')
await v3.fill('#ext-reason', 'Checking the same date is refused.')
await submitIn(v3, 'extend-form')
await v3.waitForSelector('#ext-newEnd-error')
expect('sameEndRefusedNextToField', /already the planned end\. Choose a different date/.test(await v3.textContent('#ext-newEnd-error')))
await v3.fill('#ext-newEnd', ukToday(-1))
await v3.waitForSelector('#ext-newEnd-error:has-text("must be after the stay starts")')
await v3.locator('#placement').screenshot({ path: out('90-planned-end-refused.png') })
await v3.click('#extend-form button:has-text("Cancel")')
await openCase(v3, 'HN-26-0412')
await v3.click('#extend-stay')
await v3.fill('#ext-newEnd', ukToday(40))
await v3.waitForSelector('#extend-form >> text=past the six-week limit')
expect('sixWeekWarningBeforeSaving', true)
await v3.locator('#placement').screenshot({ path: out('91-planned-end-six-week-warning.png') })
await v3.fill('#ext-newEnd', ukToday(-2))
await v3.fill('#ext-reason', 'They told us they left last week.')
await submitIn(v3, 'extend-form')
await v3.waitForSelector('#ext-newEnd-error')
expect('pastEndRefusedSaysWhatToDo', /record the move-out instead/.test(await v3.textContent('#ext-newEnd-error')))
await v3.click('#extend-form button:has-text("Cancel")')
expect('seededBnbShowsRoom', await v3.locator('#planned-stay >> text=Room 3').isVisible())
expect('findMoveOnSeededBnb', await v3.locator('#find-move').isVisible())
await shot(v3, '92-bnb-find-a-move.png')

// Room quantities: Atlas Lodge has three rooms; the seeded family has one
await v3.click('#nav-properties')
const atlasCell = v3.locator('[data-occupancy="P04"]')
expect('multiRoomPartlyTaken', /2 of 3 rooms free today/.test(await atlasCell.textContent()))
const placeAtAtlas = async ref => {
  await v3.click('#nav-home')
  await v3.click('text=Single adult on dialysis, working')
  await v3.fill('#caseRef', ref)
  await v3.fill('#needFrom', ukToday(0))
  await v3.click('button:has-text("Find placements")')
  await v3.waitForSelector('text=Placement options')
  await v3.click('text=Review and record decision')
  await v3.click('label:has-text("Atlas Lodge, family rooms")')
  if (await v3.locator('#reason').count()) {
    await v3.selectOption('#reason', 'household_preference')
    await v3.fill('#reasonText', 'He asked for Atlas Lodge: his sister lives on the same road and drives him to dialysis.')
  }
  await v3.check('#confirm')
  await v3.click('button:has-text("Record decision")')
  await v3.waitForSelector('#placement')
}
await placeAtAtlas('HN-26-0601')
await placeAtAtlas('HN-26-0602')
await v3.click('#nav-properties')
expect('multiRoomFull', /0 of 3 rooms free today/.test(await atlasCell.textContent()))
await atlasCell.scrollIntoViewIfNeeded()
await shot(v3, '93-properties-rooms-full.png')
await v3.click('#nav-home')
await v3.click('text=Single adult on dialysis, working')
await v3.fill('#caseRef', 'HN-26-0603')
await v3.fill('#needFrom', ukToday(0))
await v3.click('button:has-text("Find placements")')
await v3.waitForSelector('text=Placement options')
await v3.click('text=Show every ruled-out property and why')
const fullMsg = v3.locator('text=/All 3 rooms are taken from/').first()
expect('fullPropertyRuledOutWithCount', await fullMsg.isVisible())
expect('fullMessageSaysNothingAboutOthers', !/HN-26-060[12]/.test(await fullMsg.textContent()))
await fullMsg.scrollIntoViewIfNeeded()
await v3.locator('section.panel:has(h2:has-text("Ruled out by the checks"))').screenshot({ path: out('94-rooms-full-ruled-out.png') })

// A cancellation frees a room at once, and closes the placement's tasks with a note
await openCase(v3, 'HN-26-0601')
await v3.click('#act-cancel')
await v3.fill('#pl-cancelReason', 'Provider rang: the room has a leak.')
await submitIn(v3, 'placement-step')
await v3.waitForSelector('#placement >> text=Provider rang: the room has a leak.')
expect('cancelledPlacementCannotBeActedOn', (await v3.locator('#act-confirm_provider, #extend-stay').count()) === 0)
expect('cancelledTasksClosedWithNote', await v3.locator('#tasks >> text=/Nothing left to approve: the placement was cancelled/').first().isVisible())
await shot(v3, '95-placement-cancelled.png')
await v3.click('#nav-properties')
expect('cancellationFreesRoom', /1 of 3 rooms free today/.test(await atlasCell.textContent()))

// Property import while two of Atlas Lodge's rooms are taken: errors with row numbers, a refused shrink, then a good file
await switchUser(v3, 'u-sup-1')
await v3.click('#nav-properties')
const HEAD = 'id,label,lat,lng,district,brma,bedrooms,nightly,available_from,units'
await v3.fill(
  '#csv',
  [
    HEAD,
    'X1,Test flat,51.55,0.02,Demo Borough,Inner East London,two,90,2026-11-01,1',
    'X2,Test rooms,51.55,0.02,Demo Borough,Inner East London,1,60,2026-11-01,0',
  ].join('\n'),
)
await v3.click('button:has-text("Import")')
await v3.waitForSelector('#import-errors')
expect(
  'importErrorsHaveRowNumbers',
  /Row 2 \(X1\): bedrooms/.test(await v3.textContent('#import-errors')) && /Row 3 \(X2\): units/.test(await v3.textContent('#import-errors')),
)
await v3.locator('#import-result').screenshot({ path: out('102-import-errors.png') })
await v3.fill('#csv', [HEAD, 'P04,Atlas Lodge,51.544,0.012,Demo Borough,Inner East London,2,85,2026-09-01,1'].join('\n'))
await v3.click('button:has-text("Import")')
await v3.waitForSelector('#import-errors')
expect(
  'importShrinkRefused',
  /the file gives 1 room, but 2 rooms are held, booked or lived in on .* Keep at least 2/.test(await v3.textContent('#import-errors')),
)
await v3.locator('#import-result').screenshot({ path: out('103-import-shrink-refused.png') })
await v3.fill('#csv', [HEAD, 'X9,Riverside studios,51.55,0.02,Demo Borough,Inner East London,1,70,2026-11-01,4'].join('\n'))
await v3.click('button:has-text("Import")')
await v3.waitForSelector('#import-result >> text=Imported: 1 added')
expect('goodImportAddsUnits', /4 of 4 units free today/.test(await v3.locator('[data-occupancy="X9"]').textContent()))
await switchUser(v3, 'u-ta-1')

// A refused offer, then a new search linked to it
await v3.click('#nav-home')
await v3.click('text=Single adult on dialysis, working')
await v3.fill('#caseRef', 'HN-26-0604')
await v3.fill('#needFrom', ukToday(0))
await v3.click('button:has-text("Find placements")')
await v3.waitForSelector('text=Placement options')
await v3.click('text=Review and record decision')
await v3.check('#confirm')
await v3.click('button:has-text("Record decision")')
await v3.waitForSelector('#placement')
if (await v3.isDisabled('#act-confirm_provider')) {
  await v3.click('#out-of-hours')
  await v3.fill('#ooh-reason', 'He is at the desk with nowhere to sleep tonight; no manager free.')
  await submitIn(v3, 'ooh-form')
  await v3.waitForSelector('#ooh-banner')
}
await v3.click('#act-confirm_provider')
await v3.fill('#pl-contactName', 'Mo Patel, Northside')
await v3.fill('#pl-providerReference', 'NL-0604')
await submitIn(v3, 'placement-step')
await sealed(v3)
await v3.click('#act-offer')
await v3.check('#pl-method-phone')
await submitIn(v3, 'placement-step')
await sealed(v3)
await v3.click('#act-refuse')
await v3.fill('#pl-householdReason', 'Two buses from the dialysis unit; he cannot do that three times a week.')
await submitIn(v3, 'placement-step')
await sealed(v3)
expect('refusalGoesToManager', await v3.locator('#tasks >> text=Review the household’s refusal').isVisible())
expect('searchAgainOffered', await v3.locator('#search-again').isVisible())
await shot(v3, '96-refused-search-again.png')
await v3.click('#search-again')
await v3.waitForSelector('#link')
expect('linkedSearchKeepsCase', (await v3.inputValue('#caseRef')) === 'HN-26-0604' && (await v3.getAttribute('#caseRef', 'readonly')) !== null)
await v3.click('button:has-text("Find placements")')
await v3.waitForSelector('text=Placement options')
expect('linkedResultsSayAfterRefusal', await v3.locator('#link >> text=After the refused offer').isVisible())
await v3.click('text=Review and record decision')
await v3.check('#confirm')
await v3.click('button:has-text("Record decision")')
await v3.waitForSelector('#placement')
expect('decisionRecordsTheRefusalLink', await v3.locator('#link >> text=After the refused offer').isVisible())

// A full transfer out of the seeded B&B placement
await openCase(v3, 'HN-26-0412')
await v3.click('#find-move')
await v3.waitForSelector('#link')
expect('moveFormLinked', await v3.locator('#link >> text=A move for the household now at Atlas Lodge, family rooms').isVisible())
expect('moveNotFlaggedAsDuplicate', (await v3.locator('text=/already has a placement recorded/').count()) === 0)
await shot(v3, '97-find-a-move-form.png')
// The self-contained flats on the books are free from tomorrow: the officer sets the date and searches.
await v3.fill('#needFrom', ukToday(1))
await v3.click('button:has-text("Find placements")')
await v3.waitForSelector('text=Placement options')
const moveTo = await v3.locator('text=/is recommended\\./').first().textContent()
await v3.click('text=Review and record decision')
await v3.check('#confirm')
await v3.click('button:has-text("Record decision")')
await v3.waitForSelector('#placement')
expect('moveDecisionLinked', await v3.locator('#link >> text=A move for the household now at Atlas Lodge').isVisible())
if (await v3.isDisabled('#act-confirm_provider')) {
  await v3.click('#out-of-hours')
  await v3.fill('#ooh-reason', 'Six-week limit is close; the manager is on leave until Monday.')
  await submitIn(v3, 'ooh-form')
  await v3.waitForSelector('#ooh-banner')
}
await v3.click('#act-confirm_provider')
await v3.fill('#pl-contactName', 'Leasing team')
await v3.fill('#pl-providerReference', 'PSL-0412')
await submitIn(v3, 'placement-step')
await sealed(v3)
await v3.click('#act-offer')
await v3.check('#pl-method-phone')
await submitIn(v3, 'placement-step')
await sealed(v3)
await v3.click('#act-accept')
await submitIn(v3, 'placement-step')
await sealed(v3)
await v3.click('#act-check_in')
expect('moveInSaysItClosesTheOld', await v3.locator('#placement-step >> text=also closes the placement at Atlas Lodge').isVisible())
await submitIn(v3, 'placement-step')
await sealed(v3)
await shot(v3, '98-transfer-moved-in.png')
await v3.click('#link button:has-text("decision #")')
await v3.waitForSelector('#move-panel')
expect('oldPlacementClosedByTransfer', /Moved to .* on /.test(await v3.textContent('#move-panel')))
expect('moveOnPlanCompleted', await v3.locator('#shared >> text=Move-on plan completed').isVisible())
expect('sixWeekCountStopped', await v3.locator('#shared-stay-counter >> text=/moved out/').isVisible())
await shot(v3, '99-transfer-old-closed.png')
await v3.click('text=Open the audit pack')
await v3.waitForSelector('#linked-story')
expect('auditPackTellsTransferAsOneStory', (await v3.locator('#linked-story >> text=a transfer, recorded with the move-in there').count()) === 1)
await v3.locator('#linked-story').scrollIntoViewIfNeeded()
await shot(v3, '100-audit-pack-transfer.png')
void moveTo

// Task counts agree across the menu, the overview and the Tasks screen, for the manager
await switchUser(v3, 'u-mgr-1')
const rail = (await v3.getAttribute('#nav-tasks', 'aria-label')) ?? ''
const [, railOpen, railOverdue] = rail.match(/(\d+) open(?:, (\d+) overdue)?/) ?? []
await v3.click('#nav-home')
const homeOpen = await v3.locator('.stat:has-text("My open tasks") .stat-value').textContent()
const homeSub = await v3.locator('.stat:has-text("My open tasks")').textContent()
await v3.click('#nav-tasks')
const tile = async k => Number(await v3.locator(`#task-count-${k} .stat-value`).textContent())
const counts = { open: await tile('open'), overdue: await tile('overdue'), escalated: await tile('escalated') }
expect(
  'taskCountsAgreeAcrossScreens',
  Number(railOpen) === counts.open &&
    Number(railOverdue ?? 0) === counts.overdue &&
    Number(homeOpen) === counts.open &&
    homeSub.includes(`${counts.overdue} overdue`),
)
expect('escalatedCountedAsOverdue', counts.escalated > 0 && counts.overdue >= counts.escalated)
await v3.click('#tasks-filter-late')
expect('overdueFilterMatchesCount', (await v3.locator('[data-task]').count()) === counts.overdue)
await v3.click('#tasks-filter-open')
await shot(v3, '101-tasks-counts.png')

await v3.click('#nav-audit')
await v3.click('section >> button:has-text("Check every seal")')
expect('v3ChainVerifies', await v3.locator('text=/All \\d+ records intact/').isVisible())

// ---------- Dark mode ----------
const { page: dp } = await open({ viewport: { width: 1360, height: 900 }, colorScheme: 'dark' }, 'dark')
await dp.goto(url)
await shot(dp, '30-sign-in-dark.png')
await signIn(dp, 'u-ta-2')
await dp.click('text=Wheelchair user and two children, fleeing abuse')
await dp.waitForSelector('#access-panel-a1')
await shot(dp, '31-form-access-dark.png')
await dp.click('button:has-text("Find placements")')
await dp.waitForSelector('text=Placement options')
await shot(dp, '32-results-dark.png')
await dp.click('text=Review and record decision')
await dp.check('#confirm')
await dp.click('button:has-text("Record decision")')
await dp.waitForSelector('#error-summary')
await shot(dp, '33-decide-errors-dark.png')
await dp.click('nav >> text=New placement')
await dp.click('button:has-text("Find placements")')
await dp.waitForSelector('#error-summary')
await shot(dp, '34-form-errors-dark.png')
await switchUser(dp, 'u-mgr-1')
await dp.click('#nav-approvals')
await dp.waitForSelector('text=Waiting (')
await dp.locator('li[data-approval] button:has-text("Approve or reject")').first().click()
await shot(dp, '35-approvals-dark.png')
await dp.click('#nav-tasks')
await shot(dp, '36-tasks-dark.png')
await dp.click('nav >> text=Overview')
await dp.click('tbody tr:has-text("HN-26-0412")')
await dp.waitForSelector('#shared-stay-counter')
await shot(dp, '37-placement-bnb-dark.png')
await dp.click('nav >> text=Overview')
await dp.click('tbody tr:has-text("HN-26-0350")')
await dp.waitForSelector('#notice-s213aa')
await dp.locator('#notice-s213aa').scrollIntoViewIfNeeded()
await shot(dp, '37b-notices-dark.png')
await dp.click('#nav-properties')
await shot(dp, '38-properties-dark.png')
await dp.click('#nav-home')
await dp.click('tbody tr:has-text("HN-26-0412")')
await dp.waitForSelector('#find-move')
await dp.click('#extend-stay')
await dp.fill('#ext-newEnd', ukToday(40))
await dp.waitForSelector('#extend-form >> text=past the six-week limit')
await dp.locator('#placement').screenshot({ path: out('104-placement-move-extend-dark.png') })
await dp.click('#extend-form button:has-text("Cancel")')
await dp.click('#find-move')
await dp.waitForSelector('#link')
await shot(dp, '105-find-a-move-dark.png')

// ---------- Phone ----------
const { page: pp } = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }, 'phone')
let overflow = 0
const measureOn = async page => {
  overflow = Math.max(overflow, await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
}
const measure = () => measureOn(pp)
await pp.goto(url)
await measure()
await shot(pp, '40-sign-in-phone.png')
await signIn(pp, 'u-ooh-1')
await measure()
await pp.click('nav >> text=New placement')
await pp.click('button:has-text("Find placements")')
await pp.waitForSelector('#error-summary')
await measure()
await shot(pp, '41-form-errors-phone.png')
await pp.click('nav >> text=Overview')
await pp.click('text=Wheelchair user and two children, fleeing abuse')
await pp.waitForSelector('#access-panel-a1')
await measure()
await pp.locator('#access-needs').screenshot({ path: out('42-access-panel-phone.png') })
await pp.click('nav >> text=Overview')
await pp.click('text=Parent and three children, needed tonight')
await pp.click('button:has-text("Find placements")')
await pp.waitForSelector('text=Placement options')
await measure()
await shot(pp, '43-results-phone.png')
await pp.click('text=Review and record decision')
await pp.check('#confirm')
await pp.check('#consent-status-refused')
await pp.click('button:has-text("Record decision")')
await pp.waitForSelector('#error-summary')
await measure()
await shot(pp, '44-decide-consent-phone.png')
await pp.selectOption('#consent-givenBy', 'Adult 1')
await pp.check('#consent-method')
await pp.click('button:has-text("Record decision")')
await pp.waitForSelector('#placement')
expect('refusedSuppressesNotice', await pp.locator('text=so no notification is drafted').isVisible())
await measure()
await shot(pp, '45-decision-phone.png')
await pp.click('#act-confirm_provider')
await measure()
await shot(pp, '45b-placement-step-phone.png')
await pp.click('text=Open the audit pack')
await pp.waitForSelector('text=Seal intact')
await measure()
await shot(pp, '46-audit-pack-phone.png')
await switchUser(pp, 'u-mgr-1')
await pp.click('#nav-tasks')
await pp.waitForSelector('text=Reminders are in this app only')
await measure()
await pp.locator('[data-task] button[data-action="complete"]').first().click()
await pp.waitForSelector('#task-form')
await measure()
await shot(pp, '47-tasks-phone.png')
await pp.click('#nav-home')
await pp.click('tbody tr:has-text("HN-26-0412")')
await pp.waitForSelector('#shared-stay-counter')
await measure()
await shot(pp, '48-placement-bnb-phone.png')
await pp.click('#nav-home')
await pp.click('tbody tr:has-text("HN-26-0350")')
await pp.waitForSelector('#notice-s213aa')
await measure()
await shot(pp, '48b-notices-phone.png')
await pp.click('#nav-approvals')
await pp.waitForSelector('text=Waiting (')
await pp.locator('li[data-approval] button:has-text("Approve or reject")').first().click()
await measure()
await shot(pp, '49-approvals-phone.png')
await pp.click('#nav-properties')
await measure()
await shot(pp, '106-properties-phone.png')
await pp.click('#nav-home')
await pp.click('tbody tr:has-text("HN-26-0412")')
await pp.waitForSelector('#find-move')
await pp.click('#extend-stay')
await pp.fill('#ext-newEnd', ukToday(40))
await pp.waitForSelector('#extend-form >> text=past the six-week limit')
await measure()
await pp.locator('#placement').screenshot({ path: out('107-placement-move-extend-phone.png') })
await pp.click('#extend-form button:has-text("Cancel")')
await pp.click('#find-move')
await pp.waitForSelector('#link')
await measure()
await shot(pp, '108-find-a-move-phone.png')
await pp.click('#nav-tasks')
await measure()
await pp.locator('.panel:has(#task-count-open)').screenshot({ path: out('109-task-counts-phone.png') })

// Phase 3 on a phone, in the hosted build: journey source, a place by postcode, an import, the subsidy table, exports
const { ctx: phctx, page: ph } = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, acceptDownloads: true }, 'phone-hosted')
await phctx.route('**/api/travel-status', travelStatus(true))
await phctx.route('**/api/travel-matrix', travelMeasured)
await phctx.route('https://api.postcodes.io/**', postcodeRoute)
await ph.goto(hosted)
await signIn(ph, 'u-ooh-1')
await ph.click('text=Parent and three children, needed tonight')
await ph.click('#pc-open')
await ph.fill('#pc-postcode', 'E1 1AB')
await ph.click('#pc-lookup')
await ph.waitForSelector('#pc-message')
await ph.fill('#pc-postcode', 'E15 1AA')
await ph.click('#pc-lookup')
await ph.waitForSelector('#pc-found')
await measureOn(ph)
await ph.locator('#postcode-panel').screenshot({ path: out('70-postcode-phone.png') })
await ph.fill('#pc-name', 'Homework club')
await ph.selectOption('#pc-who', 'c1')
await ph.click('#pc-add')
await ph.click('button:has-text("Find placements")')
await ph.waitForSelector('text=Placement options')
await measureOn(ph)
await shot(ph, '71-results-traveltime-phone.png')
await ph.click('text=Review and record decision')
await ph.check('#confirm')
await ph.check('#consent-status')
await ph.selectOption('#consent-givenBy', 'Adult 1')
await ph.check('#consent-method')
await ph.click('button:has-text("Record decision")')
await ph.waitForSelector('#placement')
await ph.click('text=Open the audit pack')
await ph.waitForSelector('text=Seal intact')
await ph.click('#export-note-copy')
await ph.waitForSelector('#export-status')
await measureOn(ph)
await shot(ph, '72-audit-pack-exports-phone.png')
await ph.click('nav >> text=New placement')
await ph.click('#import-open')
await ph.click('#import-example-wheelchair')
await ph.waitForSelector('#import-report')
await measureOn(ph)
await shot(ph, '73-import-phone.png')
await switchUser(ph, 'u-hos-1')
await ph.click('nav >> text=Placement policy')
await ph.click('#lha-open')
await ph.fill('#lha-file', lhaCsv)
await ph.fill('#lha-citation', 'DWP, Local Housing Allowance rates, January 2011 (walkthrough copy)')
await ph.fill('#lha-sourceDate', '2011-01-01')
await ph.check('#lha-confirm')
await ph.click('#lha-check')
await ph.waitForSelector('#lha-preview')
await measureOn(ph)
await ph.locator('#subsidy-table').screenshot({ path: out('74-subsidy-preview-phone.png') })
await ph.click('nav >> text=Audit log')
await measureOn(ph)

// Phase 3 in dark mode
const { ctx: dkctx, page: dk } = await open({ viewport: { width: 1360, height: 900 }, colorScheme: 'dark' }, 'dark-hosted')
await dkctx.route('**/api/travel-status', travelStatus(true))
await dkctx.route('**/api/travel-matrix', travelBadKey)
await dkctx.route('https://api.postcodes.io/**', postcodeRoute)
await dk.goto(hosted)
await signIn(dk, 'u-ta-2')
await dk.click('text=Wheelchair user and two children, fleeing abuse')
await dk.click('#pc-open')
await dk.fill('#pc-postcode', 'E7 9ZZ')
await dk.click('#pc-lookup')
await dk.waitForSelector('#pc-message')
await dk.locator('section:has(h2:has-text("Places that matter"))').screenshot({ path: out('80-postcode-dark.png') })
await dk.click('button:has-text("Find placements")')
await dk.waitForSelector('text=Placement options')
await shot(dk, '81-results-fallback-dark.png')
await dk.click('nav >> text=New placement')
await dk.click('#import-open')
await dk.locator('#import-panel').screenshot({ path: out('82-import-panel-dark.png') })
await dk.click('#import-example-family')
await dk.waitForSelector('#import-report')
await shot(dk, '83-import-dark.png')
await switchUser(dk, 'u-hos-1')
await dk.click('nav >> text=Placement policy')
await dk.click('#lha-open')
await dk.fill('#lha-file', lhaCsv)
await dk.fill('#lha-citation', 'DWP, Local Housing Allowance rates, January 2011 (walkthrough copy)')
await dk.fill('#lha-sourceDate', '2011-01-01')
await dk.check('#lha-confirm')
await dk.click('#lha-check')
await dk.waitForSelector('#lha-preview')
await dk.locator('#subsidy-table').screenshot({ path: out('84-subsidy-preview-dark.png') })
await dk.click('nav >> text=Audit log')
await dk.click('#export-csv-copy')
await dk.waitForSelector('#export-csv-status')
await dk.locator('#export-placements').screenshot({ path: out('85-export-dark.png') })

// ---------- Keyboard only (D.2) ----------
// The main journey with the keyboard alone: sign in, a new placement with its errors corrected, decide, a placement step,
// complete a task. Every Tab stop must show where focus is; focus is never dropped after an action.
const kb = { stops: 0, invisible: [], lost: [] }
{
  const { page: k } = await open({ viewport: { width: 1360, height: 900 } }, 'keyboard')
  await k.goto(url)
  await k.waitForSelector('text=Demo sign-in, not security')
  await tabTo(k, '#signin-u-ta-1', kb)
  await k.keyboard.press('Enter')
  await k.waitForSelector('nav[aria-label="Main"]')
  await tabTo(k, '#skip-to-main', kb)
  await k.keyboard.press('Enter')
  expect('keyboardSkipToPage', await k.evaluate(() => document.activeElement?.tagName === 'H1'))
  await tabTo(k, '#nav-new', kb, { back: true })
  await k.keyboard.press('Enter')
  await k.waitForSelector('#caseRef')
  expect('screenNamesTheTab', (await k.title()) === 'Household needs · Placement Engine')
  await tabTo(k, 'button[type="submit"]', kb)
  await k.keyboard.press('Enter')
  await k.waitForSelector('#error-summary')
  expect('keyboardErrorSummaryFocused', (await focusedId(k)) === 'error-summary')
  await tabTo(k, '#error-summary a[href="#caseRef"]', kb)
  await k.keyboard.press('Enter')
  expect('keyboardSummaryLinkMovesFocus', (await focusedId(k)) === 'caseRef')
  await k.keyboard.type('HN-26-0950')
  await tabTo(k, '#age-a1', kb)
  await k.keyboard.type('41')
  await tabTo(k, 'button[type="submit"]', kb)
  await k.keyboard.press('Enter')
  await k.waitForSelector('text=Placement options')
  await focusKept(k, kb, 'the search')
  await tabTo(k, 'button:has-text("Review and record decision")', kb)
  await k.keyboard.press('Enter')
  await k.waitForSelector('text=Record the placement decision')
  await focusKept(k, kb, 'opening the decision')
  // Consent is asked only where the placement needs it (it does not for this household); answered by keyboard if shown.
  if (await k.locator('#consent-status').count()) {
    await tabTo(k, '#consent-status', kb)
    await k.keyboard.press('Space')
    await tabTo(k, '#consent-givenBy', kb)
    await k.keyboard.press('ArrowDown')
    await tabTo(k, '#consent-method', kb)
    await k.keyboard.press('Space')
  }
  await tabTo(k, '#confirm', kb)
  await k.keyboard.press('Space')
  await tabTo(k, 'button[type="submit"]:has-text("Record decision")', kb)
  await k.keyboard.press('Enter')
  await k.waitForSelector('#placement')
  expect('keyboardDecisionRecorded', await k.locator('#placement li[aria-current="step"]:has-text("Held")').isVisible())
  await focusKept(k, kb, 'recording the decision')
  await tabTo(k, '#act-confirm_provider', kb)
  await k.keyboard.press('Enter')
  await tabTo(k, '#pl-contactName', kb)
  await k.keyboard.type('Mo Patel, Northside Lettings')
  await tabTo(k, '#pl-providerReference', kb)
  await k.keyboard.type('NL-KB-01')
  await tabTo(k, '#placement-step button[type="submit"]', kb)
  await k.keyboard.press('Enter')
  await k.waitForSelector('#placement li[aria-current="step"]:has-text("Provider confirmed")')
  expect('keyboardPlacementStep', true)
  await focusKept(k, kb, 'the placement step')
  await tabTo(k, '#nav-tasks', kb, { back: true })
  await k.keyboard.press('Enter')
  await k.waitForSelector('[data-task] button[data-action="complete"]')
  await tabTo(k, '[data-task] button[data-action="complete"]', kb)
  await k.keyboard.press('Enter')
  await tabTo(k, '#task-evidence', kb)
  await k.keyboard.type('Done by keyboard: checked with the provider by phone.')
  await tabTo(k, '#task-reference', kb)
  await k.keyboard.type('KB-1')
  await tabTo(k, '#task-form button[type="submit"]', kb)
  await k.keyboard.press('Enter')
  await k.waitForSelector('text=/Task done\\. Sealed as record #\\d+/')
  expect('keyboardTaskCompleted', true)
  await focusKept(k, kb, 'completing the task')
  expect('keyboardFocusAlwaysVisible', kb.invisible.length === 0)
  expect('keyboardFocusNeverLost', kb.lost.length === 0)
}

// ---------- Reflow (D.2): 320 CSS pixels wide (WCAG 1.4.10), and a desktop window at 200% zoom ----------
// 200% zoom of a 1280 × 800 window is a 640 × 400 CSS-pixel page: the same layout, emulated with deviceScaleFactor 2.
const reflow = {}
for (const [name, opts] of [
  ['320px', { viewport: { width: 320, height: 640 } }],
  ['zoom200', { viewport: { width: 640, height: 400 }, deviceScaleFactor: 2 }],
]) {
  const { page: r } = await open(opts, `reflow-${name}`)
  const widest = []
  const at = async label => widest.push([label, await r.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)])
  await r.goto(url)
  await at('sign-in')
  await signIn(r, 'u-ta-1')
  await at('overview')
  await r.click('nav >> text=New placement')
  await r.click('button:has-text("Find placements")')
  await r.waitForSelector('#error-summary')
  await at('form with errors')
  await r.click('nav >> text=Overview')
  await r.click('text=Parent and three children, needed tonight')
  await r.click('button:has-text("Find placements")')
  await r.waitForSelector('text=Placement options')
  await at('results')
  await r.click('text=Review and record decision')
  await r.waitForSelector('text=Record the placement decision')
  await at('decide')
  await r.click('nav >> text=Tasks')
  await at('tasks')
  await r.click('nav >> text=Audit log')
  await at('audit log')
  await shot(r, `90-reflow-${name}.png`)
  reflow[name] = widest.filter(([, w]) => w > 0)
  expect(`reflowNoSidewaysScroll${name}`, reflow[name].length === 0)
}

await browser.close()
server.close()
const failed = Object.entries(checks)
  .filter(([, ok]) => !ok)
  .map(([k]) => k)
console.log(
  JSON.stringify(
    {
      horizontalOverflowPx: overflow,
      errors,
      cspViolations,
      accessibility: axeSummary(axeFound),
      reflow,
      keyboard: { tabStops: kb.stops, focusNotVisible: [...new Set(kb.invisible)], focusLost: kb.lost },
      simulatedNetworkFailures: simulatedFailures.length,
      checksPassed: Object.keys(checks).length - failed.length,
      checksFailed: failed,
    },
    null,
    2,
  ),
)
if (failed.length || cspViolations.length || axeSummary(axeFound).serious.length) process.exitCode = 1
