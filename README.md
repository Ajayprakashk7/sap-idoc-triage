# sap-idoc-triage

![sap-idoc-triage](assets/readme-banner.png)

[![CI](https://github.com/Ajayprakashk7/sap-idoc-triage/actions/workflows/ci.yml/badge.svg)](https://github.com/Ajayprakashk7/sap-idoc-triage/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**Offline SAP IDoc error triage from EDIDC/EDIDS exports.** AMS and interface teams
drown in WE02/WE05/BD87 lists: hundreds of rows, no grouping by cause, no answer to
"what is safe to reprocess, what will duplicate, and who fixes what". This tool takes
plain exports and produces root-cause clusters, a retry-safety classification per
cluster, aging/SLA evidence, duplicate-posting warnings and an ordered BD87 batch
**plan** — as Markdown/HTML/JSON audit evidence with SHA-256 input hashes.

- **Offline and read-only.** Never connects to SAP, never reprocesses anything.
  The batch plan is for a human to execute (or not) in BD87.
- **Zero runtime dependencies.** TypeScript, Node ≥ 20, MIT.
- **Deterministic** with `--as-of`: same inputs, same report, byte for byte.
- **Anonymiser** (`--anonymise`): partners/users become stable hashed pseudonyms
  (`PARTNER-<sha256[:8]>`); derived text and diff keys are withheld or tokenized.
  This is pseudonymisation, not automatic approval to share.

## Quick start (<60 seconds, clone-and-run)

Not published to npm yet — run from a clone:

```bash
git clone https://github.com/Ajayprakashk7/sap-idoc-triage.git
cd sap-idoc-triage
npm install
npm run build
node dist/cli.js analyze examples/sample-exports \
  --previous examples/previous-exports \
  --as-of 2026-12-30T09:00:00Z --out review-output --name sample-report --fail-on never
```

Real captured output on the bundled fictional backlog (39 IDocs):

```text
Verdict: CRITICAL-BACKLOG — 39 IDocs, 30 open, 18 errors, 16 clusters, 27 SLA breaches, 11 stuck, 1 duplicate risks.
  C001 inbound ORDERS/51 x8 FIX-DATA-FIRST — material <val> does not exist in plant <n> for order <doc>
  C002 inbound DESADV/64 x6 SAFE-REPROCESS — idoc ready to be transferred to application
  C003 outbound INVOIC/30 x5 SAFE-REPROCESS — idoc ready for dispatch ale
  C004 outbound INVOIC/02 x4 SAFE-REPROCESS — error passing data to port <val> rfc destination unavailable
  C005 outbound DELVRY/29 x3 FIX-CONFIG-FIRST — no partner profile for partner <val> message type delvry
Reports: review-output/sample-report.md/.html/.json
```

The full generated report is in [`examples/sample-report.md`](examples/sample-report.md)
(also `.html` / `.json`). A clean fixture (`examples/clean-exports`) verdicts `HEALTHY`.

## How to export from SAP

You need two files in one folder; a third is optional. No add-on, no RFC, no credentials.

### 1. `edidc.csv` (required) — control records

SE16/SE16N on table **EDIDC**, filter `CREDAT` to your window (and `MESTYP`/`STATUS`
if you want a slice), select fields, export to CSV (ALV semicolon/tab exports work too):

`DOCNUM, DIRECT, STATUS, MESTYP, IDOCTP, SNDPRN, RCVPRN, SNDPOR, RCVPOR, CREDAT, CRETIM`

`DIRECT`: `1` = outbound, `2` = inbound. Optionally add an `EXTERNAL_REFERENCE`
column (e.g. the partner's PO/delivery/invoice number from your mapping or a
WE02/WE05 list enhancement; `REFEXT`/`REFERENCE`/`REFINT`/`REFGRP`/`REFMES` are
also accepted) — it powers duplicate-posting detection. Alternatively export the
WE02/WE05 list and rename columns to the names above.

### 2. `edids.csv` (strongly recommended) — status history

SE16/SE16N on **EDIDS** for the same DOCNUM range:

`DOCNUM, STATUS, STATXT, STACOD, LOGDAT, LOGTIM, UNAME`

`STATXT` is the human status text that gets normalised into root-cause signatures.
If your export has message class/number instead (`ARBGB`, `MSGNO`, `MSGV1..MSGV4`),
those are accepted too. **Without EDIDS the run is degraded**: clusters fall back to
status code only and the verdict is `INCOMPLETE` — flagged, never papered over.
A missing or empty status export for nonempty controls, or duplicate DOCNUM control rows, withholds advisory batches until evidence is corrected. Unknown direction and overlength status codes are not coerced into known status semantics.

### 3. `partner-profiles.csv` (optional) — WE20 summary

`partner, messageType, direction, processCode, mode` where `mode` is `immediate`
or `collect` (SAP `OUTMOD` values `2`/`4` are read as collect). Used to explain
stuck-in-collect IDocs: a forgotten collect setting looks different from a dead
dispatch job, and the report says which.

### 4. `config.json` (optional)

```json
{
  "slaHours": { "ORDERS": 24, "DESADV": 24, "INVOIC": 48 },
  "defaultSlaHours": 72,
  "asOf": "2026-12-30T09:00:00Z",
  "stuckCollectHours": 4,
  "batchSize": 100,
  "criticalMessageTypes": ["ORDERS", "DESADV", "INVOIC", "DELVRY", "PAYEXT"],
  "businessCalendar": { "enabled": false, "weekendDays": [0, 6], "holidays": [] }
}
```

`node dist/cli.js init my-exports` writes templates; `schemas` prints the layout;
`statuses` prints the full status/retry-safety catalogue.

## What it computes

- **Root-cause clusters** — status text normalised into a signature (quoted values,
  dates, document numbers, partner/material/customer ids stripped), clustered by
  direction + message type + status + signature, ranked by count, SLA breaches,
  business-critical message types (ORDERS, DESADV, INVOIC, DELVRY, PAYEXT, …),
  oldest age and duplicate risk.
- **Retry safety per cluster** — `SAFE-REPROCESS` (64 ready, 30 collect, transient
  port errors 02/11/20), `FIX-DATA-FIRST` (51 application errors),
  `FIX-CONFIG-FIRST` (56 partner profile, 29/21/65 ALE, 05 translation),
  `DO-NOT-REPROCESS` (53 posted, 68 final, 69/70 edited pair, 66 waiting for
  predecessor, acknowledgement-waiting outbound, duplicate-risk), `UNKNOWN`
  (unlisted status codes — flagged, never guessed).
- **Duplicate-posting risk** — same message type + partner + reference with one
  IDoc already posted and another still open: the open one is excluded from the
  batch plan with the reason stated.
- **Aging & SLA** — buckets (<4h, 4–24h, 1–3d, 3–7d, >7d), breach list per
  message-type SLA (optional business-calendar age), stuck-in-collect detection
  (30/64 older than threshold, cross-checked against the WE20 mode).
- **Error rates** by partner and message type; **action list** grouped by owner
  (sender-data, receiver-config, BASIS, functional).
- **BD87 batch plan** — SAFE clusters only, ordered by rank, chunked to
  `--batch-size`, every exclusion listed with its reason. Plan only.
- **Snapshot diff** (`--previous <dir>`) — new / resolved / persisting clusters
  between two exports, so a daily run shows trend, not just state.
- **Verdict** — `HEALTHY` / `ATTENTION` / `CRITICAL-BACKLOG` / `INCOMPLETE`.
  Critical = a business-critical message type breaching SLA, ≥10 breaches,
  oldest open >7d, or duplicate risk combined with breaches.
- **CI exit codes** — `2` CRITICAL-BACKLOG, `1` ATTENTION/INCOMPLETE gate,
  `0` pass, `64` usage error. `--fail-on attention|critical|never`.

## Status / retry-safety catalogue (extract)

Full table: `node dist/cli.js statuses`, and an appendix in every report.

| Dir | Status | Meaning | Category | Default retry safety |
|---|---|---|---|---|
| in | 51 | Application document not posted | application-error | FIX-DATA-FIRST |
| in | 53 | Application document posted | posted | DO-NOT-REPROCESS |
| in | 56 | IDoc with errors added | ale-error | FIX-CONFIG-FIRST |
| in | 64 | Ready to be transferred to application | ready | SAFE-REPROCESS |
| in | 66 | Waiting for predecessor IDoc | collect | DO-NOT-REPROCESS |
| in | 68 | Error – no further processing | final | DO-NOT-REPROCESS |
| in | 69/70 | Edited IDoc / its original | edited | DO-NOT-REPROCESS |
| out | 30 | Ready for dispatch (ALE) | collect | SAFE-REPROCESS |
| out | 29 | Error in ALE service | ale-error | FIX-CONFIG-FIRST |
| out | 02/11/20 | Port / dispatch / trigger error | port-error | SAFE-REPROCESS |
| out | 05 | Error during translation | port-error | FIX-CONFIG-FIRST |
| out | 12/03 | Dispatch OK / passed to port OK | posted | DO-NOT-REPROCESS |
| out | 14/15/22 | Acknowledgement expected | collect | DO-NOT-REPROCESS |

Retry safety is a conservative triage default, not an instruction: confirm
duplicates and predecessor state in WE02/BD87 before any manual reprocessing.

## Library use

```ts
import { loadDataset, analyze, renderMarkdown } from "sap-idoc-triage";
const analysis = analyze(loadDataset("exports"), Date.parse("2026-12-30T09:00:00Z"));
console.log(analysis.verdict, analysis.clusters[0]);
```

## How this differs

- **WE02/WE05/BD87** are in-system row lists and the reprocessing transaction
  itself. They don't group by root cause, classify retry safety, age against
  SLA, or produce shareable evidence — and BD87 will happily reprocess a
  duplicate if you select it. This tool is the offline analysis layer *before*
  BD87; it plans, a human executes.
- **WLF_IDOC / IDoc monitoring in-system** similarly lives inside one system and
  shows status counts, not cross-export root-cause clusters or snapshot diffs.
- **Commercial AI agents** (e.g. BTP-hosted IDoc grouping agents) group by cause
  inside your landscape for a subscription and data egress to their platform.
  This is the maintained-open-source, offline, $0 counterpart: exports in,
  evidence out, nothing leaves the machine. (No maintained open-source offline
  equivalent was found in research on 2026-12-30 — corrections welcome via issue.)

## Limitations

- Analysis quality is bounded by the export: no EDIDS → degraded/INCOMPLETE;
  no reference column → no duplicate detection; truncated STATXT → coarser clusters.
- Signatures are text normalisation, not semantics: two wordings of one cause
  stay two clusters; one wording covering two causes stays one. Read the example text.
- Retry-safety defaults cannot see application state (e.g. a 51 whose cause was
  already fixed, a 52 partially posted). They are deliberately conservative.
- Timestamps are treated as UTC; export in a consistent timezone and set `--as-of`
  in the same frame. Business-calendar mode excludes whole weekend/holiday days,
  not shift patterns.
- Segment-level (EDIDD) analysis is out of scope: this triages control/status
  records, it does not validate payload content.

## Privacy

Fixtures in this repo are fictional. Your exports may contain partner numbers and
user names: keep them local. `--anonymise` generates a pseudonymised report for
review, never a guarantee that it is suitable for external disclosure. It uses
case-insensitive stable partner/user pseudonyms, withholds original example
status text, replaces normalized signatures and cluster/snapshot keys with
stable opaque tokens, and tokenizes business references and source file names.
Prior-only names are considered when `--previous` is used. JSON field names
remain structural and unchanged. DOCNUMs and message types are generally retained
as WE02 evidence keys (observed known identity spellings and their NFKC/uppercase
forms are redacted; this does not detect transliterations, arbitrary aliases or
other sensitive content); counts, timestamps,
relationships, classifications and input hashes remain. Unkeyed deterministic
hashes are linkable and vulnerable to guesses of low-entropy source values.
Never publish such reports, even pseudonymised, without owner approval and
manual review of remaining business-sensitive identifiers. This is not
regulatory anonymisation or a mechanism to share employer records.

DOCNUM and status/message-type fields require safe bounded identifier tokens
(SAP DOCNUM is normally NUMC16; safe synthetic alphanumeric IDs are supported).
Markup-shaped identifiers are rejected. Other source text is escaped at each
Markdown/HTML interpolation; reports do not execute source content or fetch
remote assets. A static HTML Content Security Policy adds defense in depth.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [ISSUES.md](ISSUES.md), or pick a
[good first issue](https://github.com/Ajayprakashk7/sap-idoc-triage/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22). `npm test` runs the full suite (build + `node --test`).

MIT © Ajay Prakash

### Synthetic scale check

After `npm run build`, run `node scripts/benchmark.mjs 12000` for an offline, fictional single-cluster workload with 1,000 partner-profile rows. Group accumulation, profile lookup and batch exclusion use indexed/linear operations rather than quadratic copying or scans. On the development Mac, three 12,000-IDoc engine runs were 358–377 ms before and 27–39 ms after; one 150,000-IDoc run was 452 ms, all IDs retained in advisory batches. These are local engine-only measurements on synthetic data, not production SAP end-to-end timings. Business-hour aging partitions at day boundaries, and conflicting exact partner-profile modes are left unknown rather than guessed.


**Evidence and output boundaries:** A nonempty EDIDS file is insufficient on its own.
Every control DOCNUM must have a resolvable latest status matching EDIDC, with a
valid timestamp, no competing status at the latest timestamp, and no later record
than the requested analysis time. A normally retryable status is withheld if any prior in-scope status is unknown
or not explicitly retry-safe. Every control creation time and history time must
be explicit to seconds and chronologically consistent; split and embedded clock
fields must agree. No stage is inferred safe from a later ready status. Missing or contradictory in-scope history yields INCOMPLETE and withholds
all advisory batches; an incomplete result also fails the default and critical
CI gates. This does not establish that EDIDC/EDIDS exports are exhaustive, recent
or from the same live client: human review in WE02/BD87 remains mandatory.

Malformed row widths, duplicate columns, missing required identifiers, competing
export files and invalid config JSON are rejected. Reports and init templates
never replace existing files, including input files or symlinks. Select a fresh
output directory or name each run; `npm run example` creates a fresh temporary
report folder. Collisions are usage/input failures (exit 64).


Two or more open IDocs sharing an explicit reference are held for functional
review even if none is known posted. The reference is evidence of a potential
identity or sequencing conflict, not proof that the documents are duplicates.
Both are excluded from retry plans; separate references remain eligible when
the rest of the evidence is complete.


**Shared-reference invariant:** Within the same message type and partner, any
two distinct exported DOCNUMs with the same explicit reference value are
reviewed together, regardless of direction, which recognized reference column
provided the value (all supplied recognized columns are considered), or current status (including final, edited and unknown).
All retryable/open candidates in that group are withheld. Current and historical
posting/dispatch statuses on any group member are noted as stronger evidence;
the report retains all related DOCNUMs. A repeated reference alone is not proof
of duplicate posting. A unique reference (or one shared only by a different
known partner or message type) is not considered duplicate by this particular
rule. The absence of a reference or unexported counterpart never proves
uniqueness in live SAP.
 A missing partner on a retry candidate or an IDoc with explicit references is
incomplete identity evidence, so no advisory batch is emitted.
