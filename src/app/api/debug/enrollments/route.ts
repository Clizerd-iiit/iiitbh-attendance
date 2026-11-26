import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user || session.user.role !== 'superadmin') {
    return NextResponse.json({ error: 'Forbidden: Superadmin access required' }, { status: 403 });
  }

  const { searchParams } = new URL(req.url);
  const studentId = searchParams.get('studentId');
  if (!studentId) {
    return NextResponse.json({ error: 'Missing studentId' }, { status: 400 });
  }
  
  const { data: enrollments, error: enrError } = await supabaseAdmin
    .from('enrollments')
    .select('*')
    .eq('student_id', studentId);
    
  if (enrError) return NextResponse.json({ error: enrError.message }, { status: 500 });

  const subjectIds = (enrollments || []).map(e => e.subject_id);
  let subjectsData: any[] = [];
  let subError = null;
  if (subjectIds.length > 0) {
    const res = await supabaseAdmin
      .from('subjects')
      .select('id, name, code, teacher_ids')
      .in('id', subjectIds);
    subjectsData = res.data || [];
    subError = res.error;
  }
    
  return NextResponse.json({ enrollments, subjectsData, subError });
}
