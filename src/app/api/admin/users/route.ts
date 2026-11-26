import { z } from 'zod';
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { logAudit } from '@/lib/audit';


const userUpdateSchema = z.object({
  id: z.string().uuid(),
  name: z.string().optional(),
  roll_no: z.string().optional(),
  section: z.string().optional(),
  branch: z.string().optional(),
  group: z.string().optional(),
  sub_group: z.string().optional(),
  is_cr: z.boolean().optional(),
  is_active: z.boolean().optional(),
  bio: z.string().nullable().optional(),
  profile_photo_url: z.string().nullable().optional(),
  email: z.string().email().optional(),
  role: z.enum(['student', 'teacher', 'superadmin']).optional(),
}).catchall(z.any());

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const role      = searchParams.get('role');
  const subjectId = searchParams.get('subject_id');

  const userId = (session.user.userId || (session.user as any).id) as string;
  let isAllowed = ['teacher', 'superadmin'].includes(session.user.role as string) || !!(session.user as any).isPseudoadmin;
  if (!isAllowed && session.user.role === 'student' && subjectId && userId) {
    const { hasActiveDelegationForSubject } = await import('@/lib/delegation');
    isAllowed = await hasActiveDelegationForSubject(userId, subjectId);
  }

  if (!isAllowed) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  let query = supabaseAdmin.from('users').select('*').order('name');
  if (role) {
    if (role === 'admin') {
      query = query.filter('signup_info->>is_pseudoadmin', 'eq', 'true');
    } else {
      query = query.eq('role', role);
    }
  }

  const isPseudoadmin = !!(session.user as any)?.isPseudoadmin;

  if (isPseudoadmin) {
    // Pseudoadmins should never see SuperAdmins
    if (role === 'superadmin') return NextResponse.json({ users: [] });
    query = query.neq('role', 'superadmin');
  }

  if (subjectId) {
    const { data: enrollments } = await supabaseAdmin.from('enrollments')
      .select('student_id').eq('subject_id', subjectId);
    const ids = (enrollments || []).map((e: { student_id: string }) => e.student_id);
    if (ids.length === 0) return NextResponse.json({ users: [] });
    query = query.in('id', ids);
  }

  if (!isPseudoadmin && (session.user.role === 'teacher' || session.user.role === 'student')) {
    // Re-apply the same query logic but with restricted select fields
    let safeQuery = supabaseAdmin.from('users')
      .select('id, name, email, roll_no, section, semester, profile_photo_url, is_active, signup_info, branch')
      .order('name')
      .eq('role', 'student'); // Ensure teachers only see students

    if (subjectId) {
      const { data: enrollments } = await supabaseAdmin.from('enrollments')
        .select('student_id').eq('subject_id', subjectId);
      const ids = (enrollments || []).map((e: { student_id: string }) => e.student_id);
      if (ids.length === 0) return NextResponse.json({ users: [] });
      safeQuery = safeQuery.in('id', ids);
    }

    const { data, error } = await safeQuery;
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    const sanitized = (data || []).map((u: any) => {
      const safeSignup = u.signup_info ? { ...u.signup_info, has_face_id: !!u.signup_info.face_descriptor } : null;
      if (safeSignup) delete safeSignup.face_descriptor;
      return { ...u, signup_info: safeSignup, has_face_id: !!u.signup_info?.face_descriptor };
    });
    return NextResponse.json({ users: sanitized });
  }

  const { data, error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const sanitized = (data || []).map((u: any) => {
    const safeSignup = u.signup_info ? { ...u.signup_info, has_face_id: !!u.signup_info.face_descriptor } : null;
    if (safeSignup) delete safeSignup.face_descriptor;
    return { ...u, signup_info: safeSignup, has_face_id: !!u.signup_info?.face_descriptor };
  });
  return NextResponse.json({ users: sanitized });
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user || session.user.role !== 'superadmin')
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const body = await req.json();
  const signupInfo = { branch: body.branch, group: body.group, sub_group: body.sub_group };
  const { data, error } = await supabaseAdmin.from('users').insert({
    name: body.name, email: body.email, role: body.role,
    roll_no: body.roll_no, section: body.section,
    semester: body.semester, is_active: true,
    profile_completed: true, is_verified: true, verification_status: 'approved',
    signup_info: signupInfo,
  }).select().single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  await logAudit({
    userId: session.user.userId!, action: 'CREATE_USER',
    tableName: 'users', recordId: data.id,
    newValue: { email: body.email, role: body.role },
  });

  return NextResponse.json({ user: data });
}

