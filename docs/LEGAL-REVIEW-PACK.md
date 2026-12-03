# Legal review pack: Placement Engine

For a housing solicitor. Prepared 2 December 2026 from the product as it stands on branch `v3-pilot-readiness` (commit `9346cc2`). About two hours of reading.

## Start here

### What the product is

Placement Engine is software for council housing officers in England who have to find temporary accommodation for a homeless household, often the same day. The officer types in the household's details (ages, needs, the schools and services they use, what they can pay). The product then:

1. checks every property on the council's list against a set of **suitability checks**, and removes those that fail;
2. scores the rest from 0 to 100 on weighted **suitability factors** (journey times to school, work and treatment, location, facilities, condition);
3. shows costs beside the score, and **recommends** one option;
4. lets the officer **decide** (accept the recommendation, choose another option with a reason, or record that nothing suitable was found);
5. tracks the booking (hold, provider confirmation, offer, acceptance or refusal, move-in, move-out), asks for a manager's approval in some cases, sets deadlines and tasks, and **drafts** two notices for the officer to send;
6. seals a tamper-evident record of what the officer saw and decided.

### What it is not

- **It does not decide.** An officer makes every decision and must actively record it. The product never books a property by itself.
- **It does not send anything.** It drafts two notices (to another council, and to a child's school, GP and health visitor) as text for the officer to copy. It produces no letter to the household.
- **Nothing in it is legally validated.** The legal references were assembled from desk research that could not open most primary sources (legislation.gov.uk and gov.uk were not reachable). Treat every citation in this pack as unverified. That is why you are reading it.
- **It is not in use.** It runs as a demonstration with invented ("synthetic") households and properties. No council has used it with a real household. A council pilot is planned once this review and other checks are done.

### What we are asking you to do

Work through the numbered items. Each one says, in this order:

1. **What the product does**, in plain words.
2. **What people see**: the exact wording, copied from the product's code. Notices and drafts are given in full.
3. **Legal basis cited**: the reference the product shows, exactly as it appears.
4. **Our questions**, lettered (a), (b), (c).
5. **Your mark**.

Mark each item one of:

- **Confirmed**: the product's behaviour, wording and citation are right as they stand.
- **Change needed**: write the correction, or what must change, in the space given. If only one lettered question needs a change, say which.
- **Remove**: the product should not do this at all.

A reply can be as short as `4.4: change needed: count from …` or `1.7(b): confirmed`. If an item is outside your field, mark it "not for me" and we will find the right person. Section 16 lists things the product deliberately does not do; there, just say whether each is a problem.

The pack has 74 numbered items in 16 sections, then Appendix A, which lists every legal citation in the product for a single check.

You do not need to run the product or read code. Everything you need is quoted here. File and line references (for example `gates.ts:153`) are for our engineers only.

### If you only have thirty minutes

These are the items where we think the product is most likely to be wrong, or where a mistake would do most harm:

| Item     | Why it matters                                                                                                                                  |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **4.4**  | How the six weeks for a family in B&B are counted, and from which date. Before move-in the limit is provisional, from the planned start.        |
| **4.5**  | The six-week count restarts with each new placement, so stays in different B&Bs are never added together.                                       |
| **10.1** | The 21-day review deadline shown to officers is counted from the placement start, not the decision, and may not apply to interim accommodation. |
| **10.3** | The product produces no letter to the household at all.                                                                                         |
| **7.3**  | What the product records and says when a household refuses an offer.                                                                            |
| **6.3**  | "Placed out of hours, approval to follow": going ahead first and getting a manager's approval afterwards.                                       |
| **9.5**  | Where the household has fled abuse, the drafts withhold the new address unless the officer records a choice to include it. Is that right?       |
| **1.7**  | Whether the safety certificate checks rest on the right law (we think the cited article may cover a different situation).                       |
| **11.1** | Whether this is decision support or automated decision-making, given that failed checks cannot be overridden.                                   |

### Words used in this pack

- **Suitability check** (in the code, a "gate"): a yes/no test on a property. A failed check removes the property from the options. A few checks only warn.
- **Suitability factor**: something scored from 0 to 1 and weighted, such as the school journey. Weights add up to 100.
- **Recommendation**: the option the product suggests. The officer may choose another.
- **Exception**: a decision that needs a manager's approval under the council's policy (for example, a family in B&B).
- **Hold**: the product reserves the property for the case for 24 hours while the booking is confirmed.
- **Sealed record**: a record written once and never edited, linked to the one before it so later editing can be detected.
- **Case reference**: the council's own reference for the case. The product holds no names; people appear as "Adult 1", "Child 2".
- **Demo Borough**: the invented council the demonstration uses. A real council sets its own values for everything marked "council policy".
- Text in **⟨angle brackets⟩** inside a quotation is filled in by the product (for example ⟨district⟩). Everything else in a quotation is the product's wording, character for character, except that " / " separates alternative messages shown in different cases, and notes in italics and brackets, such as _(decision screen)_, which are ours.

---

## 1. Suitability checks (properties removed from the options)

Every property is checked. A failed check removes the property, with a message the officer and the record can see. **The officer cannot choose a property that failed a check** (item 1.12). A few checks only warn.

### 1.1 Approved supplier

**What the product does.** Removes any property whose supplier is not on the council's approved list (its dynamic purchasing system, "DPS", or framework of approved suppliers).

**What the officer sees.**

> Supplier ⟨name⟩ is on the approved list
>
> Supplier ⟨name⟩ is not on the council's approved list

**Legal basis cited.** `Council's DPS / framework (Procurement Act 2023)`

**Our questions.**

- (a) Is it right to make this a hard exclusion? We understand councils sometimes book outside their framework in an emergency (a spot purchase). Should an unapproved supplier be a warning instead, or an exception needing a manager's approval?
- (b) Is the citation right and fair as worded?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 1.2 Availability, out-of-date availability, and properties already held

**What the product does.** Removes a property that is not available on the date needed, or whose availability has ended, or that another case holds, has booked or occupies on any night of the stay. Warns (does not remove) when the supplier last confirmed availability more than 72 hours ago.

**What the officer sees.**

> Available from ⟨date⟩ / Not available until ⟨date⟩; needed ⟨date⟩
>
> Availability ended ⟨date⟩
>
> Not held or booked for these dates / Held for another case until ⟨time⟩ on ⟨date⟩ / Booked ⟨date⟩ to ⟨date⟩ / Occupied ⟨date⟩ to ⟨date⟩ / Occupied since ⟨date⟩, past its planned end, with no move-out recorded
>
> Availability last confirmed ⟨n⟩ days ago by ⟨name⟩; ring to confirm before booking

**Legal basis cited.** `Council placement policy` (availability); `Council placement policy: one household per unit; bookings and holds from this system` (already held).

**Our questions.**

- (a) These are operational, not legal. Is "Council placement policy" an acceptable way to describe their basis, or should the product say something different (for example "not a legal requirement")?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 1.3 Too few bedrooms

**What the product does.** Works out how many bedrooms the household needs and removes any property with fewer. The rule it applies is the size criteria used for housing benefit (the local housing allowance rules): one bedroom for each couple; one for each other person aged 16 or over; two children under 10 may share regardless of sex; two children under 16 of the same sex may share; otherwise one each. It finds the fewest bedrooms by trying every pairing of children.

**What the officer sees.**

> ⟨n⟩ bedrooms; household needs ⟨n⟩

**Legal basis cited.** `Housing Act 1996 s210; Housing Act 1985 Part 10 (overcrowding)`

**Our questions.**

- (a) **The rule applied and the law cited look different.** The product applies the housing benefit bedroom rules, but cites the statutory overcrowding provisions of the 1985 Act. Our unverified understanding is that Part 10 has its own room and space standards, which are more lenient than the housing benefit rules. Which standard should a suitability check for temporary accommodation use? Should the citation change, or the rule?
- (b) Is it right to make a shortfall of one bedroom a hard exclusion for **emergency** accommodation, where a council may lawfully use smaller accommodation for a short time? Or should it be a warning?
- (c) The housing benefit rules (as we understand them) also allow extra rooms in some cases, such as a disabled child who cannot share, or an overnight carer. The product does not. See also item 3.3.

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 1.4 Capacity

**What the product does.** Removes a property whose stated maximum number of occupants is lower than the number of people in the household. Every person counts as one, including a baby.

**What the officer sees.**

> Sleeps ⟨n⟩; household of ⟨n⟩

**Legal basis cited.** `Housing Act 1996 s210; Housing Act 1985 Part 10 (overcrowding)` (the same text as 1.3).

**Our questions.**

- (a) Our unverified understanding is that the 1985 Act's space standard counts young children as less than a whole person. Should the product count people that way, or keep a whole-person count based on the supplier's stated capacity?
- (b) Is a hard exclusion right here?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 1.5 Too many bedrooms

**What the product does.** Removes a property with more than one bedroom above what the household needs, to keep large homes for large families. The council sets the margin (default one).

**What the officer sees.**

> Size fits the household
>
> ⟨n⟩ bedrooms for a household needing ⟨n⟩: kept for larger households

**Legal basis cited.** `Council placement policy (allocation of scarce supply)`

**Our questions.**

- (a) This is a council allocation rule, not a suitability rule. A property that is too large is not unsuitable for the household. Is it lawful to exclude it outright? It matters most for families: see item 1.13, where this rule can be the reason a family ends up in B&B.

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 1.6 Accessible units kept for those who need them

**What the product does.** A property the council marks as reserved for access needs is removed for any household whose access answers (item 3.1) do not include "needs a wheelchair-accessible home" or "needs an adapted bathroom".

**What the officer sees.**

> Accessible unit, matched to the household’s needs
>
> Accessible unit reserved for households who need its adaptations

**Legal basis cited.** `Council placement policy (allocation of scarce supply)`

**Our questions.**

- (a) Is a hard exclusion lawful here, in particular where the only alternative for a family is B&B (item 1.13)?
- (b) Any equality concern with reserving units this way?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 1.7 Safety certificates and inspection

**What the product does.** Every property must have, valid on the date needed: an electrical safety report, an energy performance certificate (band A to E), and a smoke and carbon monoxide alarm check. Also, where relevant: a gas safety certificate (if it has gas); a fire risk assessment (houses in multiple occupation, B&B, shared annexes and council hostels); an HMO licence (houses in multiple occupation); and a council inspection (if the council's policy requires one; the demo council's does). A missing or expired item removes the property. These are required for **every kind of unit**, including B&B and council hostels.

**What the officer sees.**

> ⟨certificate⟩: no record
>
> ⟨certificate⟩: valid to ⟨date⟩ / ⟨certificate⟩: expired ⟨date⟩ / ⟨certificate⟩: on file (⟨reference⟩)
>
> EPC band ⟨band⟩

The certificate names are: "Gas safety certificate", "Electrical safety report (EICR)", "Energy performance certificate", "Smoke and CO alarm check", "Fire risk assessment", "HMO licence", "Council inspection".

**Legal basis cited.** Each item cites its own regulations and the 2012 Order:

- Gas: `Gas Safety (Installation and Use) Regulations 1998; 2012 Order art.3`
- Electrical: `Electrical Safety Standards in the Private Rented Sector (England) Regulations 2020; 2012 Order art.3`
- EPC: `Energy Performance of Buildings Regulations; MEES (band E or better); 2012 Order art.3`
- Alarms: `Smoke and Carbon Monoxide Alarm (England) Regulations 2015 (amended 2022); 2012 Order art.3`
- Fire: `Regulatory Reform (Fire Safety) Order 2005; 2012 Order art.3`
- HMO: `Housing Act 2004 Part 2 (HMO licensing); 2012 Order art.3`
- Inspection: `Council policy: inspection before first use`

**Our questions.**

- (a) **Does article 3 of the Homelessness (Suitability of Accommodation) (England) Order 2012 apply to temporary accommodation at all?** Our unverified understanding is that article 3 lists when accommodation is not suitable for a **private rented sector offer** that ends the main duty, not for interim or other temporary accommodation. If so, these checks may be good practice rather than legal requirements for temporary accommodation, and the citation would be misleading. What should each item cite?
- (b) Several of these regulations apply to landlords of private tenancies. Do they apply to nightly-paid accommodation, B&B, hostels and annexes let on licences? In particular, must a B&B room or a council hostel have an EPC of band E or better and an electrical report, or is the product excluding lawful accommodation?
- (c) Is a hard exclusion right for each item? For example, should an expired certificate on a property the council has just inspected be a warning?
- (d) Are the regulation titles and years correctly stated?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 1.8 Certificate expiring during the stay

**What the product does.** Warns (does not remove) if a certificate is valid on the date needed but expires during the expected stay. Separately, a task goes to the council's supply and compliance staff for any certificate expiring within 60 days, marked urgent if a household is placed there past the expiry date.

**What the officer sees.**

> ⟨certificate⟩ expires ⟨date⟩, during the expected stay
>
> _Task:_ Renew: ⟨certificate⟩ for ⟨property⟩ / Expired: ⟨certificate⟩ for ⟨property⟩ … A household is placed there (case ⟨reference⟩) past that date.

**Legal basis cited.** The warning cites the same text as 1.7. The task cites `Homelessness (Suitability of Accommodation) (England) Order 2012, art.3`.

**Our questions.**

- (a) Is a warning and a task enough, or must the council act (for example move the household) when a certificate lapses during a stay?
- (b) Same question about article 3 as 1.7(a).

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 1.9 Pets and assistance dogs

**What the product does.** If anyone in the household has an assistance dog (from the access questions, item 3.1), or the officer ticks that a pet must be accommodated, properties that do not accept animals are removed.

**What the officer sees.**

> Assistance dog accepted (⟨Adult 1⟩)
>
> ⟨Adult 1⟩ has an assistance dog: not accepted here
>
> Pets accepted / Pets not accepted

**Legal basis cited.** `Council placement policy (assistance dogs must always be accommodated)`

**Our questions.**

- (a) For an assistance dog, is the basis really council policy, or does it come from the Equality Act 2010? Should the citation say so?
- (b) For an ordinary pet, is a hard exclusion appropriate where the officer has decided the pet must be accommodated?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 1.10 Safeguarding exclusion zones

**What the product does.** The officer can mark one or more circular zones (a centre chosen from a list of areas, and a radius of 0.1 to 50 km). Every property inside a zone is removed. The reason for the zone is not entered and never shown.

**What the officer sees.** On the form:

> Reasons stay in the case system
>
> None. Add a zone to rule out every property inside it. Officers see only “inside a safeguarding exclusion zone”.

On each property:

> Inside a safeguarding exclusion zone / Outside safeguarding exclusion zones

**Legal basis cited.** `Code of Guidance ch.17 (risk of violence or abuse); council safeguarding policy`

**Our questions.**

- (a) Is a hard exclusion with no override right? (See also 1.12.)
- (b) Is it acceptable that the record does not say why a property was excluded, beyond "inside a safeguarding exclusion zone"? Would a reviewer or court need more?
- (c) Is the Code of Guidance chapter reference right?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 1.11 Affordability

**What the product does.** The officer enters the most the household can pay each week towards charges that housing benefit does not cover. A property whose weekly charges to the household (meals, heating, service charges, as recorded by the council) exceed that amount is removed. **It does not include the household's extra travel costs**, which the product works out separately (for example bus fares to an existing school, item 13.2) and shows only as a cost.

**What the officer sees.**

> Household pays £⟨amount⟩/week in charges; assessed affordable £⟨amount⟩/week

On the form: "Most the household can pay towards charges (£/week)". If left blank: "Enter what the household can pay towards charges each week, in pounds. Enter 0 if they can pay nothing."

**Legal basis cited.** `Homelessness (Suitability of Accommodation) Order 1996 (affordability)`

**Our questions.**

- (a) Is a single weekly figure entered by the officer an adequate way to apply the affordability test? Our unverified understanding is that the 1996 Order requires the council to consider the household's financial resources and the costs of the accommodation in some detail.
- (b) Should travel costs the household will bear because of the placement count towards affordability?
- (c) Is the citation's title correct, and should it give the SI number?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 1.12 The officer cannot override a failed check

**What the product does.** The officer may choose only among properties that passed every check. There is no way to record "I am placing here despite this check, because …". The only route past the checks is that a family may be placed in B&B when nothing else passes (item 4.3).

**What the officer sees.** If no property passes:

> No available property passes every check.
>
> All ⟨n⟩ properties were checked. Reasons: ⟨counts, for example "3 too few bedrooms, 2 supplier not approved"⟩.

**Legal basis cited.** None specific.

**Our questions.**

- (a) Is it right that the officer cannot override any check? Some checks are legal requirements (if they are), others council policy. Should the policy checks (1.1, 1.2, 1.5, 1.6) allow a recorded override with a manager's approval?
- (b) Does a fixed exclusion the officer cannot override affect whether this is automated decision-making (item 11.1)?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 1.13 Council policy checks can push a family into B&B

**What the product does.** B&B or shared accommodation is offered for a family only if no other property passes every check (item 4.3). The checks include council policy rules (1.1 approved supplier, 1.2 availability confirmed, 1.5 too many bedrooms, 1.6 reserved accessible unit). So a self-contained flat that is physically suitable but one bedroom "too large", or reserved for wheelchair users, or from a supplier off the framework, is removed, and a family may then be offered B&B.

**What the officer sees.**

> No self-contained property passes the checks, so shared accommodation is considered as a last resort. It passes every other check⟨ and is available from ⟨date⟩⟩. ⟨n⟩ of ⟨n⟩ properties were ruled out.

**Legal basis cited.** `Homelessness (Suitability of Accommodation) (England) Order 2003 (B&B and shared facilities for families)`

**Our questions.**

- (a) Our unverified understanding is that the 2003 Order allows B&B for a family only where no other accommodation is available. Is a self-contained property excluded by a council allocation rule "available" for this purpose? If so, the product should not let these rules push a family into B&B.

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

---

## 2. Suitability factors, location and cost

### 2.1 How the score works

**What the product does.** Each property that passes the checks gets a value from 0 to 1 on each factor, from a scale the council sets (for example, a school journey of 15 minutes or less scores 1, 30 minutes 0.8, 45 minutes 0.5, 75 minutes or more 0). The score is the weighted sum, out of 100. Factors that do not apply to this household (for example no school-age children) are left out and their weight is shared among the others. The product then recommends the highest score, subject to the cost tie-break (2.5). It also tests whether the recommendation changes when any one weight moves 20% up or down, and warns of a "close call" if it does.

**What the officer sees** (the recommendation, built from templates):

> ⟨property⟩ is recommended.
>
> It passes every compliance and suitability check⟨ and is available from ⟨date⟩⟩. ⟨n⟩ of ⟨n⟩ properties were ruled out by the checks.
>
> It scores ⟨n⟩/100 for suitability against ⟨n⟩ for ⟨property⟩, the next option. The biggest differences are ⟨for example "the longest school journey (18 min against 42 min, +6.1 points)"⟩.
>
> Close call: the recommendation changes if some weights move by 20% (⟨n⟩ of the tested changes). Check the next option carefully.

On the decision screen:

> The engine recommends; you decide. What you reviewed and your reasons are sealed into the record with the evidence.

**Legal basis cited.** Each factor cites its own (2.2).

**Our questions.**

- (a) Is it defensible for a council to weigh suitability factors numerically like this, provided the officer decides? Is there anything in the case law on suitability that makes a numerical score risky (for example, a reviewer treating the score as the reason)?
- (b) Is the recommendation wording acceptable? In particular, "It passes every compliance and suitability check": a property can pass every check the product makes and still be unsuitable for reasons the product does not know. Should this say "every check this product makes"?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 2.2 The factors and the legal factor each cites

**What the product does.** Uses these factors with these default weights. The council can change the weights and scales; each change is signed off with an equality note (item 12.1).

| Factor (as shown)          | What is measured                                               | Default weight | Legal factor cited (exact text)                                          |
| -------------------------- | -------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------ |
| School journey             | Longest child's public transport journey to school             | 22             | `2012 Order art.2(b): disruption to education`                           |
| Journey to work            | Longest journey to work                                        | 10             | `2012 Order art.2(b): disruption to employment`                          |
| Journey to treatment       | Longest journey to medical treatment                           | 12             | `2012 Order art.2(c): access to medical facilities`                      |
| Journey to care or support | Longest journey to care or support                             | 8              | `2012 Order art.2(b)–(c): caring responsibilities and essential support` |
| Location                   | Tier 1 to 4 (item 2.4)                                         | 18             | `2012 Order art.2(a): distance from the district`                        |
| Facilities                 | Self-contained 1; shared kitchen or bathroom 0.4; B&B 0.15     | 12             | `Code of Guidance ch.17: space and arrangement`                          |
| Condition                  | Council inspection grade A 1; B 0.7; C 0.35; not inspected 0.5 | 10             | `2012 Order art.3 and s210: physical condition`                          |
| Covers the stay            | Share of the expected stay the property is available for       | 8              | `Council policy: avoid further moves`                                    |

**Our questions.**

- (a) Are the article and paragraph references right? Our unverified understanding is that article 2 of the 2012 Order also lists proximity to local services, amenities and transport links. The product has no factor for that. Should it?
- (b) Condition cites article 3, which we query in 1.7(a). Is "s210" (Housing Act 1996, suitability) the better citation?
- (c) A property "not inspected" scores 0.5, higher than grade C (0.35). Is that defensible?
- (d) Are journey times a fair measure for "disruption to education" and "disruption to employment"? (Journeys are planned for a school-term Tuesday to Thursday, arriving by each place's arrive-by time; until the council switches on a timetable service they are estimates from straight-line distance, and labelled so.)

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 2.3 Priority flags that raise weights

**What the product does.** The officer can tick flags that multiply a factor's weight before the weights are rebalanced to 100. Raising one factor's weight lowers the share of the others.

| Flag (as shown on the form) | Hint shown                                                       | Effect                              |
| --------------------------- | ---------------------------------------------------------------- | ----------------------------------- |
| Child protection plan       | raises location and support                                      | Location ×1.5; care or support ×1.3 |
| Ongoing medical treatment   | raises the treatment journey                                     | Treatment ×1.75                     |
| Caring duties               | raises the care journey                                          | Care or support ×1.5                |
| Domestic abuse              | raises support; add an exclusion zone below                      | Care or support ×1.3                |
| Disability                  | raises the treatment journey and asks the access questions above | Treatment ×1.3                      |
| (Per child) exam year       | —                                                                | School ×1.5                         |
| (Per adult) employed        | —                                                                | Work ×1.3                           |

**Legal basis cited.** None beyond the factor's own.

**Our questions.**

- (a) Is it lawful and sensible to adjust weights by flags like these? Several relate to protected characteristics (disability) or to sensitive circumstances (domestic abuse, child protection). See also item 12.1 on the equality duty.
- (b) Is anything missing that the law requires the council to give particular weight to (for example a child's welfare)?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 2.4 Location tiers and out-of-area placements

**What the product does.** Every property gets a location tier: **1** in the council's own district; **2** in a named neighbouring district (the demo council lists five); **3** further away but within 90 minutes by public transport of the household's last settled area; **4** anything else ("out of area"). Tier scores 1, 0.75, 0.35 and 0, weighted 18 of 100. Out of area is **not** excluded. Choosing a tier 4 property needs a manager's approval (item 6.1). An out-of-area property also carries this note:

> Out of area: record why nothing nearer was suitable.

(Until this version it read "Out of area (out of area): …".) Tier labels shown: "In the borough", "Neighbouring borough", "Further away, within reach", "Out of area". A placement outside the district also gets the s208 notice (item 9.1) and this caveat:

> Outside the borough (⟨district⟩): notify ⟨district⟩ within 14 days (Housing Act 1996 s208).

**Legal basis cited.** `2012 Order art.2(a): distance from the district`. The project's planning documents (not the product) mention _Nzolameso_ and _Abdikadir_ as the case law to check against.

**Our questions.**

- (a) Our unverified understanding is that a council must place within its own district so far as reasonably practicable, and must be able to show why it did not. In the product, location is one weighted factor among eight: a well-scoring property out of area can be recommended over a slightly lower-scoring one in the district. Is that compatible with the duty, or should in-district placement be a stronger rule (for example, out-of-area properties shown only when nothing in-district passes, or a required written reason)?
- (b) The note "record why nothing nearer was suitable" is advice only: the product does not require that reason. The manager's approval needs "reasons" of at least 10 characters. Is that enough, or should the product require a specific reason for every out-of-area placement (not only tier 4, but also tiers 2 and 3)?
- (c) Tier 3 is measured by journey time to the household's last settled area, but tiers 1 and 2 by district name, whatever the journey. Is that a fair way to grade "distance from the district"?
- (d) Should the product record the council's published placement policy (or "procurement policy") reference, as we understand the case law expects one?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 2.5 The cost tie-break

**What the product does.** Cost is shown beside the score, never added to it. But among options within 3 points of the top score (the council sets this "band"), the product recommends the one with the lowest public cost. So cost can choose between two options that score nearly the same. It cannot make a property that failed a check eligible.

**What the officer sees** when the tie-break chose the recommendation:

> It scores ⟨n⟩/100 for suitability, within 3 points of ⟨property⟩ (⟨n⟩). The council's rule is that public cost decides between options this close, and ⟨property⟩ costs less.

**Legal basis cited.** None. The council's policy setting.

**Our questions.**

- (a) May a council take cost into account in this way when choosing between suitable options?
- (b) A 3-point gap can hide a real difference on one factor (for example, a much longer school journey offset by better condition). Is a fixed band safe, or should the product refuse the tie-break when any single legally weighty factor (school, treatment) is materially worse?
- (c) Is the wording "public cost decides" acceptable, given the officer decides?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 2.6 "No suitable option"

**What the product does.** When no property passes, the officer records "No suitable option" and must describe the search steps taken (at least 30 characters). This needs a manager's approval (item 6.1), due by 17:00 the next working day. Nothing else happens in the product: it does not prompt any next step for the household.

**What the officer sees.**

> No property passed every check. Record the search steps you took: the council has to be able to show what it did.
>
> Record the search steps taken and escalate to a manager: the council has to be able to show what it did to find suitable accommodation (R (Imam) v Croydon [2023] UKSC 45).

**Legal basis cited.** `R (Imam) v Croydon [2023] UKSC 45`

**Our questions.**

- (a) Is the case cited correctly, and does it support the sentence it is attached to?
- (b) The council's duty to accommodate does not end because the product found nothing on the council's list. Should the product say so, and what should it prompt the officer to do (for example search beyond the list)?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

---

## 3. Access needs and reasonable adjustments

### 3.1 The access questions and when they are asked

**What the product does.** If a person is marked "wheelchair user", six yes/no questions open for that person. If the household has the "Disability" flag and nobody is marked as a wheelchair user, the same questions open for the household as a whole. Nothing is pre-selected and an unanswered question stops the search. For any other household, no access questions are asked.

**What the officer sees** (the six questions, in order):

> Needs a wheelchair-accessible home
>
> Needs step-free access to the home
>
> Needs a ground-floor home or a lift
>
> Needs an adapted bathroom
>
> Has an assistance dog that lives with the household
>
> Has equipment or a carer that could change the bedroom need

If unanswered: "Access needs for ⟨Adult 1⟩: answer “⟨question in lower case⟩”." If a wheelchair user is answered "no" to the first: "⟨Adult 1⟩ uses a wheelchair but is recorded as not needing a wheelchair-accessible home. Check this is right." (a warning only).

**Legal basis cited.** `Equality Act 2010 (reasonable adjustments); Code of Guidance ch.17`

**Our questions.**

- (a) Are these questions adequate for the council's duties? They cover physical access only. Sensory impairments, mental health conditions, learning disabilities and other needs produce no checks.
- (b) The questions open only when "wheelchair user" or the disability flag is ticked. Should they be asked of every household?
- (c) Is "reasonable adjustments" the right Equality Act concept to cite for accommodation suitability, or is it the public sector equality duty, or both?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 3.2 Only a "yes" adds a check

**What the product does.** The property checks use every "yes" answer across the household. Each failed check names whose need it is. A "no" adds nothing. The answers are recorded against the officer who ran the search and when.

**What the officer sees.**

> ⟨Adult 1⟩ needs step-free access: this property does not have it
>
> Step-free access: yes (⟨Adult 1⟩)

(Also "a wheelchair-accessible home", "a ground floor or a lift", "an adapted bathroom".)

**Legal basis cited.** `Equality Act 2010 (reasonable adjustments); Code of Guidance ch.17`

**Our questions.**

- (a) Each access need is a hard exclusion. Is that right, or should some be weighted factors where the need is a preference rather than essential?
- (b) Is naming the person ("Adult 1") in the record acceptable from a data protection point of view (item 14.1)?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 3.3 Equipment or a carer: a warning only

**What the product does.** A "yes" to "Has equipment or a carer that could change the bedroom need" adds a warning. The bedroom count does not change.

**What the officer sees.**

> ⟨Adult 1⟩ has equipment or a carer that could change the bedroom need. The bedroom count does not include it: check the number of bedrooms yourself.

**Legal basis cited.** None.

**Our questions.**

- (a) Is a warning enough, or must the product add a bedroom (see 1.3(c))?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 3.4 Choosing another option as a reasonable adjustment

**What the product does.** When the officer chooses an option other than the recommendation, they must pick a reason from a list and explain it (at least 20 characters). One reason is a reasonable adjustment.

**What the officer sees.** The reasons:

> Household’s informed preference · Information not in the system · Supplier could not confirm on the phone · Safeguarding advice · Reasonable adjustment (Equality Act) · Manager’s instruction · Other

Prompt: "Reviews look at reasons, not scores. Say what you knew and why it outweighed the recommendation."

**Legal basis cited.** `Equality Act` (in the label).

**Our questions.**

- (a) Is the list adequate and fairly worded? Is "Household’s informed preference" a safe phrase?
- (b) Is the prompt "Reviews look at reasons, not scores" accurate?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

---

## 4. Families in B&B or shared accommodation (the six-week rule)

### 4.1 Who counts as a family

**What the product does.** A household counts as a "family" for this rule if anyone in it is recorded as a child (the form allows a child to be up to 17), or is under 16, or is marked pregnant.

**What the officer sees.** On the form, each person is "adult" or "child", with an age, and a "Pregnant" tick. Adults must be 16 or over; children under 18.

**Legal basis cited.** `Homelessness (Suitability of Accommodation) (England) Order 2003 (B&B and shared facilities for families)`

**Our questions.**

- (a) Does this match who the 2003 Order protects? Our unverified understanding is that it covers applicants who are pregnant, or with whom dependent children live or might reasonably be expected to live. The product cannot tell whether a 16- or 17-year-old is "dependent", nor whether a child who does not live with the household full time is covered.
- (b) Should a household with a pregnant member but no children get the school, GP and health visitor notification (item 8)? Today it does not.

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 4.2 What counts as B&B or shared accommodation

**What the product does.** A property counts as shared accommodation if it is marked not self-contained, or as B&B, or as a "shared annex". This includes a council hostel that is not self-contained, and any other unit marked not self-contained. The product makes no distinction by who owns or manages the accommodation.

**What the officer sees** (the check, for a family):

> Shared facilities (B&B): unsuitable for a family unless nothing else is available, and then for no more than 6 weeks
>
> Shared facilities (council hostel, not self-contained): unsuitable for a family unless nothing else is available, and then for no more than 6 weeks

The words in brackets name the unit's type: "B&B", "shared annex", "council hostel, not self-contained", "private sector lease, not self-contained" or "nightly-paid unit marked not self-contained" (`sharedKind` in `gates.ts`). Until this version every shared unit that was not a B&B was called a "shared annex", including a council hostel.

**Legal basis cited.** `Homelessness (Suitability of Accommodation) (England) Order 2003 (B&B and shared facilities for families)`

**Our questions.**

- (a) Our unverified understanding is that the 2003 Order defines B&B narrowly (commercially provided accommodation with shared facilities) and excludes accommodation owned or managed by the council, a registered provider or a voluntary organisation. If so, the product applies the six-week rule to accommodation the Order does not cover (council hostels, some annexes). Should it? Or should the product treat those as a separate council policy, with its own wording?
- (b) Conversely, is there shared accommodation the Order covers that the product would miss?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 4.3 B&B only as a last resort

**What the product does.** For a family, a shared property fails the check above. If, and only if, no property at all passes every check, the shared properties that failed **only** this check are put back as options, marked "last resort". The officer must then record an emergency reason and a move-on plan (item 5), and a manager must approve (item 6).

**What the officer sees.**

> Last resort: no self-contained option passes. Shared facilities (B&B): unsuitable for a family unless nothing else is available, and then for no more than 6 weeks
>
> Shared facilities for a family: start the 6-week clock and keep searching for self-contained accommodation.

**Legal basis cited.** As 4.2.

**Our questions.**

- (a) "Nothing else passes" is judged only against the council's own list in the product. Is that a fair test of "no other accommodation available"? (See also 1.13.)
- (b) An out-of-area self-contained property always beats an in-borough B&B. Is that the right order?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 4.4 When the six weeks start and how days are counted

**What the product does.** The placement page counts "days used": the number of nights since the start, so 0 on the day of arrival. The limit is 42 days; the household is shown as over the limit from day 43. If the household moves out, the count stops at the move-out date.

One function (`sixWeekLimit` in `placement.ts`) gives the limit date to every place that shows it: the day counter, the "Move the family out of shared accommodation" deadline, the "Six-week limit" line with the move-on plan in the record and the case note, the tasks, and the latest allowed "Move on by" date. Until a move-in is recorded the limit is **provisional**: it is counted from the **planned start date** and labelled as provisional. Once a move-in is recorded it is counted from the **move-in date**, everywhere. The sealed decision keeps the date it was worked out with at the time (from the planned start); the screens and exports show the current one, and say which date it is counted from.

**Worked example (invented dates).** Planned start Monday 2 November 2026; the family actually moves in Wednesday 4 November.

| When                         | Every view shows the limit as                                                                        |
| ---------------------------- | ---------------------------------------------------------------------------------------------------- |
| Before the move-in           | 14 Dec 2026 (provisional: counted from the planned start, 2 Nov 2026, until the move-in is recorded) |
| Once the move-in is recorded | 16 Dec 2026 (counted from the move-in on 4 Nov 2026)                                                 |

At the decision (before any move-in) the latest allowed "Move on by" date is the provisional one, 14 December, and the screen says so.

With move-in on 2 November, the counter shows "42 of 42 days used in shared accommodation" on 14 December (by then the family has spent 42 nights there: the nights of 2 November to 13 December inclusive) and "Over the limit: 43 days used of 42" from 15 December.

**What the officer sees.**

> ⟨n⟩ of 42 days used in shared accommodation
>
> Over the limit: ⟨n⟩ days used of 42
>
> Six-week limit ⟨date⟩ (provisional: counted from the planned start, ⟨date⟩, until the move-in is recorded)
>
> Six-week limit ⟨date⟩ (counted from the move-in on ⟨date⟩)
>
> _(at the decision)_ No later than ⟨date⟩: the six-week limit counted from the planned start. It is provisional until the move-in is recorded, then counted from that date.

**Legal basis cited.** `Homelessness (Suitability of Accommodation) (England) Order 2003: no more than 6 weeks`

**Our questions.**

- (a) From which date does the six-week period run: the date the accommodation is made available, the date the family actually moves in, or another date?
- (b) Is "six weeks" 42 nights, and is a family that is still there on the 43rd day (first night after 42) in breach? Or should the count be inclusive of the arrival day, making the breach a day earlier?
- (c) Before the household moves in, is it right to show a provisional limit counted from the planned start, and is a move-on date set against that provisional limit at the decision acceptable when the move-in is later?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 4.5 Moves between B&Bs: the count restarts

**What the product does.** Each placement has its own counter. A family moved from one B&B to another B&B starts again at day 0 in the new placement. Earlier stays in shared accommodation, whether in this product or before it, are not added.

**What the officer sees.** The counter on each placement separately.

**Legal basis cited.** As 4.4.

**Our questions.**

- (a) Our unverified understanding is that the 2003 Order limits a family to six weeks in total across one or more periods. If so, the product's count is wrong for any family moved between shared placements, and the product should add up every period. Is that right? Which periods count (for example, only those under the current application)?
- (b) Is there any exception in the Order the product should know about (for example where the family has been offered suitable self-contained accommodation and chosen to stay)?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 4.6 What the product says and does at and after the limit

**What the product does.** Creates tasks: a move-on review every 7 days for the plan's owner; on day 28 the team manager; on day 35 urgent; on day 42 the head of service. Each opens a week before it is due. From day 43 the record shows the breach. It does not stop anything or tell the household.

**What the officer sees.**

> Week ⟨n⟩ move-on review: ⟨property⟩
>
> Day 28 in shared accommodation: manager to review the move-on plan (⟨property⟩)
>
> Urgent: 7 days left before the six-week limit (⟨property⟩)
>
> Last day of the six-week limit: head of service to act before the family goes over it (⟨property⟩)
>
> Over the limit: ⟨n⟩ days used of 42. The dates come from the sealed move-in record, so the breach cannot be lost.

Statements of law shown to the officer:

> The law allows a family no more than 6 weeks here. Record why there is no alternative tonight, and who will move them on, by when. _(decision screen)_
>
> Families may stay in B&B or shared accommodation for no more than six weeks. _(placement page)_

**Legal basis cited.** `Homelessness (Suitability of Accommodation) (England) Order 2003: no more than 6 weeks`

**Our questions.**

- (a) Are the two statements of law accurate? They omit the "only where no alternative" condition, and they apply them to all shared accommodation (see 4.2).
- (b) The task on day 42 now says "Last day of the six-week limit: head of service to act before the family goes over it", because the product treats day 43 as the first day over the limit (see 4.4). It used to say "act on the breach". Is the new wording right?
- (c) Is there anything the product should do or say when the limit is reached, beyond tasks for staff: for example prompt the officer to tell the household, or to record the reason for the breach?
- (d) Is "the breach" an appropriate word for the product to use in a record that may be disclosed?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 4.7 Approving a planned stay beyond six weeks

**What the product does.** If the household's expected stay is longer than 42 nights when a family is placed in shared accommodation, the decision raises an extra exception, "Planned stay beyond the six-week limit for shared accommodation". A manager can approve it like any other.

**What the officer sees.**

> Planned stay beyond the six-week limit for shared accommodation

**Legal basis cited.** None separately.

**Our questions.**

- (a) Should the product allow a manager to approve a plan that, on its face, breaches the Order? Or should it refuse, and require the expected stay to be no longer than the limit?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 4.8 The Ombudsman remedy figure

**What the product does.** Shows a cost risk when a family's planned stay in shared accommodation runs beyond six weeks.

**What the officer sees.**

> Stay planned beyond the 6-week limit for families in shared accommodation: Ombudsman remedies are typically £100–£200 a week over the limit (about £⟨n⟩–£⟨n⟩ if the stay runs to plan).

**Legal basis cited.** None. We do not know where the £100 to £200 figure came from; it was in the desk research and is unverified.

**Our questions.**

- (a) Is this figure accurate and safe to show? Should it be removed, or cited?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

---

## 5. The emergency reason and move-on plan

### 5.1 The emergency reason

**What the product does.** When a family is placed in shared accommodation, the officer must choose a reason from a list and explain in their own words (at least 20 characters). Both are sealed in the record.

**What the officer sees.** Field "Why shared accommodation", with:

> Nothing self-contained was available · Out-of-hours emergency: the household needed somewhere tonight · Immediate safeguarding risk at the current address · A medical need means staying near treatment · Other

Field "The emergency, in your own words", with the example: "For example: excluded by family at 23:00; rang every approved supplier; nothing self-contained free tonight."

**Legal basis cited.** As 4.2.

**Our questions.**

- (a) Are these reasons lawful grounds for placing a family in B&B? Two of them ("Immediate safeguarding risk", "A medical need means staying near treatment") are reasons for a location, not for a lack of alternatives. Does the Order allow them?
- (b) What must the record show to evidence that no alternative was available?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 5.2 The move-on plan

**What the product does.** The officer must record a date to move by (not before the start, and no later than start plus 42 days), the route being pursued, and a named member of staff who owns the plan.

**What the officer sees.** Fields "Move on by" (hint: "No later than ⟨date⟩."), "Route being pursued", "Who owns the move-on plan". Routes:

> Self-contained temporary accommodation · A leased property (PSL) · A social housing offer · A private rented home · Supported housing · Other

Shown afterwards: "Move by ⟨date⟩ to ⟨route⟩. Owner: ⟨name⟩."

**Legal basis cited.** As 4.2.

**Our questions.**

- (a) Is a plan of this kind something the law requires, good practice, or neither? Is anything missing from it?
- (b) At the decision the latest allowed date is the provisional limit, counted from the planned start, because no move-in has happened yet; the screen says so (see 4.4(c)).

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

---

## 6. Manager approval and the out-of-hours route

### 6.1 Decisions that need a manager's approval

**What the product does.** These decisions are "exceptions" and need a manager's approval before the booking can go ahead. The council may switch off any except the first.

> A family in B&B or shared accommodation (last resort) _(always; cannot be switched off)_
>
> Out of area (tier 4)
>
> Not the recommended option
>
> Planned stay beyond the six-week limit for shared accommodation
>
> No suitable option found

**What the officer sees** before recording the decision:

> This decision needs a manager’s approval
>
> The property is held for 24 hours while a manager decides. Provider confirmation, the offer and move-in wait for approval, unless the household cannot wait: then use “Placed out of hours, approval to follow” on the record.

**Legal basis cited.** `Council placement policy: exceptions need a manager’s approval`

**Our questions.**

- (a) Is any of these approvals a legal requirement (rather than council governance)? Should any other decision need one (for example placements in tiers 2 and 3, or into a property with a warning)?
- (b) Is it right that a decision to choose a property other than the recommendation always needs approval? Could that discourage officers from departing from the recommendation (see 11.3)?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 6.2 Who may approve, and how

**What the product does.** A team manager or the head of service may approve or reject, with reasons (at least 10 characters). Nobody may approve their own decision. Housing officers, out-of-hours officers, compliance staff, auditors and system administrators cannot approve. Approval and rejection are both sealed records. The approval task is due when the 24-hour hold ends (for "no suitable option", 17:00 the next working day). If no one approves within the hold, the property is released.

**What the officer and manager see.**

> This decision raised exceptions that a manager or the head of service must approve. The deciding officer cannot approve it.
>
> You recorded this decision, so another manager must approve it.
>
> Reject (releases the hold)

**Legal basis cited.** As 6.1.

**Our questions.**

- (a) Who in a council may lawfully approve these decisions? Does that depend on the council's scheme of delegation, and should the product record the approver's delegated authority?
- (b) Is it acceptable that an approval never given simply lets the hold lapse, with no recorded decision?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 6.3 "Placed out of hours, approval to follow"

**What the product does.** For a decision awaiting approval, any officer who can act on placements may mark it "placed out of hours, approval to follow", giving a reason (at least 20 characters). The booking can then go ahead at once: provider confirmation, offer and move-in are unblocked. An urgent task goes to the managers, due 10:00 UK time on the next working day (Monday to Friday; bank holidays are not counted). The record says so prominently.

The route is **not blocked during working hours** (09:00 to 17:00, Monday to Friday). If it is used then, the record says so.

The route can be used for **any** exception, including "Not the recommended option" and "Out of area".

**What the officer sees.**

> Placed out of hours, approval to follow
>
> Only for a household that cannot wait for a manager. It is shown prominently on this record and a manager must approve by 10:00 the next working day.
>
> The provider confirmation, offer and move-in are unblocked now. An urgent task goes to the managers’ queue, due 10:00 the next working day.
>
> Why the household could not wait for a manager

On the record afterwards:

> ⟨officer⟩ went ahead without a manager’s approval on ⟨date and time⟩: “⟨reason⟩” A manager must approve or reject by ⟨time⟩ on ⟨date⟩. **This route was used during working hours.** _(the last sentence only if it was)_

Manager's task:

> Placed out of hours: approve or reject the exception for ⟨case⟩
>
> The officer used “placed out of hours, approval to follow”. The family may already be there.

**Legal basis cited.** `Council placement policy: exceptions need a manager’s approval`

**Our questions.**

- (a) Is acting first and approving afterwards lawful, and under what conditions? Does the answer differ by exception (for example a family in B&B, where the Order's "no alternative" test must be met at the time of placing)?
- (b) Is 10:00 the next working day a reasonable deadline? Must bank holidays count?
- (c) Should the route be limited: to out-of-hours officers, to out-of-hours times, or to particular exceptions?
- (d) The product assumes the decision is recorded in it when the household is placed. An officer who places a household at 02:00 and records it the next morning cannot record a move-in date before the decision time (the product refuses: "The move-in date cannot be before the decision."). Does that matter legally, for example for the six-week count (4.4)?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 6.4 Rejection after the family has moved in

**What the product does.** If a manager rejects the exception before move-in, the placement is cancelled and the property released. If the family already moved in under the out-of-hours route, they stay where they are and the deciding officer gets an urgent task to arrange a move.

**What the officer sees.**

> Arrange a move: the exception for ⟨property⟩ was rejected
>
> ⟨manager⟩ rejected the exception: “⟨reasons⟩” The family moved in under the out-of-hours route.

In the history: "Rejected by a manager. Exceptions: ⟨list⟩. Reasons: “⟨reasons⟩”". Before move-in, the placement then reads: "**Cancelled.** Exception rejected by ⟨manager⟩: ⟨reasons⟩ (⟨manager⟩, ⟨date and time⟩)."

**Legal basis cited.** As 6.1.

**Our questions.**

- (a) Does a manager's rejection after move-in have any legal effect on the household? What must the household be told, and by when? The product produces nothing for them.
- (b) Is the task due date (17:00 the next working day) appropriate?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

---

## 7. Hold, offer, acceptance and refusal

### 7.1 The booking steps and what each records

**What the product does.** A decision that chooses a property starts a placement, held for 24 hours. The steps, in order, and what each must record (who and when are always recorded from the signed-in person and the clock):

| Step               | From                        | What the officer must enter                                                                                                  |
| ------------------ | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Provider confirmed | Held                        | Name of the person at the provider, and their booking reference                                                              |
| Offered            | Provider confirmed          | How the offer was made: In person, By phone, In writing. Optional note                                                       |
| Accepted           | Offered                     | Optional note                                                                                                                |
| Refused            | Offered                     | The household's reason in their words (at least 10 characters)                                                               |
| Moved in           | Accepted                    | The date (not in the future, not before the decision)                                                                        |
| Moved out          | Moved in                    | The date, why, and where they went: A settled home, Other temporary accommodation, Left without saying where, Somewhere else |
| Cancelled          | Any step before moving in   | A reason (at least 10 characters)                                                                                            |
| Hold expired       | Held, when the 24 hours end | Nothing: the property is free again                                                                                          |

**What the officer sees** in the history (each a sealed record):

> Provider confirmed the booking: ⟨name⟩, reference ⟨reference⟩.
>
> Offered to the household (⟨in person / by phone / in writing⟩).⟨ Note: “⟨note⟩”⟩
>
> The household accepted the offer.⟨ Note: “⟨note⟩”⟩
>
> The household moved in on ⟨date⟩.
>
> The household moved out on ⟨date⟩. Reason: ⟨reason⟩. Went to: ⟨destination⟩⟨ (⟨note⟩)⟩.
>
> Placement cancelled: ⟨reason⟩

If the hold lapses: "Nobody recorded the provider’s confirmation before the hold ended at ⟨time⟩ on ⟨date⟩, so the property is free for other cases."

**Legal basis cited.** None.

**Our questions.**

- (a) Does anything in these steps carry legal weight that the product should record more carefully (for example the date accommodation is "made available")?
- (b) Is "Left without saying where" acceptable wording for the record?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 7.2 The offer: what the household is told

**What the product does.** Records only how the offer was made, and an optional note. It does not record what the household was told (about the accommodation, its suitability, the consequences of refusing, or any right to a review). It does not record which duty the accommodation is offered under (interim duty, main duty, or another). It produces no offer letter.

**What the officer sees.** "How the offer was made" (In person / By phone / In writing) and "Note (optional)".

**Legal basis cited.** None.

**Our questions.**

- (a) What must an offer of temporary accommodation contain, and must it be in writing? Does that differ by duty?
- (b) Should the product require the officer to record which duty applies, and that the household was told the consequences of refusal and their review rights? (The s208 draft in 9.1 asks the officer to fill the duty in by hand: "interim / main housing duty (confirm from the case)".)
- (c) Is an offer "By phone" ever enough?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 7.3 Refusal: what is recorded and said

**What the product does.** Records the household's reason in their own words, ends the placement (the property is released) and sends a task to the team manager queue, due 17:00 the next working day. The product **deliberately draws no conclusion** about suitability, the council's duty, or the household. The officer can run a new search for the same case.

**What the officer sees.**

On the form:

> The household’s reason, in their words
>
> Recorded as said. A manager reviews every refusal; this product draws no conclusion from it.

In the history and the record:

> The household refused the offer. Their reason: “⟨reason⟩” Sent to a manager for review.
>
> **Refused.** The household said: “⟨reason⟩” Recorded by ⟨officer⟩, ⟨date and time⟩.

The manager's task:

> Review the household’s refusal of ⟨property⟩
>
> The household said: “⟨reason⟩” Recorded by ⟨officer⟩. This product records the refusal and draws no conclusion from it.

**Legal basis cited.** `Council placement policy: refusals are reviewed by a manager`

**Our questions.**

- (a) Is this wording safe? Does any of it imply a conclusion (for example that the duty has ended, or that the refusal was unreasonable)?
- (b) What should the product record so that a council decision made later, outside the product, is not undermined? For example: that the household was told the consequences of refusal; whether they asked for a review of suitability; the officer's own view.
- (c) Should the product prompt the officer to tell the household anything in writing after a refusal?
- (d) A refusal can be recorded only after an offer. Is there a case where a household refuses before a formal offer that the product should handle?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 7.4 Cancellation and changing the planned end

**What the product does.** An officer may cancel a placement at any step before move-in, with a reason. They may change the planned end of a live stay, with a reason, if the property is free for the new dates. Neither is approved by anyone.

**What the officer sees.** "Why the placement is cancelled"; "New planned end" and "Reason". History: "Planned end changed from ⟨date⟩ to ⟨date⟩: ⟨reason⟩".

**Legal basis cited.** None.

**Our questions.**

- (a) Does either step need a decision the household must be told about, or a manager's approval?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

---

## 8. Consent to tell the school, GP and health visitor

The product treats the notification to a child's school, GP and health visitor (item 9.3) as needing the household's consent.

### 8.1 When consent is asked, and who may give it

**What the product does.** When a placement is made for a household with at least one person recorded as a child, the officer must record one of: consent given, consent refused, or not asked yet. Nothing is pre-selected. For "given" or "refused" the officer chooses **which adult** answered, from every household member recorded as an adult (anyone aged 16 or over), and how they asked (in person, by phone, in writing). A "no suitable option" decision places nobody, so consent is not asked.

**What the officer sees.**

> Consent to tell the children’s school, GP and health visitor
>
> Ask an adult in the household. Record who answered and what they said, or why you have not asked yet. Nothing is filled in for you.
>
> What did the household say?
>
> Consent given _(help text:)_ The adult you name below agreed. The notifications are drafted for you to send.
>
> Consent refused _(help text:)_ The adult you name below said no. No notification is drafted, and the record says so.
>
> Not asked yet _(help text:)_ You could not ask yet. Say why: you get a task to ask within 7 days.
>
> Which adult gave consent / Which adult refused _(each adult listed as, for example, "Adult 1, aged 34")_
>
> The record and the notifications will say consent was given by ⟨Adult 1⟩.
>
> How you asked: In person · By phone · In writing

If nothing is chosen: "Record whether an adult in the household consents to the council telling the children’s school, GP and health visitor."

Until this version the screen said "Ask a parent" and "What did the parent say?" while letting any adult be chosen. The product records no relationships, so it no longer calls the person a parent; the drafts say "With the consent of ⟨Adult 1⟩ (an adult in the household)".

**Legal basis cited.** `Housing Act 1996 s213AA (Children’s Wellbeing and Schools Act 2026), in force 1 Sep 2026: notify within 14 days, with consent`

**Our questions.**

- (a) **Is consent required by s213AA at all**, and if so whose: the applicant, a parent, anyone with parental responsibility, the child (for an older child)? The product accepts any adult in the household (anyone 16 or over), including a 16-year-old sibling or a grandparent, and now says so rather than calling them a parent. Should it record the person's relationship to the children, or limit who may be chosen?
- (b) Is one consent for all recipients and all children right, or must it be given per child, or per recipient (school, GP, health visitor separately)?
- (c) Is a consent given by phone, recorded by the officer, sufficient evidence?
- (d) Is the wording of the screen right?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 8.2 "Not asked yet" and the 7-day follow-up

**What the product does.** If consent was not asked, the officer must say why (at least 10 characters). A task to ask is due at 17:00 seven days after the placement start. This is the product's own practice, not a legal deadline.

**What the officer sees.**

> Why consent has not been asked yet
>
> For example: placed at 02:00 and the adults were asleep; will ask at the morning visit.
>
> _Task:_ Ask an adult in the household for consent to notify the school, GP and health visitor

**Legal basis cited.** `Council practice: ask within 7 days so the s213AA notice can still go within 14 days`

**Our questions.**

- (a) Is 7 days reasonable? If consent is given on day 13, can the notice still go in time?
- (b) If consent is never obtained, does the duty to notify fall away, or does the council have to do something else?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 8.3 Refused consent, and later changes

**What the product does.** If consent is refused, no notice is drafted and the deadline reads "Consent refused: do not notify the school, GP or health visitor". Consent can be changed later; each change is a new sealed record that points to the decision, which is never edited. Once a placement has ended without the household moving in (refused, cancelled, or the hold lapsed), consent can no longer be changed on it: nobody is notified of a move that did not happen, and the product says so instead of offering the button.

**What the officer sees.**

> Consent was refused by ⟨Adult 1⟩, so no notification is drafted.
>
> Record a change to consent
>
> This adds a new sealed record that points to this decision. The decision itself is never edited.

On a placement that ended before the household moved in:

> ⟨The household refused this placement / This placement was cancelled / The hold on this placement lapsed⟩ and the household did not move in, so nobody is notified and consent can no longer be changed here. If the household is placed again, record consent on that decision.

**Legal basis cited.** As 8.1.

**Our questions.**

- (a) Is "do not notify" correct when consent is refused, or are there circumstances (for example safeguarding) where the council must or may notify anyway? Should the product say so?
- (b) If consent is withdrawn after a notice was sent, should the product prompt anything?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

---

## 9. The two notices the product drafts

The product drafts each notice as plain text in a box with a "Copy text" button. The officer sends it by their own means. The product records the deadline as a task, which the officer closes by saying what was done and giving a reference.

### 9.1 The s208 notice to another council: content

**What the product does.** When the property is outside the council's own district, the product drafts a notice to the council for that district.

**What the officer sees** (the full draft; ⟨⟩ marks what the product fills in):

```text
To: Housing Department, ⟨district⟩ Council
Notice under section 208 of the Housing Act 1996

⟨placing council's name⟩ has secured accommodation under Part 7 of the Housing Act 1996 for the household below, in your district.

Applicant: [name from the case system]
Household: ⟨n⟩ adult(s)⟨ and ⟨n⟩ child(ren) (ages ⟨ages, comma separated⟩)⟩
Address: ⟨full address of the property⟩
Accommodation made available from: ⟨placement start date⟩
Function: interim / main housing duty (confirm from the case)
Our reference: ⟨case reference⟩

Contact: ⟨deciding officer's name⟩, ⟨their role⟩, ⟨placing council's name⟩
```

Example as an officer would see it (invented household and property):

```text
To: Housing Department, Redbridge Council
Notice under section 208 of the Housing Act 1996

Demo Borough Council has secured accommodation under Part 7 of the Housing Act 1996 for the household below, in your district.

Applicant: [name from the case system]
Household: 1 adult and 2 children (ages 9, 6)
Address: Flat 2, 10 Example Road, Ilford
Accommodation made available from: 2 Nov 2026
Function: interim / main housing duty (confirm from the case)
Our reference: DB-2026-0412

Contact: Sam Example, Temporary accommodation officer, Demo Borough Council
```

"[name from the case system]" and "interim / main housing duty (confirm from the case)" are printed exactly like that: the officer must replace them by hand. The product holds no names and does not know which duty applies.

**Legal basis cited.** `Housing Act 1996 s208: notice to the receiving authority within 14 days`

**Our questions.**

- (a) Does the notice contain everything s208 requires, and nothing it should not? Our unverified understanding is that the notice must give the applicant's name, the number and description of the household, the address, the date the accommodation was made available, and which function the council is exercising.
- (b) Is "Accommodation made available from" right to use the planned start date rather than the move-in date?
- (c) Is the children's ages a necessary detail?
- (d) Should the product refuse to show the draft until the duty and the name have been filled in?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 9.2 The s208 notice: when it is triggered and timed

**What the product does.** Triggers the notice whenever the property's district differs from the council's own (so neighbouring boroughs too). Sets a deadline 14 days after the planned start date, shown as a task for the deciding officer, due at 17:00 that day. If the placement is refused, cancelled or the hold lapses, the task closes with a note saying why, no draft is offered ("No notice is drafted: this placement did not go ahead." with the reason and record number), and the deadline stays in the deadlines table struck through and marked "No longer applies", with the reason (`deadlinesNow` and `noticesOf` in `audit/notices.ts`). The same applies to the s213AA notification, the six-week deadline and the availability deadline. The review-request window (item 10.1) is left as it was sealed, because whether it still matters after a refusal is a question for you (10.1(d)).

**What the officer sees.**

> Notify ⟨district⟩ of the placement

(shown in the deadlines table with its due date, and as a task)

**Legal basis cited.** `Housing Act 1996 s208: notice to the receiving authority within 14 days`

**Our questions.**

- (a) From which date do the 14 days run?
- (b) Must a notice be given if the household never moved in (refused, cancelled)?
- (c) Must it be given for every placement outside the district, however short?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 9.3 The s213AA notification to school, GP and health visitor: content

**What the product does.** For a placement of a household with children, and only once consent is recorded as given, the product drafts **one notification per recipient**: one for each school recorded for the children, listing only that school's pupils; one for the children's GP practice; and one for the health visitor. It does not name a GP practice or health visitor, because it holds no record of them, and it says so to the officer ("This system records no GP practice or health visitor: find them from the case system."). It does not name the children: it leaves a placeholder for their names, with their ages.

**What the officer sees** (the draft to one school; ⟨⟩ marks what the product fills in):

```text
To: ⟨school name⟩
Notification of a temporary accommodation placement (Housing Act 1996 s213AA)

With the consent of ⟨person recorded as answering⟩ (an adult in the household), recorded ⟨date⟩, ⟨placing council's name⟩ tells you that a pupil at your school has been placed with their family in temporary accommodation from ⟨placement start date⟩.
Pupil: [name from the case system], aged ⟨age⟩
New address: ⟨full address of the property, or the withheld wording in 9.5⟩
Our reference: ⟨case reference⟩
Contact: ⟨deciding officer's name⟩, ⟨placing council's name⟩
```

(With more than one pupil at the school: "pupils at your school have been placed …" and "Pupils: [names from the case system], aged ⟨ages⟩".)

The drafts to the GP practice and the health visitor:

```text
To: the children's GP practice [from the case system: not recorded here]
Notification of a temporary accommodation placement (Housing Act 1996 s213AA)

With the consent of ⟨person recorded as answering⟩ (an adult in the household), recorded ⟨date⟩, ⟨placing council's name⟩ tells you that the family has been placed in temporary accommodation from ⟨placement start date⟩.
Children: [names from the case system], aged ⟨every child's age⟩
New address: ⟨as above⟩
Our reference: ⟨case reference⟩
Contact: ⟨deciding officer's name⟩, ⟨placing council's name⟩
```

(the health visitor's begins "To: the health visitor for the family [from the case system: not recorded here]".)

For a record made under an earlier version of the product, where consent was a tick-box, the consent line reads "With the consent recorded under an earlier version of this system (who gave it was not recorded)".

Example (invented; the draft to one of two schools):

```text
To: Example Primary School
Notification of a temporary accommodation placement (Housing Act 1996 s213AA)

With the consent of Adult 1 (an adult in the household), recorded 2 Nov 2026, Demo Borough Council tells you that pupils at your school have been placed with their family in temporary accommodation from 2 Nov 2026.
Pupils: [names from the case system], aged 9, 4
New address: Flat 2, 10 Example Road, Ilford
Our reference: DB-2026-0412
Contact: Sam Example, Demo Borough Council
```

Until this version the product drafted one text for all recipients, listing every school, so the GP and health visitor saw every school and each school saw the others.

**Legal basis cited.** `Housing Act 1996 s213AA (Children’s Wellbeing and Schools Act 2026), in force 1 Sep 2026: notify within 14 days, with consent`

**Our questions.**

- (a) What must the notification contain? Must it identify each child by name?
- (b) The product now sends each recipient only what concerns it (a school sees only its own pupils; the GP practice and health visitor see every child's age). Is that the right split, or should the health visitor see only children under five, for example?
- (c) Is the wording right ("With the consent of ⟨person⟩ (an adult in the household) …")?
- (d) Who are the right recipients: is it the school, GP and health visitor, or a different or longer list?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 9.4 The s213AA notification: timing and the law cited

**What the product does.** Sets a deadline 14 days after the planned start date. The task to send it appears only once consent is given. If consent is not yet asked, the deadline reads "Notify the children's school(s), GP and health visitor, if consent is given".

**Legal basis cited.** `Housing Act 1996 s213AA (Children’s Wellbeing and Schools Act 2026), in force 1 Sep 2026: notify within 14 days, with consent`

**Our questions.**

- (a) **Please check this citation with particular care.** The section number, the amending Act's name and year, the commencement date (1 September 2026), the 14-day period and the consent requirement all come from unverified research. We could not open the Act.
- (b) From which date do the 14 days run?
- (c) Does the duty apply to a household with a pregnant member and no children (see 4.1(b)), or to children aged 16 or 17?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 9.5 The new address in both notices, where the household fled abuse

**What the product does.** Where the household has the "Domestic abuse" flag or a safeguarding exclusion zone, both drafts **leave the address out by default** and the placement page warns the officer:

> **The household has a safeguarding flag** (a domestic abuse flag and a safeguarding exclusion zone). The new address is left out of the notice to the receiving council. The draft tells the recipient how to ask for it. Include it only if you are sure it is safe to send.

The address line in the draft then reads:

> Address: withheld. The household has a safeguarding flag, so the address is not included in this draft. To obtain it, contact ⟨deciding officer's name⟩, ⟨placing council's name⟩, quoting our reference ⟨case reference⟩.

The officer can put the address in, separately for each notice (the s208 notice; the s213AA notifications), only by a deliberate step: "Include the address in …", with a reason of at least 20 characters ("Why the recipient needs the address, and how you checked it is safe"). That choice is a sealed record with their name and the time, shown on the placement page and in the audit pack. Nothing is sent by the product either way.

**Legal basis cited.** None.

**Our questions.**

- (a) Must the address be included in either notice? If so, in which circumstances may it be withheld, and is "withheld by default, included by a recorded choice" the right safeguard?
- (b) Should the product ever refuse to include it?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

---

## 10. Review rights and decision letters

### 10.1 The review window shown to officers

**What the product does.** Every placement shows a deadline 21 days after the **placement start date**, labelled as the last day for the household to ask for a review of suitability. It is information for officers only: there is no task, and nothing tells the household. After the date it reads "window closed".

**What the officer sees.**

> Last day for the household to ask for a suitability review

**Legal basis cited.** `Housing Act 1996 s202: review request within 21 days of the decision`

**Our questions.**

- (a) **Does a statutory review of suitability apply to this accommodation at all?** Our unverified understanding is that s202 gives a review of the suitability of accommodation offered under certain duties (such as the main duty), but not of interim accommodation, which can be challenged only by judicial review. The product does not know which duty applies. If so, the product shows a right that may not exist.
- (b) Where a review right exists, the product counts 21 days from the placement start, but the citation says "of the decision". Our unverified understanding is that the period runs from when the household is **notified** of the decision. Which date should it use?
- (c) Is "window closed" safe, given that a council may accept a late request?
- (d) When the household refuses the offer, or the placement is cancelled or its hold lapses before anyone moves in, the product stops showing the notices and the six-week deadline as applying, but leaves this review deadline as it was. Should it? (A household may want a review of the suitability of an offer it refused.)

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 10.2 Telling the household about review

**What the product does.** Nothing. The household is never told of any review right by the product.

**Our questions.**

- (a) Must the household be told, in writing, of a right to request a review (where one exists)? If so, should the product draft that notice, and what must it say?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 10.3 The statutory decision letter the product does not produce

**What the product does.** It produces no letter to the household: no decision on the application, no letter offering the accommodation, no letter on suitability, and no letter after a refusal. The council's case system or officers produce these today.

**Our questions.**

- (a) Should the product produce any of these? Which would add most value, and which carry most legal risk if a template is wrong?
- (b) For any it should produce: what must it contain (reasons, review rights and time limits, consequences of refusal, where to get advice)?
- (c) If it should not, should the product remind the officer that a letter is required, and when?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

---

## 11. Automated decision-making safeguards

### 11.1 Decision support or automated decision-making?

**What the product does.** The product calls itself decision support: an officer must make and record every decision. But the checks in section 1 remove properties automatically, and the officer cannot choose a property that failed a check (item 1.12). The officer sees every removed property and why. The product uses health and disability information (access needs, ongoing treatment, disability flag, pregnancy).

**What the officer sees.**

> The engine recommends; you decide. What you reviewed and your reasons are sealed into the record with the evidence.

The audit pack and PDF:

> Decision support only: the officer named below made the decision.

**Legal basis cited.** In the product's documents, not on screen: "UK GDPR Art.22A–D (in force 5 Feb 2026)". That reference and its date are unverified.

**Our questions.**

- (a) Is the product, used this way, "decision support" or "automated decision-making" under UK GDPR as amended? Does the automatic removal of properties change the answer?
- (b) Is the Article 22A–D reference and its date right?
- (c) If safeguards are required, what are they, and which must the product provide (for example telling the household, a right to human review of the exclusion)?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 11.2 The recorded human review

**What the product does.** Before the decision is recorded the officer must tick a confirmation. The record keeps: when the list of options was opened, which property details were opened, whether the side-by-side comparison was opened, the tick, and the officer's name and role from their sign-in. Choosing an option other than the recommendation needs a reason; accepting it needs none (an optional note).

**What the officer sees.**

> Opened the full list of options at ⟨date and time⟩
>
> Property details opened: ⟨list, or "none"⟩
>
> Comparison opened: ⟨yes / no⟩
>
> The record will show this decision as made by **⟨name⟩**, ⟨role⟩, the person signed in.
>
> ☐ I have reviewed the ⟨n⟩ eligible option(s) and the ⟨n⟩ ruled out, and this decision is mine.

**Legal basis cited.** As 11.1.

**Our questions.**

- (a) Is this enough to show meaningful human involvement? An officer can open nothing, tick the box and accept.
- (b) Should accepting the recommendation also need a short reason, so the record shows the officer's own judgement?
- (c) Is the wording of the confirmation right?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 11.3 Making departure from the recommendation harder than agreeing

**What the product does.** Accepting the recommendation needs a tick. Choosing another option needs a reason code, at least 20 characters of explanation, and (by default) a manager's approval (item 6.1).

**Our questions.**

- (a) Could this imbalance be said to push officers towards the product's answer (automation bias), weakening the claim that the officer decides? Should the council be advised to switch off the "Not the recommended option" approval?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

---

## 12. The equality duty

### 12.1 Weights, flags and the equality note

**What the product does.** The council's weights, scales, flags and policy settings form a versioned "policy". Publishing a new version requires a note of at least 30 characters headed "Equality assessment of this change". The demo council's note reads:

> Equality impact assessment EIA-TA-2026-04 (demo): weights reviewed for indirect effects on large families, disabled people and survivors of domestic abuse. No protected characteristic is used as a negative weight.

If the note is missing: "Record the equality assessment for this change (at least 30 characters): weights decide who gets placed where."

**Legal basis cited.** None on screen.

**Our questions.**

- (a) Does a free-text note at each change meet the public sector equality duty, or what more must the council do (and could the product help, for example outcome monitoring by protected characteristic)?
- (b) Is "No protected characteristic is used as a negative weight" a meaningful statement when flags raise some factors and so lower others' share (item 2.3)?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 12.2 Sex in the bedroom calculation

**What the product does.** Each person's sex is recorded as F, M or X. In the bedroom rule (1.3), two children aged 10 to 15 can share only if both are recorded with the same sex, and **a child recorded as X aged 10 or over can never share**, so always needs a room of their own (`bedrooms.ts:26-29`).

**Our questions.**

- (a) Is this lawful and fair? What should the product do for a child recorded as X?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

---

## 13. Costs and the subsidy calculation

Cost never makes a property eligible. It is shown beside the score and can only break near-ties (item 2.5). But a wrong cost can change which option is recommended.

### 13.1 The housing benefit subsidy calculation

**What the product does.** Works out the housing benefit subsidy the council can recover, per week, as the **lowest** of: the weekly charge; 90% of the January 2011 local housing allowance (LHA) weekly rate for the property's area and size (the one-bedroom rate if facilities are shared; sizes capped at four bedrooms); and a weekly cap of £500 in inner London areas, £375 elsewhere. The net cost to the council is the charge minus the subsidy. All figures are council settings. The figures shipped with the demo are **illustrative**, and every screen says so. A council's head of service loads the official table from a file, with a citation.

**What the officer sees** (the cost basis line):

> ⟨Illustrative figures / Official table⟩: ⟨area⟩, ⟨n⟩-bed rate⟨ (shared facilities: one-bed rate)⟩: £⟨rate⟩/week × 90% = £⟨amount⟩/week; limited by ⟨the charge / the £⟨cap⟩/week cap / 90% of the Jan 2011 LHA rate⟩
>
> ⟨Illustrative figures / Official table⟩: no January 2011 LHA rate loaded for ⟨area⟩; subsidy counted as £0

**Legal basis cited.** None. The product's documents say the formula is "to be confirmed with the council's benefits team".

**Our questions.**

- (a) Is the formula right for each kind of temporary accommodation (nightly-paid, leased, B&B, hostel)? In particular the one-bedroom rate for shared facilities, and any rule specific to B&B.
- (b) Are the caps right and current?
- (c) This may be a question for a benefits specialist rather than a housing solicitor. If so, please say.

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 13.2 School transport costs

**What the product does.** If a child's journey to their existing school is over 45 minutes and the council funds such journeys, it costs a bus fare of £4 a day to the education budget (nothing for under-16s in London, who travel free on buses), or a taxi at £2.20 per km each way for a child with special educational needs. For journeys over 20 minutes and under 45, the bus fare is costed to the family. These are council assumptions and labelled so.

**What the officer sees.**

> SEND taxi, ⟨km⟩ km × 2 × £2.20/km (the council’s own assumption; Education: home-to-school transport)
>
> Under-16s travel free on London buses
>
> Bus fare £4.00/day (the council’s own assumption; Education: home-to-school transport)
>
> Journey under 45 min: the family pays (bus fare £4.00/day, the council’s own assumption)

**Legal basis cited.** None.

**Our questions.**

- (a) The council's legal duty to provide school transport depends (as we understand it) on walking distance and other tests, not journey time. Is the product's simple model misleading? Could the line "the family pays" be read as a statement about the family's entitlement?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

---

## 14. Data protection

### 14.1 Sensitive information in the record

**What the product does.** The sealed record holds, for each person: a label ("Adult 1"), age, sex, whether pregnant, wheelchair user, in an exam year, has special educational needs, employed, and their access answers. For the household: flags for child protection plan, ongoing treatment, caring duties, domestic abuse and disability; the places they go (school, work, treatment, care); the approximate area of the last settled address; and any safeguarding zones. No names. The record is held in the officer's browser in the demonstration; in the planned pilot, in a UK-hosted database.

**Our questions.**

- (a) Which of these are special category data, or need extra care (for example child protection and domestic abuse flags), and on what condition may the council process them?
- (b) Is the pseudonymous case reference enough to treat the record as personal data with reduced risk, or is it plainly personal data?
- (c) Is there anything the product holds that it should not?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 14.2 Safeguarding zones

**What the product does.** A zone is stored as a centre point and a radius, inside the sealed record. The reason is not stored. A centre point may in practice reveal where a person the household is fleeing lives or works.

**Our questions.**

- (a) Is storing the centre point acceptable? Should access to it be restricted further, or should it be removed from the record after the search?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 14.3 A record that cannot be changed, and how long it is kept

**What the product does.** Records are sealed and never edited (item 15.1). A correction is a new record. There is no retention period and no deletion in the product; retention is to be agreed with each council.

**Our questions.**

- (a) How does a never-edited record sit with the rights to rectification and erasure? Is "a later record corrects it" enough?
- (b) What retention period should apply to placement decision records, and should the product enforce it?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 14.4 Third parties and exports

**What the product does.** Two outside services may receive data: a journey-time service (TravelTime) receives coordinates and arrival times only, from the product's server; a public postcode service (postcodes.io) receives any postcode an officer looks up for a school, workplace or service, from the officer's browser. Officers can export a decision as a PDF, a case note, JSON or a CSV of all placements; each export is recorded with who, when and a fingerprint of the content, but what happens to the file afterwards is outside the product.

**Our questions.**

- (a) Anything a solicitor would flag here for the council's data protection impact assessment or its contract with the supplier?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

---

## 15. The sealed record as evidence

### 15.1 How the record is sealed

**What the product does.** When the officer records a decision, the product freezes: the household details as entered, every property with every check and its result, the scores and weights, costs, the recommendation and its explanation, the policy version (with a fingerprint), what the officer reviewed, the decision and reasons, consent, the deadlines, and the terms (exceptions, hold, emergency reason, move-on plan). Every later fact (each booking step, approvals, consent changes, tasks completed, exports) is a further record pointing back to the decision. Each record is fingerprinted (SHA-256) together with the previous record's fingerprint, so editing any earlier record breaks every fingerprint after it. The product can check the whole chain and has a demonstration that shows a change being detected.

**What the officer sees.**

> Every record about this decision, in order. Each is sealed in the chain; the decision itself is never edited.
>
> Record hash ⟨64 characters⟩ · Links to previous ⟨64 characters⟩ · Policy v⟨n⟩ ⟨fingerprint⟩

**Our questions.**

- (a) What weight would such a record carry in a statutory review, an Ombudsman complaint, or court (including judicial review)? What would make it carry more?
- (b) Is there a standard (for example for business records or computer evidence) the council would need to show the product meets?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 15.2 Limits of the record today

**What the product does.** In the demonstration: times come from the officer's computer clock; sign-in is a demonstration sign-in with no password; the record lives in the browser, so someone with access to the computer could rebuild the whole chain consistently. A hosted version (a shared UK database that refuses edits and deletions, real sign-in with two-step verification, and a daily copy of the latest fingerprint kept separately) is being built and was not part of what this pack reviews.

**What the officer sees** in the PDF:

> Decided by: ⟨name⟩, ⟨role⟩, ⟨date and time⟩. From the signed-in session (demo sign-in, no password).

In the hosted version the same line reads "From the signed-in session (password and two-step verification; council and role from the staff list)." Until this version the PDF said "demo sign-in" whatever the version.

**Our questions.**

- (a) Which of these limits would a court or reviewer care about most? Is anything beyond the hosted version needed (for example a trusted time source)?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

### 15.3 Exports and the "status" line

**What the product does.** The PDF and the case note are built only from sealed records. Each ends with the placement's status at the time of export, labelled as not sealed:

> Status when this PDF was produced (⟨date and time⟩): ⟨for example "Placement: moved in."⟩ Worked out from the records above; not part of any sealed record.

The PDF begins:

> SYNTHETIC DEMO DATA: an invented household and property. Not a real case. Decision support only: the officer named below made the decision.

The first sentence follows the record: in the demonstration it is as above; in the hosted version, for a council still trying the service with invented data, it reads "SYNTHETIC TRIAL DATA: an invented household and property, entered while the council tries the service. Not a real case."; for a council's real data there is no such sentence, only "Decision support only: …". Until this version the PDF and the audit pack always said "synthetic demo data".

**Our questions.**

- (a) Is the distinction between sealed facts and the export-time status clear and adequate for evidence?
- (b) Is "Decision support only: the officer named below made the decision" a statement the council can safely put on every record?

**Mark:** ☐ Confirmed · ☐ Change needed · ☐ Remove

**Correction / comment:**

---

## 16. What the product deliberately does not do

Each of these is a choice. Please say if any is a problem.

### 16.1 It does not decide or book

The officer must record every decision; nothing is booked automatically. (See 11.1.)

**Is this a problem?** ☐ No · ☐ Yes (say why)

**Comment:**

### 16.2 It draws no conclusion from a refusal

It records the household's reason and sends it to a manager. It never says the refusal was unreasonable, that the duty has ended, or anything about the household's conduct. (See 7.3.)

**Is this a problem?** ☐ No · ☐ Yes (say why)

**Comment:**

### 16.3 It drafts notices but does not send them

The s208 notice and the s213AA notification are drafts the officer copies and sends. The product does not know whether or when they were sent, beyond the officer's own record when closing the task. (See 9.)

**Is this a problem?** ☐ No · ☐ Yes (say why)

**Comment:**

### 16.4 It writes nothing to the household

No decision letter, offer letter, review notice or letter after refusal. (See 10.2, 10.3.)

**Is this a problem?** ☐ No · ☐ Yes (say why)

**Comment:**

### 16.5 It does not know which duty applies

It does not record whether the accommodation is provided under the interim duty, the main duty or another. Several items depend on this (7.2, 9.1, 10.1).

**Is this a problem?** ☐ No · ☐ Yes (say why)

**Comment:**

### 16.6 It does not judge eligibility, priority need or intentionality

It assumes the council has already decided to accommodate the household.

**Is this a problem?** ☐ No · ☐ Yes (say why)

**Comment:**

### 16.7 It does not let an officer override a failed check

(See 1.12.)

**Is this a problem?** ☐ No · ☐ Yes (say why)

**Comment:**

### 16.8 It does not count bank holidays as non-working days

Deadlines "by 10:00 the next working day" and "17:00 the next working day" treat bank holidays as working days. A council calendar is planned.

**Is this a problem?** ☐ No · ☐ Yes (say why)

**Comment:**

---

## Appendix A: every legal citation in the product

Every citation string that appears on a screen or in a record, exactly as written, with where it appears. Please check them in one sweep; mark any that are wrong by the row letter.

| Ref | Citation (exact text)                                                                                                           | Where it appears                                                                                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| A1  | `Council's DPS / framework (Procurement Act 2023)`                                                                              | Approved supplier check (1.1)                                                                       |
| A2  | `Council placement policy`                                                                                                      | Availability checks and warning (1.2)                                                               |
| A3  | `Council placement policy: one household per unit; bookings and holds from this system`                                         | Already held check (1.2)                                                                            |
| A4  | `Housing Act 1996 s210; Housing Act 1985 Part 10 (overcrowding)`                                                                | Too few bedrooms (1.3); capacity (1.4)                                                              |
| A5  | `Council placement policy (allocation of scarce supply)`                                                                        | Too many bedrooms (1.5); reserved accessible unit (1.6)                                             |
| A6  | `Equality Act 2010 (reasonable adjustments); Code of Guidance ch.17`                                                            | Each access check (3.1, 3.2)                                                                        |
| A7  | `Council placement policy (assistance dogs must always be accommodated)`                                                        | Pets and assistance dogs (1.9)                                                                      |
| A8  | `Gas Safety (Installation and Use) Regulations 1998; 2012 Order art.3`                                                          | Gas certificate (1.7, 1.8)                                                                          |
| A9  | `Electrical Safety Standards in the Private Rented Sector (England) Regulations 2020; 2012 Order art.3`                         | Electrical report (1.7, 1.8)                                                                        |
| A10 | `Energy Performance of Buildings Regulations; MEES (band E or better); 2012 Order art.3`                                        | EPC (1.7, 1.8)                                                                                      |
| A11 | `Smoke and Carbon Monoxide Alarm (England) Regulations 2015 (amended 2022); 2012 Order art.3`                                   | Alarms (1.7, 1.8)                                                                                   |
| A12 | `Regulatory Reform (Fire Safety) Order 2005; 2012 Order art.3`                                                                  | Fire risk assessment (1.7, 1.8)                                                                     |
| A13 | `Housing Act 2004 Part 2 (HMO licensing); 2012 Order art.3`                                                                     | HMO licence (1.7, 1.8)                                                                              |
| A14 | `Council policy: inspection before first use`                                                                                   | Council inspection (1.7)                                                                            |
| A15 | `Homelessness (Suitability of Accommodation) (England) Order 2012, art.3`                                                       | Certificate renewal task (1.8)                                                                      |
| A16 | `Homelessness (Suitability of Accommodation) (England) Order 2003 (B&B and shared facilities for families)`                     | Shared facilities check (4.2, 4.3)                                                                  |
| A17 | `Homelessness (Suitability of Accommodation) (England) Order 2003: no more than 6 weeks`                                        | Six-week deadline (4.4); move-on review and ladder tasks (4.6). The number is the council's setting |
| A18 | `Code of Guidance ch.17 (risk of violence or abuse); council safeguarding policy`                                               | Safeguarding zones (1.10)                                                                           |
| A19 | `Homelessness (Suitability of Accommodation) Order 1996 (affordability)`                                                        | Affordability (1.11)                                                                                |
| A20 | `2012 Order art.2(b): disruption to education`                                                                                  | School journey factor (2.2)                                                                         |
| A21 | `2012 Order art.2(b): disruption to employment`                                                                                 | Work journey factor (2.2)                                                                           |
| A22 | `2012 Order art.2(c): access to medical facilities`                                                                             | Treatment journey factor (2.2)                                                                      |
| A23 | `2012 Order art.2(b)–(c): caring responsibilities and essential support`                                                        | Care or support factor (2.2)                                                                        |
| A24 | `2012 Order art.2(a): distance from the district`                                                                               | Location factor (2.2, 2.4)                                                                          |
| A25 | `Code of Guidance ch.17: space and arrangement`                                                                                 | Facilities factor (2.2)                                                                             |
| A26 | `2012 Order art.3 and s210: physical condition`                                                                                 | Condition factor (2.2)                                                                              |
| A27 | `Council policy: avoid further moves`                                                                                           | Covers-the-stay factor (2.2)                                                                        |
| A28 | `Housing Act 1996 s208: notice to the receiving authority within 14 days`                                                       | s208 deadline and task (9.2)                                                                        |
| A29 | `Housing Act 1996 s208` (inside "notify ⟨district⟩ within 14 days (Housing Act 1996 s208)")                                     | Recommendation caveat (2.4)                                                                         |
| A30 | `section 208 of the Housing Act 1996`; `Part 7 of the Housing Act 1996`                                                         | s208 draft notice (9.1)                                                                             |
| A31 | `Housing Act 1996 s213AA (Children’s Wellbeing and Schools Act 2026), in force 1 Sep 2026: notify within 14 days, with consent` | s213AA deadline and task (8.1, 9.4)                                                                 |
| A32 | `Housing Act 1996 s213AA` (in the heading "Notification of a temporary accommodation placement (Housing Act 1996 s213AA)")      | s213AA draft (9.3)                                                                                  |
| A33 | `Council practice: ask within 7 days so the s213AA notice can still go within 14 days`                                          | Consent follow-up task (8.2)                                                                        |
| A34 | `Housing Act 1996 s202: review request within 21 days of the decision`                                                          | Review deadline (10.1)                                                                              |
| A35 | `R (Imam) v Croydon [2023] UKSC 45`                                                                                             | "No suitable option" caveat (2.6)                                                                   |
| A36 | `Equality Act` (in "Reasonable adjustment (Equality Act)")                                                                      | Override reasons (3.4)                                                                              |
| A37 | `Council placement policy: exceptions need a manager’s approval`                                                                | Approval and rejected-exception tasks (6.1, 6.4)                                                    |
| A38 | `Council placement policy: refusals are reviewed by a manager`                                                                  | Refusal review task (7.3)                                                                           |
| A39 | `Council placement policy: holds last ⟨n⟩ hours`                                                                                | Hold-ending task (7.1)                                                                              |
| A40 | `Council placement policy: plan each move before the stay ends`                                                                 | Stay-ending task (7.4)                                                                              |
| A41 | `Supplier availability on file`                                                                                                 | Availability-ending deadline and task                                                               |

**Citations that look inconsistent between places.** Please tell us which form is right.

1. **The bedroom rule and its citation (A4).** The check applies the housing benefit bedroom rules but cites the 1985 Act's overcrowding provisions (item 1.3).
2. **Article 3 of the 2012 Order (A8 to A15, A26).** Cited for every certificate and for condition; we query whether it applies to temporary accommodation at all (item 1.7(a)).
3. **The 2003 Order (A16, A17).** Its title is given with "(B&B and shared facilities for families)" on the check and without it on the deadline; both are applied to accommodation that may be outside the Order (item 4.2).
4. **s202 (A34).** Says "within 21 days of the decision"; the product counts from the placement start (item 10.1).
5. **Unused citations.** The product's code defines two citations that no screen uses: `Housing Act 1996 s206 and s210; Homelessness Code of Guidance ch.17` and `Homelessness (Suitability of Accommodation) (England) Order 2012, art.3`. So s206 is never cited anywhere.
6. **"Code of Guidance" and "Code ch.17".** Every citation says "Code of Guidance ch.17" (or "Homelessness Code of Guidance ch.17" in the unused one) without naming the edition or paragraph. Should they cite paragraphs?
7. **The product's own documents** describe some bases differently from the screens: for capacity they say "HA 1996 s210" (the screen adds the 1985 Act); for the reserved accessible unit they say "Council allocation policy" (the screen says "Council placement policy (allocation of scarce supply)"). The screens are what officers see; the documents will be corrected to match whatever you confirm.

**Your marks on Appendix A** (for example "A10 change needed: …"):

---

## How to send this back

Reply with the item numbers and your mark, and a correction for each "change needed". Where you would like to talk an item through, say so and we will arrange a call. We will make the changes, mark nothing as legally validated until you have seen the result, and send you the changed wording to confirm.
