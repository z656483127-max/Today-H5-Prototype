# GPT review: judgment contracts rev2 and bypass features

Date: 2026-12-04 (client timezone America/Tijuana).
Reviewed baseline: `76dcddf387527368e24ef353c6b363f01a2e3f4f` (master, local and GitHub matched).
Delivery branch: `gpt/judge-features-review`. This branch changes this report only. No core fixes are included.

## Decision

Contract rev2 addresses the earlier review in direction, but the implementation is **not ready to support an adoption decision or a claim of a completed comparative evaluation**. First harden the evaluator and runtime entry. Production adoption remains disabled. A report of 31 feature examples passing is not evidence of improved Feed decisions.

## Review method and actual execution

1. Source/contract pass: read COLLAB-GITHUB.md, all five judge/contract documents, semantics.js/.mjs, compare.js, bypassRunner.mjs, tests and holdout metadata; trace back to existing evidence, time and decision contracts discussed in prior reviews.
2. Existing-test pass: `node --test server/tomorrow/judge/features/semantics.test.mjs server/tomorrow/judge/features/holdout.test.mjs`: **11/11 test items passed, exit 0**. The holdout file has **31 cases, 33 expected feature-field assertions, zero expected decision assertions**.
3. Adversarial pass: execute exported functions directly against synthetic counterexamples, then spawn the actual .mjs CLI with a temporary synthetic input. Results below reproduce gaps outside the existing tests. No live user data or external model calls were used.

No full-suite, deployment or production-instance claim is made for this read-only review. Main worktree was clean. Protected .data/store.json SHA256 after checks remained `5E8839C8CCFF09382B9771447FC6445D48A2B826EF5287E3CBF9EADE9EEBEA71`.

## Findings

### F1 — P1: runtime and tests use different implementations; shipped CLI silently does nothing

- `semantics.test.mjs` and `holdout.test.mjs` import `semantics.js`; `bypassRunner.mjs:4` imports a copied `semantics.mjs`.
- The copies have already diverged. With two fresh evidence entries containing identical `claimKey` and identical `claimValue`, `.js` returns `provided`, but `.mjs` returns `conflicting`. Novelty timestamp parsing also differs.
- `bypassRunner.mjs:45` only enters its CLI block when argv ends with `bypassRunner.js`; the checked-in file is .mjs. Its usage comment refers to the nonexistent .js runner.
- Actual spawn: `node server/tomorrow/judge/features/bypassRunner.mjs --tasks <temporary synthetic tasks.json> --out <temporary report.json>` returned **exit 0, no stdout, reportExists=false**.

Required: one implementation authority, a real .mjs entrypoint check, and a child-process smoke test asserting that the report is produced and valid. Do not maintain synchronized source copies by convention.

### F2 — P1: comparison reports zero errors when both policies are wrong

`compare.js:28-45` counts selected regressions only, but labels them falsePos/falseNeg/errorRate. Reproduction:

```js
computeMetrics(buildComparison({
  baseline: [{id:'x', decision:'keep'}],
  candidate: [{id:'x', decision:'keep'}],
  snapshotMeta: {}
}), [{id:'x', expected:'hide'}])
```

Actual result: `falsePos=0, falseNeg=0, matched=0, labeledDenominator=1, errorRate=0`.

Other gaps:
- Only `keep/reform` count as visible; actual API values `give_now/give_brief` silently count as hidden unless adapted.
- `buildComparison` iterates baseline only: candidate-only IDs vanish. Missing, duplicate and invalid records are not validated.
- Form differences are inside an else-if chain and are not independently counted.
- Baseline absolute errors, candidate absolute errors, improvements and regressions are not separately reported.
- `simulateWithFeature` forces baseline form back into the output, so its interface cannot simulate a form-only improvement.
- Runner currently calculates feature distributions; it does not run the comparative decision evaluator.

Required: normalize/validate enums, use the union of sample IDs, compute separate baseline/candidate confusion counts plus changes, count form differences independently, and make unknown/unlabeled denominators explicit. Malformed/missing decisions must not silently become hide. Add four combination cases: both correct, both wrong, improvement, regression; then missing/new/duplicate IDs and form-only changes.

### F3 — P1: fixed evaluation time is not propagated throughout the feature computation

`evaluateFeatures` only passes its selected nowMs to urgency. Novelty receives the original input object, while evidenceStatusFeature always calls wall-clock Date.now(). `input.nowMs || Date.now()` also replaces a legitimate zero timestamp. Evidence expiry checks use `<`, leaving equality fresh.

Reproduction: fixed snapshot time `2000-01-01T00:00:00Z`, evidence valid until `2001-01-01T00:00:00Z`: output is `to_verify/all_stale` using today's clock, despite the evidence being fresh at the snapshot time.

Urgency is described as a windowOf mapping but implements a rolling 24-hour threshold independently, rather than the existing calendar-day/window/precision rules. If intentionally different, name/version and evaluate that difference; do not describe it as an existing-function mapping.

Required: validate one explicit clock and pass it through every dependent function; define boundary equality and no-deadline vs unknown; use the existing time authority via an adapter or explicitly specify a new semantic policy. Test cross-day/timezone boundaries and invalid clocks.

### F4 — P1: evidence and input binding do not implement the contracted provenance

