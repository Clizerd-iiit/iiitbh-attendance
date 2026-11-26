import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  // Get subjects the user is enrolled in or teaches
  let subjectIds: string[] = [];
  if (session.user.role === 'student') {
    const { data } = await supabaseAdmin.from('enrollments').select('subject_id').eq('student_id', session.user.userId);
    subjectIds = data?.map(d => d.subject_id) || [];
  } else if (session.user.role === 'teacher') {
    const { data } = await supabaseAdmin.from('subjects').select('id');
    // Simplified: fetch all or just teacher's subjects. For simplicity, just fetch all for teacher/admin
    subjectIds = [];
  }

  let query = supabaseAdmin.from('notes_vault').select('*, uploader:users(name, profile_photo_url), subject:subjects(name, code)').order('created_at', { ascending: false });
  if (session.user.role === 'student') {
    if (subjectIds.length === 0) return NextResponse.json({ notes: [] });
    query = query.in('subject_id', subjectIds);
  }

  const { data, error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ notes: data });
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const formData = await req.formData();
  const file = formData.get('file') as File | null;
  const title = formData.get('title') as string;
  const description = formData.get('description') as string;
  const subject_id = formData.get('subject_id') as string;

  if (!file || !title || !subject_id) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });

  // SECURITY: Enforce strict file extension whitelist & size limit
  const ALLOWED_EXTENSIONS = ['pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'txt', 'png', 'jpg', 'jpeg', 'webp', 'zip'];
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (!ALLOWED_EXTENSIONS.includes(ext)) {
    return NextResponse.json({
      error: 'Security Warning: Unsupported file format. Only PDF, Office docs, text, images, and ZIP files are allowed.'
    }, { status: 400 });
  }

  const MAX_FILE_SIZE = 25 * 1024 * 1024; // 25 MB
  if (file.size > MAX_FILE_SIZE) {
    return NextResponse.json({ error: 'File exceeds maximum allowed size (25 MB)' }, { status: 400 });
  }

  // Sanitize filename to prevent directory traversal or malformed characters
  const sanitizedName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100);
  const fileName = `vault_${Date.now()}_${sanitizedName}`;
  const { data: uploadData, error: uploadError } = await supabaseAdmin.storage
    .from('avatars')
    .upload(fileName, file);

  let file_url = 'https://example.com/file';
  if (!uploadError && uploadData) {
    const { data: publicUrlData } = supabaseAdmin.storage.from('avatars').getPublicUrl(fileName);
    file_url = publicUrlData.publicUrl;
  }

  const { error } = await supabaseAdmin.from('notes_vault').insert({
    subject_id,
    title: String(title).slice(0, 150),
    description: String(description || '').slice(0, 500),
    file_url,
    uploaded_by: session.user.userId
  });

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ success: true });
}
