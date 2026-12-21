import { reviewScreenshot } from '@/lib/review-screenshot';
import { validToken } from '@/lib/invitation-token';

export async function POST(request: Request) {
  const secret = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
  if (!validToken(secret)) return new Response(null, { status: 401 });
  let input;
  try { input = await request.json(); } catch { return new Response(null, { status: 400 }); }
  return reviewScreenshot(secret, input?.environmentId, input?.id);
}
