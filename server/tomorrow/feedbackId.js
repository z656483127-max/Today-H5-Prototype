export function validNewFeedbackId(id) {
  return typeof id === 'string' && id.length <= 128 && Boolean(id.trim()) && id.isWellFormed() && !id.includes('\0');
}
