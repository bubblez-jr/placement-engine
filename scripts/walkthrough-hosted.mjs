// The hosted build end to end, against the local hosted stack
// (scripts/lib/local-hosted.mjs: real Postgres and migrations, the API bundle
// Vercel runs, a stand-in for Supabase Auth's HTTP endpoints). Drives several
// browser sessions at once:
//   - two officers of one council sign in with a password and an authenticator code;
//   - both prepare a decision on the same last free room and press Record at
//     the same moment: one is sealed, the other sees the plain "taken" message
//     and searches again;
//   - each sees the other's changes without reloading;
//   - an administrator invites someone, the invitation link is used to set a
//     password and set up the authenticator, and an officer is switched off;
//   - an officer of a second council sees none of the first council's data;
//   - a council's records arriving in several pages behind a loading state
//     (the page budget is lowered to 250 KB for this run, so a short history pages);
//   - an idle session signs itself out.
// Screenshots (light, dark, phone) go to screenshots/hosted/. Prints a JSON
// summary like the demo walkthrough and exits non-zero if a check fails.
//   npm run walkthrough:hosted          (needs `npm run build:server` to be current)
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { totp } from './lib/auth-standin.mjs'
import { startLocalHosted } from './lib/local-hosted.mjs'
import { watchCsp } from './lib/site-headers.mjs'
import { axeCheck, axeSummary } from './lib/axe.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

const out = p => resolve('screenshots/hosted', p)
mkdirSync(resolve('screenshots/hosted'), { recursive: true })
const errors = []
const cspViolations = []
const axeFound = []
const expectedFailures = []
const checks = {}
const expect = (name, ok) => {
  checks[name] = !!ok
}
let overflow = 0

