// Record-level D7b axes are independent of the M07 aggregate quality vocabulary.
export const FEEDBACK_AXES = Object.freeze({
  helpfulness: Object.freeze(['yes', 'partial', 'no']),
  factualAccuracy: Object.freeze(['correct', 'incorrect']),
  timing: Object.freeze(['too_early', 'too_late', 'right_time']),
});

// Preserve presence: an omitted axis stays absent; explicitly supplied invalid
// values (including undefined/null) must reach the store's fail-closed validation.
export function pickFeedbackAxes(input) {
  const axes = {};
  for (const axis of Object.keys(FEEDBACK_AXES)) {
    if (Object.hasOwn(input, axis)) axes[axis] = input[axis];
  }
  return axes;
}
