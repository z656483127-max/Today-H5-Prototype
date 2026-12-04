# Collect types bypass · COLLECT-MAP v1

`runCollectTypes(input, {env, aliases})` returns `{enabled:false}` unless COLLECT_TYPES is exactly
`1`. Disabled execution does not inspect input. Enabled output is `{enabled:true,envelope}`.
No storage, model, network or wall-clock access. Registered L3 because it composes L2 identity
and L3 fourHashes. No production caller was added.

## Input and unknown

New data: `{type?,owner,source,occurredAt,recordedAt,payload,entities?,identityKey?,version?,parentContent?}`.
Explicit Event/Sample/Document is accepted; absent type is inferred only from concrete metric+finite
numeric value (Sample), or filename/mime (Document). Conflicting structural signals are unknown.
Unspecified text is not automatically an Event. No NLP/entity role guessing.
`occurredAt` parses to ISO or null; it never falls back to recordedAt/current time.
`recordedAt` is separately required for audit hash computation. Missing audit metadata yields
null hashes/identity/id plus unknown flags; this avoids inventing audit time.
Unsupported JSON payload values have no hash instead of collapsing NaN/undefined into null.

Existing journal projection: `{record:{event_id,actor,channel,identity_key,occurred_at,text,hashes_json}}`.
It preserves Event identity and hashes. Explicit conflicting owner is rejected.
`payload` preserves original text/data, while entityRefs retain every raw mention.
Aliases are explicit rows `{owner,source,alias,entityId,basis:'user_explicit'|'memory_fixed'}`.
Unknown scope, missing basis, guessed roles or ambiguous target IDs never merge.
Two role aliases merge only if explicit dictionary rows share an entityId.

## Reuse, not a second journal

Imports existing `identityKeyOf/eventIdOf` and `computeFourHashes` only; no new hash or dedup engine.
Type+source+content identity is encoded as an unambiguous JSON tuple before existing identityKeyOf.
Sample/Document prefix serialized content with their type before existing four-hash calculation.
Owner remains scoped by eventIdOf. Existing journal Events keep their original identity untouched.
New first-version valid envelopes expose `recordInput` for the existing recordEvent entry;
this is an unexecuted handoff descriptor, not a write or a persisted typed schema.
It uses the existing system channel to avoid treating Sample/Document as owner speech.
The descriptor's text is canonical typed content; raw payload remains in the envelope.
Invalid occurredAt and non-first-version/parented envelopes have no write handoff because the
current recordEvent entry defaults missing time and only supports its original version contract.
The integration test explicitly invokes recordEvent in a temporary child-process database and
proves same-type dedup, cross-type separation and exact persisted four hashes.

No production record.js wiring, schema migration or persistent entity dictionary is included.
Those remain a later adoption task. A future consumer must authorize owner, transport raw payload
and type metadata appropriately, and preserve unknown time semantics before enabling writes.