// Diagnostics, written to screenshots/hosted/failure-*.{png,json} if the walkthrough stops.
const pages = []
const consoleLog = []
const t0 = Date.now()
const stack = await startLocalHosted({ idleMinutes: 5, pageBytes: 250_000, log: m => console.error(`[stack] ${m}`) })
const browser = await chromium.launch()
// The hosted build the stack just made holds no server setting by name, and none of the stack's secret values.
const bundleCheck = spawnSync(process.execPath, ['scripts/check-bundles.mjs', '--hosted', 'dist-hosted-local'], {
  encoding: 'utf8',
  env: { ...process.env, CHECK_SECRET_VALUES: 'local-service-key,api-local,owner-local,local-cron-secret,re_local_test_key' },
})
expect('hostedBundleHasNoServerSecrets', bundleCheck.status === 0)
try {
  // Two councils, with the synthetic inventory. Atlas Lodge's three rooms become one, so the race is for the last room.
  const A = await stack.council('Demo Borough Council (pilot, synthetic data)')
  const B = await stack.council('Second Borough Council (synthetic data)')
  await stack.owner.query(`update placement.properties set body = (body::jsonb - 'units')::json where council_id = $1`, [A])
  const pw = 'correct horse battery staple'
  const o1 = await stack.person(A, { email: 'sam@demo-borough.example', password: pw, name: 'Sam Okafor', role: 'ta_officer', team: 'Placements' })
  const o2 = await stack.person(A, { email: 'priya@demo-borough.example', password: pw, name: 'Priya Raman', role: 'ta_officer', team: 'Placements' })
  const adm = await stack.person(A, { email: 'alex@demo-borough.example', password: pw, name: 'Alex Kim', role: 'admin', team: 'Digital' })
  // A third officer, the one the administrator switches off. Not one of the two who race: either of them may win,
  // and the winner is used again later, so switching off a racer made the run depend on who won.
  const o3 = await stack.person(A, { email: 'dana@demo-borough.example', password: pw, name: 'Dana Third', role: 'ta_officer', team: 'Placements' })
  const ob = await stack.person(B, { email: 'jo@second-borough.example', password: pw, name: 'Jo Second', role: 'ta_officer', team: 'Placements' })

  async function open(name, options = {}) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...options })
    const page = await ctx.newPage()
    await watchCsp(page, cspViolations, name)
    pages.push({ name, page })
    page.on('console', m => {
      consoleLog.push({ at: Date.now(), page: name, type: m.type(), text: m.text().slice(0, 300) })
      if (m.type() !== 'error') return
      // Refusals the walkthrough provokes on purpose (the lost race, a switched-off officer) are logged by the browser as failed requests.
      if (m.text().startsWith('Failed to load resource') && /\/api\/v1|\/auth\/v1/.test(m.location()?.url ?? ''))
        return expectedFailures.push(`[${name}] ${m.text()}`)
      errors.push(`[${name}] ${m.text()}`)
    })
    page.on('pageerror', e => errors.push(`[${name}] ${String(e)}`))
    await page.goto(stack.base)
    return { ctx, page }
  }
  // Every full-page shot is a screen or state: checked with axe as well (light or dark, desktop or phone, as the page is).
  const shot = async (page, name) => {
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({ path: out(name), fullPage: true })
    await axeCheck(page, name, axeFound)
    axeFound.checked = (axeFound.checked ?? 0) + 1
  }
  const measure = async page => {
    const w = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    overflow = Math.max(overflow, w)
    return w
  }
  const code = async email => {
    // Wait for a fresh 30-second window if this one is about to end, so the code is still good when it arrives.
    if (Date.now() % 30_000 > 27_000) await new Promise(r => setTimeout(r, 30_000 - (Date.now() % 30_000) + 200))
    return totp(stack.auth.secretOf(email))
  }
  async function signIn(page, person, { firstTime = false, shots } = {}) {
    await page.waitForSelector('#signin-email')
    if (shots) await shot(page, `${shots}-sign-in.png`)
    await page.fill('#signin-email', person.email)
    await page.fill('#signin-password', person.password)
    await page.click('#signin-submit')
    if (firstTime) {
      await page.waitForSelector('text=Set up two-step verification')
      await page.waitForSelector('img[alt^="QR code"]')
      if (shots) await shot(page, `${shots}-two-step-setup.png`)
    } else {
      await page.waitForSelector('text=Enter your code')
      if (shots) await shot(page, `${shots}-two-step-code.png`)
    }
    await page.fill('#mfa-code', await code(person.email))
    await page.click('#mfa-submit')
    await page.waitForSelector('nav[aria-label="Main"]')
  }
  const signOut = async page => {
    await page.click('#sign-out:visible, #sign-out-phone:visible')
    await page.waitForSelector('#signin-email')
  }

  // --- Sign-in, with the wrong password first, then two-step set-up ---
  const s1 = await open('officer 1')
  await s1.page.waitForSelector('#signin-email')
  await s1.page.fill('#signin-email', o1.email)
  await s1.page.fill('#signin-password', 'not the password')
  await s1.page.click('#signin-submit')
  await s1.page.waitForSelector('#signin-error')
  expect('wrongPasswordRefusedPlainly', await s1.page.locator('#signin-error >> text=do not match an account').isVisible())
  await s1.page.fill('#signin-password', o1.password)
  await s1.page.click('#signin-submit')
  await s1.page.waitForSelector('text=Set up two-step verification')
  await s1.page.fill('#mfa-code', '000000')
  await s1.page.click('#mfa-submit')
  await s1.page.waitForSelector('#mfa-error')
  expect('wrongCodeRefusedPlainly', await s1.page.locator('#mfa-error >> text=did not match').isVisible())
  await s1.page.fill('#mfa-code', await code(o1.email))
  await s1.page.click('#mfa-submit')
  await s1.page.waitForSelector('nav[aria-label="Main"]')
  expect('signedInAsOfficer', await s1.page.locator('[aria-label="Signed in"]:visible >> text=Sam Okafor').first().isVisible())
  expect('noDemoSwitchUser', (await s1.page.locator('#switch-user, #switch-user-phone').count()) === 0)
  expect('councilNameFromServer', await s1.page.locator('text=Demo Borough Council (pilot, synthetic data)').first().isVisible())
  expect('syntheticLabelShown', await s1.page.locator('text=Pilot: synthetic data only').isVisible())
  // Sign out and in again: the second step is now a code.
  await signOut(s1.page)
  await signIn(s1.page, o1, { shots: '01' })
  expect('returningSignInAsksForCode', true)

  const s2 = await open('officer 2')
  await signIn(s2.page, o2, { firstTime: true, shots: '02' })

  // --- No tamper demo or reset in hosted mode ---
  await s1.page.click('#nav-audit')
  await s1.page.waitForSelector('text=Sealed records')
  expect('noTamperDemo', (await s1.page.locator('#tamper').count()) + (await s1.page.getByText('Demonstrate tamper detection').count()) === 0)
  expect('noResetDemo', (await s1.page.locator('#reset').count()) + (await s1.page.getByText('Reset the demo').count()) === 0)
  expect('startsWithEmptyChain', await s1.page.locator('text=Sealed records (0)').isVisible())

  // --- Both officers prepare a decision on the same last room ---
  async function prepare(page, caseRef) {
    await page.click('#nav-home')
    await page.click('text=Single adult on dialysis, working')
    await page.fill('#caseRef', caseRef)
    await page.click('button:has-text("Find placements")')
    await page.waitForSelector('text=Placement options')
    await page.click('text=Review and record decision')
    await page.waitForSelector('text=Record the placement decision')
    await page.check('#confirm')
    return page.locator('input[name="choice"]:checked').getAttribute('id')
  }
  const [c1, c2] = [await prepare(s1.page, 'HN-26-1001'), await prepare(s2.page, 'HN-26-1002')]
  expect('bothChoseTheSameRoom', c1 === c2 && !!c1)
  // Both press Record at the same moment.
  await Promise.all([s1.page.click('button:has-text("Record decision")'), s2.page.click('button:has-text("Record decision")')])
  const outcome = async page => {
    const r = await Promise.race([
      page.waitForSelector('#placement', { timeout: 15_000 }).then(() => 'won'),
      page.waitForSelector('#taken >> text=This property was taken after the search ran', { timeout: 15_000 }).then(() => 'lost'),
    ])
    return r
  }
  const [r1, r2] = await Promise.all([outcome(s1.page), outcome(s2.page)])
  expect('exactlyOneDecisionSealed', [r1, r2].filter(x => x === 'won').length === 1)
  expect('otherSeesTakenMessage', [r1, r2].filter(x => x === 'lost').length === 1)
  const winner = r1 === 'won' ? s1 : s2
  const loser = r1 === 'won' ? s2 : s1
  const winnerName = r1 === 'won' ? 'Sam Okafor' : 'Priya Raman'
  expect('takenMessageSaysWhatToDo', await loser.page.locator('#taken >> text=Run the search again').first().isVisible())
  expect('takenMessageNamesNoOtherCase', !(await loser.page.locator('#taken').innerText()).match(/HN-26-100[12]/))
  await shot(loser.page, '03-taken-since-your-search.png')
  await loser.page.setViewportSize({ width: 390, height: 844 })
  await measure(loser.page)
  await shot(loser.page, '03-taken-since-your-search-phone.png')
  await loser.page.setViewportSize({ width: 1280, height: 900 })
  // The loser searches again: the room is now ruled out, and a decision can be made on what is free.
  await loser.page.click('#search-again')
  await loser.page.waitForSelector('text=Placement options')
  expect('searchAgainRuns', await loser.page.locator('text=Placement options').isVisible())
  await loser.page.click('text=Review and record decision')
  await loser.page.waitForSelector('text=Record the placement decision')
  const second = await loser.page.locator('input[name="choice"]:checked').getAttribute('id')
  expect('searchAgainOffersAnotherRoom', !!second && second !== c1)
  await loser.page.check('#confirm')
  await loser.page.click('button:has-text("Record decision")')
  await loser.page.waitForSelector('#placement')
  expect('loserPlacedElsewhere', true)

  // --- C.1: the Tasks screen says how reminders reach people. Email is not switched on yet on this stack. ---
  await loser.page.click('#nav-tasks')
  await loser.page.waitForSelector('#reminders-mode')
  expect('tasksSayEmailNotSwitchedOn', (await loser.page.textContent('#reminders-mode')).includes('Email reminders are not switched on'))
  expect('tasksListReminders', await loser.page.locator('#reminders-sent').isVisible())
  await shot(loser.page, '09-tasks-email-off.png')

  // --- Each sees the other's changes without reloading (refresh on focus, on a timer, after every command) ---
  await winner.page.click('#nav-audit')
  await winner.page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await winner.page.waitForSelector('text=Sealed records (2)')
  expect('winnerSeesLosersDecision', await winner.page.locator('text=Sealed records (2)').isVisible())
  await loser.page.click('#nav-audit')
  expect('loserSeesWinnersDecision', await loser.page.locator(`td:has-text("${winnerName}")`).first().isVisible())
  // A step by the winner shows on the loser's screen within the refresh interval, with no action from them.
  await winner.page.click('#nav-home')
  await winner.page.click('#nav-audit')
  await winner.page.locator('tbody button.link').last().click()
  await winner.page.click('text=Back to the decision')
  await winner.page.waitForSelector('#placement')
  await winner.page.click('#act-confirm_provider')
  await winner.page.fill('#pl-contactName', 'Night desk, Atlas Lodge')
  await winner.page.fill('#pl-providerReference', 'AT-26-0001')
  await winner.page.click('#placement-step button[type="submit"]')
  await winner.page.waitForSelector('text=Sealed records (3)', { timeout: 1 }).catch(() => undefined)
  const t0 = Date.now()
  await loser.page.waitForSelector('text=Sealed records (3)', { timeout: 25_000 })
  expect('changesArriveWithoutReload', true)
  const arrivedAfterMs = Date.now() - t0
  expect('changesArriveWithinRefreshInterval', arrivedAfterMs <= 16_000)
  const verify = async page => {
    await page.click('#nav-audit')
    await page.click('button:has-text("Check every seal")')
    await page.waitForSelector('[role="status"]:has-text("records intact")')
    return page.locator('[role="status"]:has-text("All 3 records intact")').isVisible()
  }
  expect('sealsVerifyOnServerAndInBrowser', await verify(loser.page))
  await shot(loser.page, '04-audit-log-shared.png')

  // --- Administrator: invite, the invitation link, switch someone off ---
  const sa = await open('admin')
  await signIn(sa.page, adm, { firstTime: true })
  await sa.page.click('#nav-staff')
  await sa.page.waitForSelector('#staff-table')
  expect('staffListFromCouncil', (await sa.page.locator('#staff-table tbody tr').count()) === 4)
  await sa.page.fill('#invite-email', 'hannah@demo-borough.example')
  await sa.page.fill('#invite-name', 'Hannah Clarke')
  await sa.page.selectOption('#invite-role', 'team_manager')
  await sa.page.fill('#invite-team', 'Placements')
  await sa.page.click('#staff-invite button[type="submit"]')
  await sa.page.waitForSelector('#staff-flash >> text=Invitation sent')
  expect('invitationSentAndRecorded', await sa.page.locator('#staff-flash >> text=Recorded as record').isVisible())
  expect('invitedPersonListed', await sa.page.locator('#staff-table .font-semibold', { hasText: 'Hannah Clarke' }).isVisible())
  await shot(sa.page, '05-staff.png')
  // Switch officer 2 off; their next request is refused and they are signed out with the reason.
  const s3 = await open('officer 3')
  await signIn(s3.page, o3, { firstTime: true })
  const o3Row = sa.page.locator('#staff-table tr', { hasText: 'Dana Third' })
  await sa.page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await o3Row.waitFor()
  await o3Row.locator('button:has-text("Switch off access")').click()
  await sa.page.waitForSelector('#staff-flash >> text=can no longer sign in')
  expect('switchedOffShown', await o3Row.locator('text=Switched off').isVisible())
  await s3.page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await s3.page.waitForSelector('#signin-email', { timeout: 20_000 })
  expect('switchedOffSignedOutWithReason', await s3.page.locator('[role="status"] >> text=does not give you access').isVisible())
  // Both officers who raced are still signed in and working.
  for (const x of [winner, loser]) await x.page.evaluate(() => window.dispatchEvent(new Event('focus')))
  expect('racersStillSignedIn', (await winner.page.locator('#nav-home').isVisible()) && (await loser.page.locator('#nav-home').isVisible()))
  // Email is switched on now (a key and a sending address on the server; Resend is a stand-in on this machine).
  stack.setEmail(true)
  // The invitation link: choose a password, set up the authenticator, in.
  const inv = await open('invited')
  await inv.page.goto(await stack.auth.inviteLink(stack.base, 'hannah@demo-borough.example'))
  await inv.page.waitForSelector('text=Choose your password')
  await shot(inv.page, '06-invited-choose-password.png')
  await inv.page.fill('#new-password', 'short')
  await inv.page.fill('#new-password-again', 'short')
  await inv.page.click('#password-submit')
  expect('shortPasswordRefused', await inv.page.locator('#password-error >> text=at least 12 characters').isVisible())
  await inv.page.fill('#new-password', pw)
  await inv.page.fill('#new-password-again', pw)
  await inv.page.click('#password-submit')
  await inv.page.waitForSelector('text=Set up two-step verification')
  await inv.page.fill('#mfa-code', await code('hannah@demo-borough.example'))
  await inv.page.click('#mfa-submit')
  await inv.page.waitForSelector('nav[aria-label="Main"]')
  expect('invitedPersonSignedInWithRole', await inv.page.locator('[aria-label="Signed in"]:visible >> text=Team manager').first().isVisible())
  expect('managerSeesApprovals', await inv.page.locator('#nav-approvals').isVisible())

  // --- C.1: a task falls due and its reminder reaches the person, by email (the stand-in) and on their Tasks screen ---
  // An officer chooses another option than the one recommended (an exception), then "placed out of hours, approval to follow":
  // an urgent approval for the team managers, emailed straight after the command.
  const so = await open('officer urgent')
  await signIn(so.page, o1)
  await so.page.click('#nav-home')
  await so.page.click('text=Single adult on dialysis, working')
  await so.page.fill('#caseRef', 'HN-26-1101')
  await so.page.click('button:has-text("Find placements")')
  await so.page.waitForSelector('text=Placement options')
  await so.page.click('text=Review and record decision')
  await so.page.waitForSelector('text=Record the placement decision')
  await so.page.locator('input[name="choice"]:not(:checked)').first().check()
  await so.page.selectOption('#reason', 'household_preference')
  await so.page.fill('#reasonText', 'The household asked for this one; it is near the dialysis unit.')
  await so.page.check('#confirm')
  await so.page.click('button:has-text("Record decision")')
  await so.page.waitForSelector('#placement')
  const emailsBefore = stack.emails.length
  await so.page.click('#out-of-hours')
  await so.page.fill('#ooh-reason', 'Dialysis tomorrow at 07:00 and nowhere to sleep; no manager answered.')
  await so.page.click('#ooh-form button[type="submit"]')
  await so.page.waitForSelector('#ooh-banner')
  const urgentMail = stack.emails.slice(emailsBefore).find(m => m.to.includes('hannah@demo-borough.example'))
  expect('urgentReminderEmailedAtOnce', !!urgentMail && urgentMail.subject === 'Placement Engine: 1 task needs you, 1 urgent')
  expect(
    'reminderEmailHoldsNoHouseholdDetail',
    !!urgentMail && urgentMail.text.includes('case HN-26-1101') && !/dialysis|Adult 1|Atlas|Lodge|Road|Street/i.test(`${urgentMail.subject}${urgentMail.text}`),
  )
  expect('reminderEmailLinksBack', !!urgentMail && urgentMail.text.includes(`${stack.base}/#tasks`))
  // The scheduled run (as Vercel cron) sends nothing twice.
  const run = await stack.runReminders()
  expect('scheduledRunSendsNothingTwice', run.ok && stack.emails.filter(m => m.to.join(',').includes('hannah@') && m.text.includes('HN-26-1101')).length === 1)
  await inv.page.click('#nav-tasks')
  await inv.page.waitForSelector('#reminders-mode')
  expect('tasksSayEmailOn', (await inv.page.textContent('#reminders-mode')).includes('Task owners are also emailed'))
  await inv.page.waitForSelector('#reminders-sent li[data-reminder^="approval:"]', { timeout: 20_000 })
  expect('reminderInPersonsSentView', (await inv.page.textContent('#reminders-sent li[data-reminder^="approval:"]')).includes('emailed'))
  // The task was made by another officer since this page last refreshed: its title shows at once, not only its kind (D.4).
  await inv.page.waitForSelector('#reminders-sent li[data-reminder^="approval:"] >> text=for HN-26-1101', { timeout: 5_000 })
  expect('reminderShowsTaskTitle', true)
  await inv.page.locator('#reminders-sent').scrollIntoViewIfNeeded()
  await shot(inv.page, '10-tasks-reminders-sent.png')

  // --- C.3: an import previewed and applied by one person, seen by another officer at once ---
  await sa.page.click('#nav-properties')
  await sa.page.click('button:has-text("Fill with an example")')
  const csv = await sa.page.inputValue('#csv')
  const lines = csv.split('\n')
  const cells = lines[1].split(',')
  const renamed = `${cells[2]} (refurbished)`
  cells[2] = renamed
  lines[1] = cells.join(',')
  await sa.page.fill('#csv', lines.join('\n'))
  await sa.page.click('#import-preview')
  await sa.page.waitForSelector('#property-preview')
  // The renamed property is listed as changed, with the field. (The demo's seeded properties carry certificate issue
  // dates the CSV format does not, so a round trip also shows their compliance as changed: the preview says so.)
  const pv = await sa.page.textContent('#property-preview')
  expect(
    'importPreviewShowsChange',
    pv.includes('Nothing has changed yet') && new RegExp(`${renamed.replace(/[()]/g, '\\$&')} \\(P\\d+\\): [^A-Z]*label`).test(pv),
  )
  await sa.page.locator('#property-preview').scrollIntoViewIfNeeded()
  await shot(sa.page, '11-import-preview.png')
  await sa.page.setViewportSize({ width: 390, height: 844 })
  await measure(sa.page)
  await shot(sa.page, '11-import-preview-phone.png')
  await sa.page.setViewportSize({ width: 1280, height: 900 })
  await sa.page.click('#property-apply')
  await sa.page.waitForSelector('#import-result >> text=Imported')
  await winner.page.click('#nav-properties')
  await winner.page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await winner.page.waitForSelector(`text=${renamed}`, { timeout: 20_000 })
  expect('importSeenByAnotherOfficer', await winner.page.locator(`text=${renamed}`).first().isVisible())
  await winner.page.click('#nav-audit')
  expect('importSealedInAuditLog', await winner.page.locator('td:has-text("Property list imported")').first().isVisible())

  // --- A council's records arrive in pages: the loading state, then the app, with the same records as everyone else ---
  {
    const sealedNow = (await stack.owner.query('select seq from placement.chain_heads where council_id = $1', [A])).rows[0].seq
    for (const [suffix, opts] of [
      ['', {}],
      ['-dark', { colorScheme: 'dark' }],
      ['-phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }],
    ]) {
      const ld = await open(`loading${suffix}`, opts)
      // Each page of the state is held back a little, as on a slow connection, so the loading state can be seen.
      let statePages = 0
      let pagesBeforeApp = null
      await ld.page.route(/\/api\/v1\?op=state/, async route => {
        statePages++
        const res = await route.fetch()
        await new Promise(r => setTimeout(r, 1_200))
        await route.fulfill({ response: res })
      })
      await ld.page.waitForSelector('#signin-email')
      await ld.page.fill('#signin-email', adm.email)
      await ld.page.fill('#signin-password', adm.password)
      await ld.page.click('#signin-submit')
      await ld.page.waitForSelector('text=Enter your code')
      await ld.page.fill('#mfa-code', await code(adm.email))
      await ld.page.click('#mfa-submit')
      await ld.page.waitForSelector('#loading-label:has-text("sealed records loaded")')
      const label = await ld.page.textContent('#loading-label')
      expect(`loadingSaysHowFar${suffix}`, /^\d+ of \d+ sealed records loaded$/.test(label.trim()) || /^All \d+ sealed records loaded/.test(label.trim()))
      expect(`loadingHasProgressBar${suffix}`, (await ld.page.locator('[role="progressbar"][aria-valuenow]').count()) === 1)
      await measure(ld.page)
      await shot(ld.page, `12-loading-records${suffix}.png`)
      await ld.page.waitForSelector('nav[aria-label="Main"]', { timeout: 60_000 })
      pagesBeforeApp = statePages
      expect(`loadedInSeveralPages${suffix}`, pagesBeforeApp >= 3)
      await ld.page.unroute(/\/api\/v1\?op=state/)
      await ld.page.click('#nav-audit')
      await ld.page.waitForSelector(`text=Sealed records (${sealedNow})`, { timeout: 20_000 })
      expect(`pagedCopyHasEveryRecord${suffix}`, true)
      if (!suffix) {
        await ld.page.click('button:has-text("Check every seal")')
        await ld.page.waitForSelector('[role="status"]:has-text("records intact")')
        expect('pagedCopyVerifies', await ld.page.locator(`[role="status"]:has-text("All ${sealedNow} records intact")`).isVisible())
      }
      await ld.ctx.close()
    }
  }

  // --- A second council sees nothing of the first ---
  const sb = await open('council B')
  await signIn(sb.page, ob, { firstTime: true })
  const bText = async () => sb.page.evaluate(() => document.body.innerText)
  expect('councilBNameShown', (await bText()).includes('Second Borough Council'))
  for (const view of ['home', 'tasks', 'properties', 'audit']) {
    await sb.page.click(`#nav-${view}`)
    await sb.page.waitForTimeout(150)
    const text = await bText()
    expect(`councilBSeesNoCouncilA_${view}`, !text.includes('Demo Borough Council') && !text.includes('Sam Okafor') && !text.includes('Priya Raman'))
  }
  expect('councilBChainEmpty', await sb.page.locator('text=Sealed records (0)').isVisible())
  expect('councilBNoStaffMenu', (await sb.page.locator('#nav-staff').count()) === 0)

  // --- Dark mode and phone screenshots of the new screens ---
  for (const [suffix, opts] of [
    ['dark', { colorScheme: 'dark' }],
    ['phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }],
    ['phone-dark', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' }],
  ]) {
    const v = await open(`views ${suffix}`, opts)
    await v.page.waitForSelector('#signin-email')
    await measure(v.page)
    await shot(v.page, `01-sign-in-${suffix}.png`)
    await v.page.fill('#signin-email', adm.email)
    await v.page.fill('#signin-password', adm.password)
    await v.page.click('#signin-submit')
    await v.page.waitForSelector('text=Enter your code')
    await measure(v.page)
    await shot(v.page, `01-two-step-code-${suffix}.png`)
    await v.page.fill('#mfa-code', await code(adm.email))
    await v.page.click('#mfa-submit')
    await v.page.waitForSelector('nav[aria-label="Main"]')
    await v.page.click('#nav-staff')
    await v.page.waitForSelector('#staff-table')
    await measure(v.page)
    await shot(v.page, `05-staff-${suffix}.png`)
    await v.page.click('#nav-home')
    await measure(v.page)
    await shot(v.page, `07-overview-${suffix}.png`)
    await v.ctx.close()
  }
  // The two-step set-up screen in dark and on a phone (a fresh person).
  const ob2 = await stack.person(B, { email: 'kim@second-borough.example', password: pw, name: 'Kim Second', role: 'auditor' })
  const sp = await open('setup phone dark', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' })
  await sp.page.fill('#signin-email', ob2.email)
  await sp.page.fill('#signin-password', ob2.password)
  await sp.page.click('#signin-submit')
  await sp.page.waitForSelector('img[alt^="QR code"]')
  await measure(sp.page)
  await shot(sp.page, '02-two-step-setup-phone-dark.png')
  // The taken message in dark mode.
  const dk = await open('taken dark', { colorScheme: 'dark' })
  await signIn(dk.page, o1)
  await dk.page.click('#nav-home')
  await dk.page.click('text=Single adult on dialysis, working')
  await dk.page.fill('#caseRef', 'HN-26-1003')
  await dk.page.click('button:has-text("Find placements")')
  await dk.page.waitForSelector('text=Placement options')
  await dk.page.click('text=Review and record decision')
  await dk.page.waitForSelector('text=Record the placement decision')
  const darkChoice = await dk.page.locator('input[name="choice"]:checked').getAttribute('id')
  // Someone else takes it first (through the API, as officer 1 in another tab would).
  await winner.page.click('#nav-home')
  await winner.page.click('text=Single adult on dialysis, working')
  await winner.page.fill('#caseRef', 'HN-26-1004')
  await winner.page.click('button:has-text("Find placements")')
  await winner.page.waitForSelector('text=Placement options')
  await winner.page.click('text=Review and record decision')
  await winner.page.waitForSelector('text=Record the placement decision')
  await winner.page.click(`#${darkChoice}`)
  if (await winner.page.locator('#reason').isVisible()) {
    await winner.page.selectOption('#reason', 'household_preference')
    await winner.page.fill('#reasonText', 'The household asked for this one; it is near family support.')
  }
  await winner.page.check('#confirm')
  await winner.page.click('button:has-text("Record decision")')
  await winner.page.waitForSelector('#placement')
  await dk.page.check('#confirm')
  await dk.page.click('button:has-text("Record decision")')
  await dk.page.waitForSelector('#taken')
  await shot(dk.page, '03-taken-since-your-search-dark.png')
  expect('takenMessageInDark', await dk.page.locator('#taken >> text=This property was taken after the search ran').isVisible())

  // --- An idle session signs itself out ---
  const idle = await open('idle')
  await idle.ctx.clock.install()
  await idle.page.goto(stack.base)
  await signIn(idle.page, ob)
  // On a page that is not in the address bar: a search's results.
  await idle.page.click('text=Single adult on dialysis, working')
  await idle.page.fill('#caseRef', 'HN-26-2001')
  await idle.page.click('button:has-text("Find placements")')
  await idle.page.waitForSelector('text=Placement options')
  // Two minutes before: a warning, announced, with a way to stay signed in (WCAG 2.2.1).
  await idle.page.clock.fastForward('03:10')
  await idle.page.waitForSelector('#idle-warning[role="alert"]', { timeout: 10_000 })
  expect('idleWarningShown', await idle.page.locator('#idle-warning >> text=You will be signed out at').isVisible())
  await shot(idle.page, '08a-idle-warning.png')
  await idle.page.click('#idle-stay')
  await idle.page.clock.fastForward('03:10')
  await idle.page.waitForSelector('#idle-warning', { timeout: 10_000 })
  expect('idleStayKeptSignedIn', await idle.page.locator('text=Placement options').isVisible())
  await idle.page.clock.fastForward('03:00')
  await idle.page.waitForSelector('#signin-email', { timeout: 10_000 })
  expect('idleSessionSignedOut', await idle.page.locator('[role="status"] >> text=signed out after 5 minutes without activity').isVisible())
  await shot(idle.page, '08-signed-out-idle.png')
  // Signing in again (the second step is a code now) returns to the same results, with nothing saved lost.
  await idle.page.fill('#signin-email', ob.email)
  await idle.page.fill('#signin-password', ob.password)
  await idle.page.click('#signin-submit')
  await idle.page.waitForSelector('text=Enter your code')
  // Pasted as an authenticator app shows it, with a space (WCAG 3.3.8: pasting works; nothing is cut off).
  await idle.ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: stack.base })
  const c6 = await code(ob.email)
  await idle.page.evaluate(t => navigator.clipboard.writeText(t), `${c6.slice(0, 3)} ${c6.slice(3)}`)
  await idle.page.focus('#mfa-code')
  await idle.page.keyboard.press('ControlOrMeta+V')
  expect('codePastedWithSpace', (await idle.page.inputValue('#mfa-code')) === c6)
  await idle.page.click('#mfa-submit')
  await idle.page.waitForSelector('nav[aria-label="Main"]')
  expect('idleReturnsToSamePage', await idle.page.locator('text=Placement options').isVisible())
  expect('idleReturnsToSameSearch', await idle.page.locator('text=HN-26-2001').first().isVisible())
} catch (e) {
  errors.push(`walkthrough stopped: ${e.stack ?? e}`)
  const { writeFileSync } = await import('node:fs')
  for (const { name, page } of pages) await page.screenshot({ path: out(`failure-${name.replace(/\W+/g, '-')}.png`), fullPage: true }).catch(() => undefined)
  writeFileSync(out('failure.json'), JSON.stringify({ stoppedAfterMs: Date.now() - t0, t0, api: stack.apiLog, console: consoleLog }, null, 1))
} finally {
  await browser.close()
  await stack.stop()
}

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
      expectedRefusalsLogged: expectedFailures.length,
      checksPassed: Object.values(checks).filter(Boolean).length,
      checksFailed: failed,
      apiCalls: stack.apiLog.length,
    },
    null,
    2,
  ),
)
process.exit(failed.length || errors.length || cspViolations.length || axeSummary(axeFound).serious.length || overflow > 0 ? 1 : 0)
