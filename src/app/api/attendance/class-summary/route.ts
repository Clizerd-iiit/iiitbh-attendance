import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const subjectId = searchParams.get('subject_id');
  if (!subjectId) return NextResponse.json({ error: 'subject_id required' }, { status: 400 });

  const userId = (session.user.userId || (session.user as any).id) as string;
  const role = session.user.role;

  // SECURITY: Only teachers of this subject, superadmins, or delegated CRs can view class summary percentages
  if (role === 'teacher') {
    const { data: sub } = await supabaseAdmin.from('subjects')
      .select('teacher_ids').eq('id', subjectId).single();
    if (!sub?.teacher_ids?.includes(userId)) {
      return NextResponse.json({ error: 'Forbidden: You do not teach this subject' }, { status: 403 });
    }
  } else if (role === 'student') {
    const { hasActiveDelegationForSubject } = await import('@/lib/delegation');
    const isDelegated = await hasActiveDelegationForSubject(userId, subjectId);
    if (!isDelegated) {
      return NextResponse.json({ error: 'Forbidden: Student access restricted to own attendance summary' }, { status: 403 });
    }
  }

  const { data, error } = await supabaseAdmin
    .from('student_attendance_summary')
    .select('student_id, percentage')
    .eq('subject_id', subjectId);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ summary: data });
}
