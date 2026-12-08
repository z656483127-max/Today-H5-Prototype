// Public action descriptor carried by a negotiable hold in the notification protocol.
export function overrideNotificationAction(taskId) {
  return { label: '这条其实该告诉我', method: 'POST', path: '/api/tomorrow/brakes/override', body: { taskId } };
}