export async function PATCH(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const isSuperAdmin = session.user.role === 'superadmin';
  const isTeacher = session.user.role === 'teacher';
  const isPseudoadmin = !!(session.user as any)?.isPseudoadmin;

  if (!isSuperAdmin && !isTeacher && !isPseudoadmin) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  let body;
  try {
    body = userUpdateSchema.parse(await req.json());
  } catch (e: any) {
    return NextResponse.json({ error: 'Invalid input data', details: e.errors }, { status: 400 });
  }
  const { id, ...updates } = body;

  if (isPseudoadmin) {
    const { data: targetUser } = await supabaseAdmin.from('users').select('id, role, branch, signup_info').eq('id', id).single();
    if (!targetUser) return NextResponse.json({ error: 'User not found' }, { status: 404 });
    if (targetUser.role === 'superadmin') {
      return NextResponse.json({ error: 'Forbidden: Cannot edit SuperAdmin' }, { status: 403 });
    }
    if (targetUser.role !== 'student') {
      return NextResponse.json({ error: 'Forbidden: Pseudoadmins can only edit students' }, { status: 403 });
    }
    const myBranch = ((session.user as any)?.pseudoadminBranch || '').toUpperCase().trim();
    const targetBranch = (targetUser.signup_info?.branch || targetUser.branch || '').toUpperCase().trim();
    if (myBranch && targetBranch && myBranch !== targetBranch) {
      return NextResponse.json({ error: `Forbidden: You can only edit students from your branch (${myBranch})` }, { status: 403 });
    }
  }

  if (session.user.role === 'teacher' || isPseudoadmin) {
    const safeKeys = ['name', 'roll_no', 'section', 'branch', 'group', 'sub_group', 'is_cr', 'is_active', 'bio', 'profile_photo_url', 'email'];
    Object.keys(updates).forEach(k => { if (!safeKeys.includes(k)) delete updates[k]; });
  }

  // Extract branch/group/pseudoadmin and move to signup_info
  if (
    updates.branch !== undefined ||
    updates.group !== undefined ||
    updates.sub_group !== undefined ||
    updates.is_pseudoadmin !== undefined ||
    updates.pseudoadmin_branch !== undefined
  ) {
    const { data: user } = await supabaseAdmin.from('users').select('signup_info').eq('id', id).single();
    const info = { ...(user?.signup_info || {}) };
    if (updates.branch !== undefined) { info.branch = updates.branch; delete updates.branch; }
    if (updates.group !== undefined) { info.group = updates.group; delete updates.group; }
    if (updates.sub_group !== undefined) { info.sub_group = updates.sub_group; delete updates.sub_group; }
    
    if (updates.is_pseudoadmin !== undefined) {
      // Only real superadmin can appoint or revoke pseudoadmin
      if (session.user.role !== 'superadmin') {
        return NextResponse.json({ error: 'Only SuperAdmin can appoint Branch Admins' }, { status: 403 });
      }
      info.is_pseudoadmin = !!updates.is_pseudoadmin;
      info.pseudoadmin_branch = updates.pseudoadmin_branch || info.branch || 'CSE';
      delete updates.is_pseudoadmin;
      delete updates.pseudoadmin_branch;

      // Also sync to system_settings for fast indexing
      if (info.is_pseudoadmin) {
        await supabaseAdmin.from('system_settings').upsert({
          key: `pseudoadmin_${id}`,
          value: JSON.stringify({
            is_pseudoadmin: true,
            branch: info.pseudoadmin_branch,
            appointed_at: new Date().toISOString(),
            appointed_by: session.user.userId,
          }),
          updated_at: new Date().toISOString(),
        });
      } else {
        await supabaseAdmin.from('system_settings').delete().eq('key', `pseudoadmin_${id}`);
      }
    }
    updates.signup_info = info;
  }

  const { error } = await supabaseAdmin.from('users').update(updates).eq('id', id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  let auditAction = 'UPDATE_USER';
  if (body.is_pseudoadmin !== undefined) {
    auditAction = body.is_pseudoadmin ? 'APPOINT_BRANCH_ADMIN' : 'REVOKE_BRANCH_ADMIN';
  } else if (body.is_cr !== undefined) {
    auditAction = body.is_cr ? 'APPOINT_CR' : 'REVOKE_CR';
  }

  await logAudit({
    userId: session.user.userId!,
    action: auditAction,
    tableName: 'users',
    recordId: id,
    newValue: { ...updates, is_pseudoadmin: body.is_pseudoadmin, branch: body.pseudoadmin_branch },
  });

  return NextResponse.json({ success: true });
}

export async function DELETE(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user || session.user.role !== 'superadmin')
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const { searchParams } = new URL(req.url);
  const id = searchParams.get('id');
  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });

  // Block self-delete only
  if (id === session.user.userId)
    return NextResponse.json({ error: 'Apna khud ka account delete nahi kar sakte' }, { status: 400 });

  // Fetch user details before deleting (for audit + storage cleanup)
  const { data: user } = await supabaseAdmin.from('users')
    .select('name, email, role, profile_photo_url')
    .eq('id', id).single();

  if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 });

  const errors: string[] = [];

  // 1. Delete profile photo from Supabase Storage
  if (user.profile_photo_url) {
    try {
      const marker = '/profile-photos/';
      const idx = (user.profile_photo_url as string).indexOf(marker);
      if (idx !== -1) {
        const storagePath = (user.profile_photo_url as string).substring(idx + marker.length);
        const { error: storageErr } = await supabaseAdmin.storage
          .from('profile-photos').remove([storagePath]);
        if (storageErr) errors.push('storage: ' + storageErr.message);
      }
    } catch (e) {
      errors.push('storage cleanup failed');
    }
  }

  // 2. Delete user_sessions
  await supabaseAdmin.from('user_sessions').delete().eq('user_id', id);

  // 3. Delete attendance records (as student)
  await supabaseAdmin.from('attendance').delete().eq('student_id', id);

  // Delete leave_requests (even though feature is removed, table may have old records)
  await supabaseAdmin.from('leave_requests').delete().eq('student_id', id);

  // Delete poll_votes (as student)
  await supabaseAdmin.from('poll_votes').delete().eq('student_id', id);

  // 4. Delete enrollments (as student)
  await supabaseAdmin.from('enrollments').delete().eq('student_id', id);

  // 6. If teacher: nullify their subjects & announcements, delete their classes
  if (user.role === 'teacher') {
    // Get teacher subjects
    const { data: teacherSubjects } = await supabaseAdmin.from('subjects')
      .select('id').eq('teacher_id', id);
    const subjectIds = (teacherSubjects || []).map((s: { id: string }) => s.id);

    if (subjectIds.length > 0) {
      // Delete attendance for those subjects' classes
      const { data: classesList } = await supabaseAdmin.from('classes')
        .select('id').in('subject_id', subjectIds);
      const classIds = (classesList || []).map((c: { id: string }) => c.id);
      if (classIds.length > 0) {
        await supabaseAdmin.from('attendance').delete().in('class_id', classIds);
        
        // Delete polls and poll_votes for these classes
        const { data: pollsList } = await supabaseAdmin.from('polls').select('id').in('class_id', classIds);
        const pollIds = (pollsList || []).map(p => p.id);
        if (pollIds.length > 0) {
          await supabaseAdmin.from('poll_votes').delete().in('poll_id', pollIds);
          await supabaseAdmin.from('polls').delete().in('id', pollIds);
        }
      }

      // Delete the classes themselves
      await supabaseAdmin.from('classes').delete().in('subject_id', subjectIds);

      // Delete enrollments in those subjects
      await supabaseAdmin.from('enrollments').delete().in('subject_id', subjectIds);

      // Nullify teacher_id on subjects (keep subjects as record or delete)
      await supabaseAdmin.from('subjects').update({ teacher_id: null }).eq('teacher_id', id);
    }

    // Delete announcements by this teacher
    await supabaseAdmin.from('announcements').delete().eq('teacher_id', id);
  }

  // Nullify notes_vault uploads (keep notes but remove user ref)
  await supabaseAdmin.from('notes_vault').update({ uploaded_by: null }).eq('uploaded_by', id);

  // 7. Nullify references in audit_logs (keep logs but remove user ref)
  await supabaseAdmin.from('audit_logs').update({ user_id: null }).eq('user_id', id);

  // 8. Nullify system_settings updated_by references
  await supabaseAdmin.from('system_settings').update({ updated_by: null }).eq('updated_by', id);

  // 9. Nullify verified_by in users table
  await supabaseAdmin.from('users').update({ verified_by: null }).eq('verified_by', id);

  // 10. Finally delete the user
  const { error: deleteError } = await supabaseAdmin.from('users').delete().eq('id', id);
  if (deleteError) return NextResponse.json({ error: deleteError.message }, { status: 500 });

  // 11. Audit log this deletion (under current admin's ID)
  await logAudit({
    userId: session.user.userId!, action: 'DELETE_USER',
    tableName: 'users', recordId: id,
    oldValue: { name: user.name, email: user.email, role: user.role },
  });

  return NextResponse.json({
    success: true,
    warnings: errors.length > 0 ? errors : undefined,
  });
}
