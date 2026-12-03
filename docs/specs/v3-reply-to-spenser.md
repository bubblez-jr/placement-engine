# Reply to Spenser: what changed after your second review

Spenser, thank you again. Below are your eleven points in your order: what was wrong, what the product does now, how we tested it, and what still needs a key, an account, a specialist or a council. Nothing here has been confirmed with a real council's data or on the live hosting services: everything was tested on our own machines with invented data and stand-ins for the outside services, and the documents say so wherever it matters.

The one-page summary of what is left is [GO-LIVE-CHECKLIST.md](../GO-LIVE-CHECKLIST.md).

**One thing to know first.** While testing for point 10 we found a problem of our own, and it is now fixed. In the version with real logins, the server used to send each officer's browser the council's whole history every time anything changed, and each placement decision added about 370 KB to it, because a decision keeps every option the officer saw. The hosting service caps a reply at 4.5 MB, so after about a dozen decisions officers would no longer have been able to sign in or save. Now the server sends only what the browser has not got yet, in parts of at most about 1.5 MB, and the browser checks each part fits onto what it already holds before showing anything. We tested it with councils of 60 and 300 decisions: signing in takes about two seconds at 300 decisions on our own machine, and no reply came near the limit. Two limits remain, and neither stops a pilot: a council can hold up to 400 properties for now (a larger list would make each decision record too big to send), and the server still reads a council's whole history for every change, which is fine at hundreds of decisions and needs the next piece of work before the low thousands. This has not yet been tried on the live hosting service.

## 1. Changing the planned end date failed

**What was wrong:** nothing threw an error, but on a newly held placement the page never showed the planned end, so after a change the only date on screen was the original one and it looked as if it had failed. A change also never said it was saved, and an earlier "Saved" message could stay on screen. A household still in the property could have its end date put in the past, which quietly made the stay open-ended.

**Now:** the planned end shows in every state, a change says "Planned end changed from … to …. Saved as record #N", a date in the past is refused for a household still there (with what to do instead), and going past the six-week limit or the provider's availability is a warning before you save, not a refusal.

**Tested:** changing it in every state, shorter and longer, as an officer and a manager, through the real screens.

## 2. The overdue task counter

**What was wrong:** different screens counted "overdue" in slightly different ways. **Now** there is one definition used everywhere, and each count says what it counts ("Overdue, including escalated"). **Tested.**

## 3. Hotel room quantities, imports, cancellations, refusals and transfers

**Now:** a hotel or B&B entry can have several identical rooms, and the product counts how many are taken on each night, so the last room can be booked and the one after is refused. Property imports are checked before they change anything. Cancellations, refusals and lapsed holds close the placement and its tasks with a note why; "Search again for this case" follows on from them. A household that has moved in can be moved to another property, and the old placement closes on the move-in date, so the record never shows them without a room or in two.

**Tested:** a test matrix of these cases ([TEST-MATRIX.md](../TEST-MATRIX.md)). **Still needs:** officers to try them on the council's own properties.

## 4. Proper secure staff logins and a shared database

**Now:** a second way of running the product, with real sign-in and one shared database per council. Staff sign in with email, password and an authenticator app code; an administrator invites people, sets their role and switches access off, and each change is part of the sealed record. The server checks every request itself: who you are from the sign-in service, and your council and role from our own staff list, never from your browser. Officers see each other's changes within seconds. After 30 minutes without activity you are signed out, with a warning two minutes before and a button to stay signed in. The demo at placement.book-flo.com is unchanged.

**Tested:** against a real database on our machines and a browser run through every step. **Still needs:** the hosting accounts switched on (Supabase in London) and the steps in [HOSTED-SETUP.md](../HOSTED-SETUP.md) confirmed one by one; and the size problem above fixed.

## 5. Two officers cannot book the same property at the same time

**Now:** saves for a council happen one at a time, and the save checks the room is still free at that moment. The officer who loses sees "This property was taken after the search ran" and a button to search again.

**Tested:** two officers deciding on the last free room at the same instant, 100 times over; exactly one wins every time. The same for two moves, a decision against an extension, and an import against a decision.

