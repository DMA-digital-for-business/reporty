import { previewSecret } from '@/lib/dashboard-preview';
import { handleAttachment } from '@/lib/attachments';
import { reviewScreenshot } from '@/lib/review-screenshot';

type Context = { params: Promise<{ previewId: string }> };
const denied = () => Response.json({ error: 'Anteprima non disponibile.' }, { status: 403 });

export async function POST(request: Request, { params }: Context) {
  const secret = await previewSecret((await params).previewId);
  if (!secret || request.headers.get('sec-fetch-site') !== 'same-origin' ||
    !request.headers.get('content-type')?.startsWith('application/json')) return denied();
  return handleAttachment(request, secret);
}

export async function GET(request: Request, { params }: Context) {
  const secret = await previewSecret((await params).previewId);
  if (!secret) return denied();
  const search = new URL(request.url).searchParams;
  return reviewScreenshot(secret, search.get('environmentId') ?? '', search.get('id') ?? '');
}
