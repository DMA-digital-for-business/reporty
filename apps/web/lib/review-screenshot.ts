import 'server-only';
import { createClient } from '@/lib/supabase/server';
import { storageClient } from '@/lib/supabase/storage';
import { isUuid, reportScreenshotPaths } from '@reporty/shared';

export async function reviewScreenshot(secret: string, environmentId: string, id: string) {
  if (typeof environmentId !== 'string' || !isUuid(environmentId) || typeof id !== 'string' || !isUuid(id)) {
    return Response.json({ error: 'Dati non validi.' }, { status: 400 });
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('report_operation', { secret, target: environmentId, operation: 'thread', payload: { id } });
  if (error || !data?.issue?.screenshot_path) return Response.json({ error: 'Screenshot non disponibile.' }, { status: 403 });
  try {
    const bucket = storageClient();
    const urls = await Promise.all(reportScreenshotPaths(data.issue).map(async path => {
      const { data: signed, error: signingError } = await bucket.createSignedUrl(path, 60);
      if (signingError || !signed) throw signingError;
      return signed.signedUrl;
    }));
    return Response.json({ url: urls[0], urls }, { headers: { 'Cache-Control': 'no-store' } });
  } catch { return Response.json({ error: 'Screenshot non disponibile.' }, { status: 503 }); }
}
