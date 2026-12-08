# Collect types bypass · COLLECT-MAP v1

`runCollectTypes(input, {env, aliases})` returns `{enabled:false}` unless COLLECT_TYPES is exactly
`1`. Disabled execution does not inspect input. Enabled output is `{enabled:true,envelope}`.
normalizeCollected remains pure. Enabled runCollectTypes now routes valid Event envelopes to the existing recordEvent/eventJournal; Sample/Document stay envelope-only. No new storage engine or HTTP entry is introduced.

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

Reuses existing `identityKeyOf/eventIdOf`, `computeFourHashes` and `recordEvent`; no new hash or dedup engine.
Type+source+content identity is encoded as an unambiguous JSON tuple before existing identityKeyOf.
Sample/Document prefix serialized content with their type before existing four-hash calculation.
Owner remains scoped by eventIdOf. Existing journal Events keep their original identity untouched.
New first-version valid envelopes expose `recordInput` for the existing recordEvent entry;
the pure normalizer does not execute it. runCollectTypes executes it only for valid Event envelopes,
retaining type in existing tags_json.collection.type; Sample/Document are never written by this router.
It uses the system channel so collected content cannot assert the owner's chat/voice state.
Invalid occurredAt/recordedAt and non-first-version/parented Events are explicitly rejected.
Repeated Events return the first journal audit receipt; identity/content conflicts are explicit errors.
Existing journal projections retain their identity/hashes without being appended again.
COLLECT_TYPES unset stays zero-write. No model call, new database or persistent alias dictionary.

P1c: Sample身份使用完整occurredAt而非仅日期，同日同值不同时点不误合并；未知采样时间保持id=null。已有Event类型冲突显式拒绝；原型字段不作显式依据。新typed Event把原始source和entityRefs附加到既有tags_json.collection，投影读回恢复JSON payload/source/entityRefs；旧无元数据记录保持旧原文/通道口径，无法恢复的信息不猜。Event身份正文冲突在journal事务内、任何派生/计数更新前拒绝。
