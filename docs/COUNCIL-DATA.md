# Loading a council's data (hosted mode)

In hosted mode a council's approved accommodation list, its suppliers, its placement policy and its subsidy table are **shared reference data**: one copy, used by every officer's searches, changed only by an authorised, signed-in person, and every change is a sealed record in the council's chain saying who made it, when, the file's fingerprint (SHA-256) and a summary of what changed (never a copy of the file).

| Data                                 | Who may change it                 | How                                                                             | Sealed as                                                                                      |
| ------------------------------------ | --------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Approved accommodation (properties)  | Compliance officer, administrator | Properties → Import from a spreadsheet: **Preview**, then **Apply this import** | "Property list imported": added, changed, removed ids, unchanged count, mode, file fingerprint |
| Suppliers                            | Compliance officer, administrator | Properties → Suppliers: **Preview**, then **Apply this import**                 | "Supplier list imported": added and changed ids, file fingerprint                              |
| Placement policy (weights and rules) | Head of service, administrator    | Placement policy → publish, with an equality note                               | "Policy version published": the version it replaces, its hash, what changed                    |
| Subsidy table (DWP January 2011 LHA) | Head of service, administrator    | Placement policy → load the official table, with its citation                   | "Subsidy table loaded": versions, the table's summary, file fingerprint                        |

## Preview, then apply exactly that

An import is never applied straight from the file. **Preview** works out, on the council's data as it is now, what the file would do: which properties (or suppliers) would be **added**, **changed** (and which fields), **removed** (replace mode only), left **unchanged**, and anything that **refuses** the whole file (a row with a problem, with its row number; a property that households hold or live in, removed or given fewer units). Nothing changes. **Apply this import** sends the preview's fingerprint back; the server works the preview out again under the council's lock, and applies it only if it is exactly what was shown. If anything changed in between (another officer's import, a booking on a property the file removes), nothing is applied and the screen says: "Nothing was imported: the data changed after your preview … Preview the file again". Every officer sees an applied import at once (their screens refresh within 15 seconds, or on their next action).

**At most 400 properties per council, for now.** Every search and every decision record keeps a copy of each option the officer saw, and a record is sent to officers' screens whole; with more than about 500 properties one record would be too large to send. A preview or import that would give the council more than 400 properties is refused, saying so, and nothing changes (ARCHITECTURE.md, "Where it still stops scaling").

Suppliers are added or updated by id, never deleted, because properties and sealed records refer to them; to withdraw one, set `approved` to `no` (its properties are then ruled out of new searches; placements already made are not changed).

In the demo the property import works as before (no preview, not sealed), because the demo must behave exactly as it does.

## The files

**Suppliers** (`suppliers.csv`): `id,name,approved`, one row per supplier; `approved` is `yes` (on the council's DPS or framework: may be booked) or `no`.

**Properties** (`properties.csv`): a header row, then one row per property or group of identical rooms. Required columns: `id, label, lat, lng, district, brma, bedrooms, nightly, available_from`. Optional: `uprn, address, postcode, in_london, supplier_id, unit_type` (`self_contained_nightly`, `psl`, `council_hostel`, `annex_shared`, `bnb`), `max_occupants, units, floor, lift, step_free, wheelchair, adapted_bathroom, reserved_accessible, pets_allowed, has_gas, is_hmo, grade, household_weekly, available_until, gas_expires, eicr_expires, epc_band, inspected`. The properties screen's "Fill with an example" shows the format; `docs/TEST-MATRIX.md` lists what is checked. At most 5,000 rows per file.

## The first data set

A new council (made by `npm run council:create` without `--synthetic-inventory`) starts with the default policy, no suppliers and no properties. Load them in this order:

1. **Suppliers, then properties, from files**, as a named member who may import (the first administrator, or a compliance officer once invited). With the API's connection string (the same `DATABASE_URL` Vercel uses):

   ```bash
   DATABASE_URL='postgres://placement_api.<ref>:<api password>@aws-0-eu-west-2.pooler.supabase.com:6543/postgres' \
   npm run council:load -- --as <their user id> --suppliers suppliers.csv --properties properties.csv
   ```

   This prints the preview and changes nothing. Read it: the counts, every refused row, every warning. Fix the files and run it again until nothing is refused. Then add `--apply`: the preview is worked out again and exactly that is applied, in one transaction under the council's lock, sealed as made by the person named in `--as`. Add `--replace` to make the properties file the whole list (only for a later reload). The script runs the same code as the Properties screen, as the API's own least-privileged role, so it cannot do anything that person could not do on screen. (The same can be done on screen: Properties → Suppliers, then Import from a spreadsheet.)

2. **The subsidy table**: the head of service signs in, Placement policy → load the official DWP January 2011 LHA table, with its citation and date.

3. **The policy**: the head of service reviews the weights and rules (home district, neighbouring districts, the six-week limit, hold hours) and publishes the council's version with an equality note.

4. **Confirm**: Audit log shows the sealed records ("Supplier list imported", "Property list imported", "Subsidy table loaded", "Policy version published") with the right person and fingerprints, and **Check every seal** says all records are intact. Sign in as an officer: the Properties screen shows the inventory; run an example search.

The council stays labelled as holding **synthetic data** until the owner switches it (HOSTED-SETUP.md, step 3): loading real properties does not change that label, which is about household data.
