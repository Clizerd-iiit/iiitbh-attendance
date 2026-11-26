import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { logAudit } from '@/lib/audit';

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await req.json();
  const { name, profession, rollNo, branch, section, subjectName, subjectCode, photoUrl } = body;

  if (!name?.trim()) return NextResponse.json({ error: 'Name required' }, { status: 400 });
  if (profession === 'student' && !rollNo?.trim())
    return NextResponse.json({ error: 'Roll No required' }, { status: 400 });
  if (profession === 'teacher' && (!subjectName?.trim() || !subjectCode?.trim()))
    return NextResponse.json({ error: 'Subject name and code required' }, { status: 400 });

  // Fetch existing user to enforce RBAC and prevent privilege escalation
  const { data: existingUser } = await supabaseAdmin
    .from('users')
    .select('id, role, profile_completed, is_verified, verification_status, signup_info')
    .eq('email', session.user.email)
    .single();

  // If already a superadmin, protect the superadmin role unconditionally
  let assignedRole = profession === 'teacher' ? 'teacher' : 'student';
  if (existingUser?.role === 'superadmin') {
    assignedRole = 'superadmin';
  } else if (existingUser?.profile_completed) {
    // If user already finished profile, do NOT permit changing roles (e.g. student -> teacher)
    assignedRole = existingUser.role;
  }

  // Teachers require SuperAdmin manual verification
  const isTeacherClaim = assignedRole === 'teacher';
  const isAlreadyApprovedTeacher = existingUser?.role === 'teacher' && existingUser?.verification_status === 'approved';
  
  const currentSignupInfo = existingUser?.signup_info || {};
  const newSignupData = profession === 'teacher'
    ? { subject_name: subjectName, subject_code: subjectCode }
    : { roll_no: rollNo, branch, section };
  const mergedSignupInfo = { ...currentSignupInfo, ...newSignupData };

  const updates: Record<string, unknown> = {
    name,
    role: assignedRole,
    profile_completed: true,
    verification_status: (isTeacherClaim && !isAlreadyApprovedTeacher) ? 'pending' : (existingUser?.verification_status || 'approved'),
    is_verified: (isTeacherClaim && !isAlreadyApprovedTeacher) ? false : (existingUser?.is_verified ?? true),
    signup_info: mergedSignupInfo,
    updated_at: new Date().toISOString(),
  };

  if (rollNo) updates.roll_no = rollNo;
  if (branch) updates.branch = branch;
  if (section) updates.section = section;
  if (photoUrl) {
    updates.profile_photo_url  = photoUrl;
    updates.photo_change_count = 1;
    updates.photo_month_year   = new Date().toISOString().substring(0, 7);
  }

  const { error } = await supabaseAdmin
    .from('users').update(updates).eq('email', session.user.email);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  await logAudit({
    userId: session.user.userId!,
    action: 'PROFILE_SETUP',
    tableName: 'users',
    newValue: { role: assignedRole, name, signup_info: mergedSignupInfo },
  });

  return NextResponse.json({ success: true });
}