- `evidenceStatusFeature({evidence:[null]})` returns `provided/fresh_evidence`. An invalid or missing expiry can also be treated as fresh.
- F1 outputs `evidenceRef:[]` even when declaring user_explicit or a rule match; there is no resolver checking quote location and object ownership.
- `bypassRunner` reads `t.evidence`, but persisted plan evidence is normally under `t.result.evidence` and is an object. A synthetic task with a valid saved result therefore reports missing evidence.
- Runner does not supply owner/history/contentHash/gaps/tool availability/explicit stance, leaving several features unassessed by construction.
- Fingerprint only covers text/dueAt/disposition and is truncated to 16 hex characters. Changing explicitStance from important to not_important changes the feature but leaves the fingerprint identical. Evidence, relation advice, history and capabilities have the same invalidation gap.
- bindings.basis is a single rule string, while per-feature basis is an array of reason codes. Document the distinction between origin and reasons rather than mixing their types.
- validUntil=null is documented with freshness checking, but no binding validation/consumption step enforces it.

Required: adapt real snapshot shapes and resolve existing evidence rather than inventing fresh evidence from a nonempty array. Bind each feature to all its actual dependency versions/fingerprints, with a documented canonical serialization; isolate owner/object references. Add invalid evidence, same-size/version change, missing freshness, changed evidence/stance/history and wrong-owner reference cases.

### F5 — P1: importance precedence and negation can reverse explicit intent

Actual executions:

```text
{explicitStance:'important', text:'这件事很重要，排版随便'}
 -> not_important / user_explicit

{text:'这不是小事，必须认真处理'}
 -> not_important / user_explicit
```

The first negative-keyword branch executes before explicit positive stance, and substring matching ignores clause scope, negation, quotations and whose opinion is expressed. These are not safe grounds for calling the result a confirmed user preference.

Required: validated explicit stance takes precedence; unsupported, conflicting or ambiguous language can return unknown. Bind matched excerpts and their scope. Add negation, mixed clauses, quoted third-party speech and conflicting explicit inputs before increasing rule coverage.

### F6 — P1: novelty treats insufficient coverage and invalid chronology as known results

Actual executions:
- Same owner/identity with a recent record but **both content hashes missing** -> duplicate/same_content.
- A record **one day after nowMs** is included and can produce duplicate.

Code also uses “any history row for this owner exists” as full coverage, then reports first_seen for an unmatched key. That is not proof that the relevant history window was covered. Latest selection subtracts observedAt strings, so ISO timestamps produce NaN comparison even in the corrected .js filter.

Required: explicit history coverage metadata, lower and upper time bounds, normalized timestamps for filtering AND ordering, comparison evidence for duplicate/updated, deterministic tie breaking and exclusion of the current observation. Insufficient information -> unknown, not duplicate or first_seen.

### F7 — P1 for adoption evidence: existing tests do not prove the named system properties

Tests labelled taboo, execution authorization, expired features and unknown combinations inspect feature shape or values; they do not drive candidate results through the corresponding production/simulated gate or cap/ctx/timing branches. This is acceptable as initial unit coverage but cannot be described as those integration contracts passing.

Commit `3131cf3` explicitly records first-run calibration of feature logic plus an expected-label adjustment (`ho-024`) alongside the holdout. This shows the examples participated in development/calibration; meta.frozen=true alone cannot establish an independent held-out evaluation.

Required: preserve the current examples unchanged as a development/regression benchmark; create a separately versioned, independently labelled evaluation set not used for tuning. Validate the clock and gate integrations separately. New holdout ownership/label revision rules must make intended corrections visible rather than silently modifying frozen labels.

### F8 — P2: rev2 documents append corrections but retain contradictory normative text

Examples:
- INPUT-MAP retains the old window function name/default summaries and “only add a third state” before the correction appendix.
- ADOPT-ROLLBACK still requires statistically significant improvement, while BYPASS-EVAL rev2 explicitly rejects that claim for 30-50 cases.
- PERIPHERAL-INPUTS says execution state includes done and that disposition can be written back by decide; done belongs to disposition, and decide must remain read-only.
- Snapshot equality should pin shared inputs/time while separately identifying baseline policy version and candidate policy version; they need not be the same policy version.
- CLI can currently write to any --out path, including the input or a production path; “dedicated evaluation location” is prose only. A future enabled runner must enforce a safe output root and reject overwrite of input/production files. FEATURE_BYPASS is documented but not enforced by the current CLI path.
- COLLAB-GITHUB current-baseline paragraph says 9fcb092, while cloud/local master is 76dcddf; use actual branch SHA for each delivery.

Required: consolidate each contract into one authoritative rev2 text rather than leaving conflicting rules in appendices; distinguish current implementation, proposed behavior and adoption-only obligations.

## Recommended next batch

**Next batch: harden the offline evaluation foundation; do not adopt features in production yet.**

1. Unify semantic implementation, repair and smoke-test CLI, enforce output isolation and feature flag.
2. Repair comparison accounting and normalize actual decision enums; add explicit denominators and changes.
3. Fix one-clock propagation and real-snapshot/evidence/binding adapters.
4. Add the reproduced counterexamples to new nonfrozen regression tests; preserve existing frozen examples.
5. Run a fixed synthetic baseline/candidate comparison end-to-end with all errors visible, then evaluate the independently held-out set. Do not claim improvements from feature-label matches alone.

Proposed write domains for approval before implementation: judge/features/ implementation/runner/comparison/new tests; judge/contract/ consolidated text; fiveLayers.mjs only if registrations change; package.json test mounting. No chat/*, application/chat.js, public/tomorrow.html, lib/prompts.js, frozen ds-* or existing frozen holdout labels.

## GitHub handoff

Connected GitHub account: z656483127-max. Private repository read and push permission were returned by the connector; Git ls-remote independently matched master. This report is delivered via the branch above, not via a patch file. Actual push status is supplied with the final handoff after the command completes. DSH remains responsible for merge and deployment.