## 6. Separation of each council's data

**Now:** every row in the database belongs to a council, and the database itself refuses to show or change another council's rows, as a second barrier behind the server's own checks.

**Tested:** a person from one council tried every request the product has with the other council's references, as every role: nothing was read, changed or revealed. **Still needs:** an independent penetration test (point 10).

## 7. Email reminders for outstanding tasks

**Now:** task owners are emailed when a task becomes due soon, overdue and at each escalation step, once each; urgent items (an out-of-hours approval, a hold about to lapse) straight away. Emails give the kind of task, the case reference, the due time and a link: no names, addresses or health details. Each person can see on the Tasks screen what they were sent. If the email settings are wrong, reminders are held and the Tasks screen says an administrator must check them; they go out once it is fixed, rather than being lost.

**Tested:** with a stand-in for the email service. **Still needs:** the email account key and a sending address on the Book-flo domain, and the hourly schedule (a paid hosting plan).

## 8. Real journey times

**Now:** in the logged-in version, journey times are fetched by the server, behind sign-in, with a daily limit per council; when that is reached, or the service is not set up or fails, the product uses its labelled estimate and says why, as before.

**Still needs:** a TravelTime account and keys, a check with a live key, and their written permission to keep journey times in the sealed record.

## 9. Council-approved accommodation and figures

**Now:** in the logged-in version, the accommodation list, suppliers, policy and subsidy table are shared by the council's staff. An authorised person imports a file, sees exactly what will be added, changed and refused, and applies it; every import is part of the sealed record with who, when and the file's fingerprint. Spreadsheet files that would run a formula when opened are made safe on export, and a file saved in the wrong text format is refused with what to do rather than imported with names garbled.

**Still needs:** the council's own list, suppliers, policy and the official subsidy table.

## 10. Security, accessibility and backups tested and confirmed

**Security, now:** a written threat model ([SECURITY.md](../SECURITY.md)) naming who might attack, how, the defence and the test that proves it. Every request the product accepts, and the two scheduled jobs, were attacked eight ways (no login, an expired or forged one, another service's, without the authenticator code, someone not on the staff list, the jobs' own key, and more): all refused, nothing revealed. There are limits on how many requests one person or office can make a minute; the web pages run under a strict security policy; nothing that would identify a household goes into the logs; error messages never show the server's internals. Three faults we found were fixed (an error message that could leak a technical detail, a pasted six-digit code being cut to five, and the email fault above).

**Accessibility, now:** every screen the tests visit (more than 100 states, light and dark, desktop and phone) is checked automatically against WCAG 2.2 AA and passes with no issues; the main journey is tested with the keyboard alone; every colour combination meets the contrast rules; pages work at 320 pixels wide and at 200% zoom ([ACCESSIBILITY.md](../ACCESSIBILITY.md), with a draft accessibility statement). This found and fixed real problems: some small text was too faint, text boxes and the menu did not show clearly where you were when using the keyboard, and after moving between screens the keyboard position was lost.

**Backups, now:** a daily fingerprint of each council's sealed records is emailed to the council's own mailbox as well as kept in the database, so even someone with full control of the database could not quietly rewrite a record without it showing against those emails. A backup file can be checked against them with one command. The restore drill from phase B still passes.

**Still needs, and only people can do these:** an independent penetration test; a check by a screen-reader user (no disabled person has tested the product yet); and the hosting backup settings switched on and a first restore of the live system done.

## 11. Legal notices and emergency approvals need specialist validation

**Now:** [LEGAL-REVIEW-PACK.md](../LEGAL-REVIEW-PACK.md) is written for a housing solicitor who has never seen the product: every check, notice and approval, the exact words, the law we cite and the question we need answered, with a box to mark each one confirmed, change needed or remove. Faults the pack itself turned up are fixed and tested, the last one in this phase: "Record a change to consent" was still offered on a placement that never went ahead; it is now refused, and the screen says why.

**Still needs:** a housing solicitor to go through the pack. Nothing in the product is presented as legally checked.
