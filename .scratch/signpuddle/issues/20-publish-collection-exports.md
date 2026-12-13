# 20: Publish complete exports and protect private downloads

**Goal:** Let readers obtain consistent Collection data and SignMaker mappings while each rebuild runs in the background.

**Blocked by:** [14: Translate phrases and fingerspell unknown words](14-translate-and-fingerspell.md), [19: Import CSV and JSON through a background job](19-import-csv-and-json.md)

**Status:** resolved

**Model used:** `gpt-6.3-astra` (reasoning effort: high, `-p astra` — visibility-critical atomic public nginx exports and private authorized downloads)

**Model tier recommendation:** astra-high

**Spec:** [Exports](../../../docs/spec.md#exports)

## Acceptance Criteria

- [x] Queue and coalesce public CSV, JSON, SignMaker dictionary and alphabet JSON builds on change and manual refresh. Generate deterministic artifacts from one snapshot with revision and checksums.
- [x] Verify and atomically switch the complete generation outside the app tree. Let nginx serve stable URLs. Retain the previous eligible files on failure and reject stale publications.
- [x] On restriction or deletion withdraw public artifacts and prevent old generation access. Stream private CSV/JSON behind current authorization, using private async preparation for slow jobs and rechecking download rights.
- [x] Preserve terms, passages and safe metadata across interchange. Exclude internal identities, grants, drafts, storage secrets and executable data.

## Verification notes

Round-trip CSV and JSON with quotes, newlines, Unicode and formula-like terms. Consume dictionary and alphabet alternatives with the tool adapter. Fetch during a failed rebuild, a stale-worker race and a public-to-private change, including old URLs.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification evidence

Implemented in `f193861` and reviewed against `6890a6a`. Commit `df52874`
addresses the review. The [deployment instructions](../../../README.md#collection-exports)
cover migration 016, grants, storage, nginx, workers and recovery.

`npm run typecheck` and all 14 tests in `node --test test/exports.test.js`
passed. All 235 tests in `npm test -- --test-concurrency=1` passed on
Node 22.22.1. Disposable PostgreSQL 17, nginx and synthetic issuers exercised
public CSV and JSON interchange, alternative ordering, media descriptors,
coalescing, stale workers, failed rebuilds, archive, restriction, deletion
and inaccessible generation URLs. Chromium loaded a dictionary sign into
SignMaker. Private cases covered direct streams, preparation, status,
byte ranges, expiry and denial across formats, Collections and issuers.

A separate run of `node dist/worker.js --once` followed by
`node dist/reconcile-media.js` published and verified revision 5 with
2,001 synthetic Entries. Both Entry files exceeded 8 MB. No staging or
production deployment was performed. Rehearse both visibility modes,
withdrawal and recovery on gated staging before cutover.

## Standards

The review found six compliance issues.

- A failed database commit could leave recovery without a usable previous
  generation. The switch now retains the committed files through commit.
- Reconciliation trusted the manifest alone. It now verifies file names,
  sizes and SHA-256 digests. Tests cover a failed commit after the switch
  and same-size corruption with an intact manifest.
- Media damage and restoration now advance the Collection revision when
  they change which attachments appear in exports.
- Managers now see progress, verified file counts, localized failures and
  a retry control. An initial failure no longer appears queued to readers.
- A successful private preparation request redirects with 303 to a status
  page. Pending GETs return 202. Parser errors distinguish oversized bodies
  from malformed submissions and use localized error pages.
- Added cross-issuer and cross-Collection denial tests with otherwise
  authorized readers.

The two maintainability concerns were duplicated withdrawal logic and
incorrect nullability in the job type. Withdrawal now uses a shared
operation, and public and private claims have separate types.

## Spec

The review found two partial requirements and three incorrect behaviors.
Prepared downloads now support single byte ranges after authorization.
Collection settings expose build progress and failure details. The other
three fixes cover recovery after a failed commit, validation of every
restored file and invalidation on media availability changes. The review
found no unrelated additions.

All eight standards findings and five spec findings were addressed. On
both axes the highest impact issue was losing the previous generation
during recovery from a failed commit.
