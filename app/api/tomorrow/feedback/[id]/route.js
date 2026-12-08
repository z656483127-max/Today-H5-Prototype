import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { withdrawFeedback } from '@/server/tomorrow/application/feedback';

export const dynamic = 'force-dynamic';

// 批次B：撤回显式反馈（删除该 feedbackId，其他任务/主题不受影响）。
// W3-A：DELETE 写端点接每 actor 每端点限流（401/403/429 由 ownerWriteSession 统一返回）。
export async function DELETE(request, { params }) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const { id } = await params;
  const receipt = request.headers.get('x-tomorrow-withdrawal-receipt') === '1';
  const result = withdrawFeedback(session.actor, id, receipt);
  return Response.json(result.body, { status: result.status, headers: session.headers });
}
