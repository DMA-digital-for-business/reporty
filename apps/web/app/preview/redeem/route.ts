import { cookies } from 'next/headers';
import { isUuid } from '@reporty/shared';
import { previewCookie } from '@/lib/dashboard-preview';
import { newToken, validToken } from '@/lib/invitation-token';
import { createClient } from '@/lib/supabase/server';

const denied = () => Response.json({ error: 'Anteprima non disponibile.' }, { status: 403 });

export async function POST(request: Request) {
  if (request.headers.get('sec-fetch-site') !== 'same-origin' ||
    !request.headers.get('content-type')?.startsWith('application/json')) return denied();
  const code = (await request.json().catch(() => null))?.code;
  if (typeof code !== 'string' || !validToken(code)) return denied();
  const supabase = await createClient();
  const token = newToken();
  const { data: id, error } = await supabase.rpc('redeem_preview_handoff', { code, session_secret: token });
  if (error || !isUuid(id)) return denied();
  const path = `/preview/${id}`;
  (await cookies()).set(previewCookie, token, {
    httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path, maxAge: 86400,
  });
  return Response.json({ id }, { headers: { 'Cache-Control': 'private, no-store' } });
}
