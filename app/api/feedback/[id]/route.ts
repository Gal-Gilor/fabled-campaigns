import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { updateFeedbackStatus } from '@/db';
import { feedbackStatusSchema, isAdminEmail, isSameOrigin } from '../../../lib/feedback';

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(request.headers)) {
    return NextResponse.json({ error: 'Forbidden', reason: 'bad-origin' }, { status: 403 });
  }

  const session = await auth();
  if (!isAdminEmail(session?.user?.email, process.env.ADMIN_EMAILS)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const { id } = await params;
  const parsed = feedbackStatusSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid status' }, { status: 400 });
  }

  const updated = await updateFeedbackStatus(id, parsed.data.status);
  if (!updated) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
