import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user || session.user.role !== 'superadmin') {
    return NextResponse.json({ error: 'Forbidden: Superadmin access required for debug endpoints' }, { status: 403 });
  }

  const { data: students, error: err1 } = await supabaseAdmin.from('users')
    .select('id, name, email, roll_no, branch, section, is_active, is_verified')
    .eq('role', 'student')
    .eq('is_verified', true)
    .eq('is_active', true);
  
  const { data: teachers, error: err2 } = await supabaseAdmin.from('users')
    .select('id, name, email, bio, profile_photo_url, last_seen_at')
    .eq('role', 'teacher')
    .eq('is_verified', true)
    .eq('is_active', true);

  return NextResponse.json({ students, err1, teachers, err2 });
}
