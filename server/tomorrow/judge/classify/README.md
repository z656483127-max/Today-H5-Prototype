# Classification bypass (Issue 4)

L2 pure module; no production imports, model calls, storage reads/writes or delivery.
`runClassifyBypass(input, {env, gates, feedback, nThreshold})` is disabled unless
`env.CLASSIFY_BYPASS === '1'`. Disabled returns `{enabled:false}` without reading input.

`input.labels` carries structured axis labels; their values are validated against AXES.
`input.p5` opts into the explicit P5 adapter. An explicit axis value (including unknown)
precedes adapter output. Bare text, absent evidence and unsupported enums are unknown;
this module does not pretend to infer natural-language labels or call a model.
Sources retain the input value and basis per axis. unknownFlags lists unknown axes.

Routing returns proposals only: `executed:false`. Actions in record and act_now describe
possible capabilities, not authorization to perform all side effects. Production adoption
must select the appropriate notify/todo or memory/diary target and apply owner authorization,
confirmation, quotas and delivery contracts. No pending queue is persisted in this batch;
`pending_confirmation` is the classification result for its future consumer.

Priority: taboo > suppressed > deferred > unknown > same-kind cooldown > combination table.
Cooldown requires caller-scoped feedback count and explicit positive integer threshold.
Caller must supply feedback for the current owner; this pure module reads no account data.

## Ratified contract clarification

CLASSIFY-MAP rev2 section 4 (632aa71) explicitly defines the conservative mapping:
low/normal/high -> unknown, now -> now; priority is not a time horizon. No default cooldown
threshold is invented. The contract rev2 is included in the branch ancestry.
P5 domain mapping: work->work, personal->life, health->health, social->people;
finance/news/device/other->unknown. P5 supplies no kind: kind remains unknown unless labels
provide evidence. Unsupported combinations never fall back to a card.

Tests include all 640 valid axis combinations (5 domains x 8 kinds x 4 intents x 4 urgencies),
all six routing groups and the six contract counterexample categories. These verify routing
semantics, not natural-language accuracy, production adoption or end-device delivery.
