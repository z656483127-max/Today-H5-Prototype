const L = {};
const set = (files, layer) => files.forEach(f => L['server/tomorrow/' + f] = layer);
set(['voiceNotes.js','voiceHttp.js','voiceProviders.js','dueTime.js','calendarRelationTime.js','signalExtract.js','x9Feed.js','events/ingest.js','rules.js'], 1);
set(['judge/behaviorTag.js','judge/dayState.js','judge/dayStateInput.js','judge/decide.js','judge/feedbackSignals.js','judge/itemTags.js','judge/judge4.js','judge/valueOrder.js','judge/reasons/catalog.js','judge/wakeStore.js',
  'anchorCheck.js','admission.js','router.js','candidatePipeline.js','contextDecision.js','capacityInfer.js','timingInfer.js','suppression.js','feedbackShadow.js','feedbackDecision.js','feedbackAxes.js','qualityTags.js','riskGuards.js','memoryExtract.js','fourSelf.js','powerPressure.js','personProfile.js','personAtlas.js','insightL1.js','patternL2.js','riskL3.js','growthSignals.js','graduation.js','memoryContext.js','memoryTaboo.js','modelPreview.js','plannerDraft.js','calendarRelation.js','engagementQuota.js','midLoop.js','withdrawFeedback.js',
  'memory/delete.js','memory/extractConfirmation.js','memory/inject.js','memory/retrieve.js','memory/tier.js','memory/chatContext.js',
  'events/tagger.js','events/depth.js','events/counts.js','events/observation.js',
  'discovery/finder.js','discovery/repeatCandidates.js','discovery/graduate.js'], 2);
set(['memory.js','extractStore.js','feedback.js','relationGraph.js','calendarStore.js','messageStore.js','persona.js','x9Store.js','usageLedger.js','billingLedger.js','evidenceChain.js','textTruncate.js','sceneContext.js','automationState.js','messageReactions.js','taskProjection.js','proactiveAsk.js'], 3);
set(['events/record.js','events/state.js','memory/projection.js','discovery/candidateStore.js','discovery/eventReader.js'], 3);
set(['nightlyRunner.js','nightlyRebuild.js','automationScheduler.js','brake.js','brakePolicy.js','deliveryStates.js','proactiveScheduler.js','pushGuardian.js','memoryDecay.js','memoryRefresh.js','taskWorker.js','runService.js','planService.js','events/subscriptions.js','guardianQuota.js','slowLoop.js','taskDisposition.js'], 4);
set(['brief.js','briefForm.js','briefLadder.js','briefs.js','dynamicLayout.js','recipeRewrite.js','cardFeedbackReasons.js','modeContrast.js','pushService.js','pushCandidates.js','memoryHttp.js','runStream.js','insightBoard.js'], 5);

const crossCut = new Set(['server/tomorrow/ownerRead.js','server/tomorrow/actor.js','server/tomorrow/parseJsonObject.js','server/tomorrow/errorEnvelope.js','server/tomorrow/fileLock.js','server/tomorrow/feedbackId.js','server/tomorrow/priorityOf.js','server/tomorrow/events/identity.js']);
function layerOf(file) {
  if (L[file]) return L[file];
  if (crossCut.has(file)) return 0;
  if (file.startsWith('server/tomorrow/authn/')) return 0;
  if (file.startsWith('server/tomorrow/capabilities/')) return 1;
  if (file.startsWith('server/tomorrow/judge/')) return 2;
  if (file.startsWith('server/tomorrow/billing/')) return 0;
  if (file.startsWith('server/store/')) return 3;
  if (file.startsWith('server/ports/')) return 1;
  if (file.startsWith('app/api/') || file.startsWith('public/') || file.startsWith('components/')) return 5;
  if (['lib/llm.js','lib/prompts.js','lib/sources.js','lib/tools.js'].includes(file)) return 1;
  if (file.startsWith('lib/')) return 0;
  if (file.startsWith('server/p5/') || file.startsWith('server/pipeline/') || file.startsWith('server/domain/')) return -1;
  return 0;
}

export { layerOf };
