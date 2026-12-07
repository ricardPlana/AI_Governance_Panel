# Privacy & data protection

> Status: **normative from M0.** The rules below constrain every collector, view and route. They
> are not aspirational — CI and code review enforce them.

## What this panel does with personal data

This panel attributes AI usage and cost **to named individuals**. That is its primary purpose:
answering "who is using which AI surface, how much, and at what cost" at the level of a single
person. Anyone deploying it should understand it as a tool that processes employee personal data,
and treat it accordingly.

What it deliberately does **not** do is look at content. The distinction the design holds is
between **metering** (how many premium requests did this person consume) and **inspection** (what
did this person ask). The first is in scope; the second is excluded at the API level, not merely
hidden in the UI.

## Hard rules

1. **No prompt or response content is ever collected or stored.** The Graph
   `aiInteractionHistory` / `getAllEnterpriseInteractions` endpoint returns literal prompts,
   responses and referenced resources. It is out of scope for v1 entirely and must never feed a
   dashboard or an API route. Promotion requires an explicit legal/compliance mandate
   (PLAN.md §13).
2. **Individual attribution is role-scoped, not open.** `Panel.Admin` sees named individuals;
   `Panel.Exec` sees aggregates only and receives a **403** from the API on any per-user route.
   This is the primary technical control over who can observe whom.
3. **Pseudonymization is a supported mode, not a degraded one.** When a tenant enables "conceal
   user details", Graph returns hashed UPNs and no code can recover the name. Every join keys on
   the stable principal id rather than the UPN, so the panel stays fully functional — it simply
   shows pseudonymous identities for that surface. Collectors detect the mode at runtime.
4. **Never log identifiers.** UPNs, display names, agent names and tenant GUIDs must not reach
   Application Insights or stdout. Logs are the most commonly over-shared artefact in a system
   like this. Use the structured logger; ESLint flags bare `console.log`.
5. **Fixtures are redacted at capture.** The capture harness redacts inside the same pipeline that
   fetches, before anything touches disk. "Capture raw, clean up later" is prohibited — the raw
   file would survive in shell history, editor backups and the filesystem.

## Cowork projects and conversations: what is read and what is kept

To show Cowork credits by project and by conversation, the panel reads **where Cowork wrote while
a person worked**. This is the one place it handles names a person typed, or that were made from
what a person typed, so the rule is spelled out.

- **Source.** The Purview audit log's file-operation records made by the app "Copilot Cowork". A
  record carries the person, the time, the operation and a path. It carries no content, and the
  panel never opens a file — in particular never a project's `memory.md`, which holds a summary
  of its conversations, nor anything in a conversation's own storage, which is the conversation.
- **Project names are kept, as typed.** A project is a folder its owner named, and the
  organisation names them for clients; reporting credits by client is the purpose. This was
  decided on 2026-12-07 and widens what was kept before (only names of the form
  `<client> - GAP<n>`). It means a project somebody made for something else is stored under its
  name too.
- **Conversation titles are not kept.** Cowork names a task folder from the conversation's title,
  and a title is a summary of what the person asked — the nearest thing to prompt content in any
  audit record. The parser reads one thing from it, a `GAP<n>`, and discards the rest before
  anything is stored or logged. A conversation is otherwise a hash.
- **File names.** Never kept. An event records whether it touched a folder, a project's memory
  file or another file.
- **Session ids.** Kept only as the hash the credit sessions already use, which is what lets an
  event meet a cost.
- **Who sees it.** Project names and the totals by client and GAP — per month, quarter, year and
  week — are aggregates, and `Panel.Exec` sees them. The people behind a total and a person's
  conversations are per-user detail and follow rule 2: `Panel.Admin` only.
- **Accepted on 2026-12-07: a client total can point at one person.** Most clients have a single
  person working in them (nearly all, on the tenant this was built for), so Exec reading a client's credits is in practice
  reading that person's spend on it. That was weighed against hiding small clients — a minimum of
  two people would leave Exec one client, of three none — and accepted, because credits by client
  are what the page is for. Personal projects (a timesheet, a sandbox…) are shown under their
  names like any other; there is no list of "real" clients to maintain.

People should be told that the name of every Cowork project they create is recorded and reported,
with the credits spent in it, to the panel's readers — executives included — and that of a
conversation only its cost, its times and a `GAP<n>` in its title are recorded.

## What each surface can actually attribute

Per-person attribution is not uniformly available. This is a property of the source APIs, not a
design choice:

| Surface          | Named individual? | Note                                                                   |
| ---------------- | ----------------- | ---------------------------------------------------------------------- |
| GitHub Copilot   | Yes               | Seats and NDJSON reports are per-user; no concealment mechanism exists |
| Copilot Studio   | Yes               | Dataverse transcripts carry the real `systemuser` reference            |
| M365 Copilot     | Conditional       | Only when the tenant's "conceal user details" setting is off           |
| Azure AI Foundry | **No**            | Foundry meters deployments, not people — there is no user dimension    |

## Retention

Collected data is retained **13 months** by default, matching the longest year-over-year
comparison the §5 KPIs need. A purge job runs as part of M12.

## Deployment responsibilities

Because this processes employee personal data for individual attribution, a deployer is expected
to have handled, outside this repo:

- A lawful basis for the processing, and the transparency obligation that comes with it.
- Where applicable in the EU, works council consultation — this tool makes individual usage
  visible to administrators, and that is generally a consultable matter.
- Restricting `Panel.Admin` to the smallest set of people who genuinely need individual detail.

The repo ships the technical controls (role separation, no content capture, retention limits,
pseudonymization support). It cannot ship the legal basis.

## To be completed

- [ ] Record the tenant's "conceal user details" stance and the date it was confirmed (M4).
- [ ] Record the lawful basis and the works council position for this deployment.
- [ ] Data flow diagram: which fields leave which tenant boundary (M12).

## Tenant concealment setting

Microsoft 365 admin centre can replace user details in usage reports with stable pseudonyms. This
tenant had it **on** until 2026-08-20 and **off** from then, so M365 rows now carry real UPNs and
display names.

Both modes are supported and neither is a special case. Counts, trends and idle-licence figures
are identical either way; only the ability to render a human name changes. `isConcealed()` decides
per row rather than per tenant, so a change of setting needs no code change.

Two consequences worth knowing:

- **Switching the setting changes the principal key.** M365 principals are keyed on the value in
  the report, so the same person is a different `PrincipalId` before and after the switch. The
  M365 facts were rebuilt rather than accumulated across the change, which would otherwise have
  produced two identities per person and doubled the seat count.
- **Concealment was masking a redaction bug.** Captured M365 fixtures ran display names through a
  pattern-based scrubber that only rewrites addresses and GUIDs, so a plain name passed through
  untouched. While the tenant concealed, the names were already hashes and nothing leaked. Turning
  it off put fifty-one real ones into a working-tree fixture. Fixed at the harness
  (`pseudonymize()`), and a fixture is never committed without checking what changed in it.
