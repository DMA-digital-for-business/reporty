import 'server-only';

import { cookies } from 'next/headers';
import { isUuid } from '@reporty/shared';
import { createClient } from './supabase/server';
import { hashToken, newToken, validToken } from './invitation-token';

export const previewCookie = 'reporty_preview';

export async function createPreviewHandoff(secret: string, environmentId: string, origin: string | null) {
  if (!validToken(secret) || typeof environmentId !== 'string' || !isUuid(environmentId)) {
    return Response.json({ error: 'Sessione non valida.' }, { status: 401 });
  }
  const code = newToken();
  const supabase = await createClient();
  // The RPC checks the session type, live permissions and reviewer name atomically.
  const { error } = await supabase.rpc('create_preview_handoff', {
    secret, target: environmentId, request_origin: origin, code_hash: hashToken(code),
  });
  if (error) return Response.json({ error: error.message === 'REVIEWER_NAME_REQUIRED'
    ? 'Per aprire la dashboard devi prima inserire il tuo nome.'
    : 'Dashboard non disponibile. Riapri il pannello e riprova.' }, { status: error.code === '42501' ? 403 : 503 });
  return Response.json({ code }, { headers: { 'Cache-Control': 'private, no-store' } });
}

// Never pass null to a report RPC for a missing preview. That means "use Google".
export async function previewSecret(previewId: string) {
  if (typeof previewId !== 'string' || !isUuid(previewId)) return;
  const token = (await cookies()).get(previewCookie)?.value;
  if (token && validToken(token)) return `preview:${previewId}:${token}`;
}
