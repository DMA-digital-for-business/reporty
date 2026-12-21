import { createPreviewHandoff } from '@/lib/dashboard-preview';

export async function POST(request: Request) {
  const secret = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
  const input = await request.json().catch(() => null);
  return createPreviewHandoff(secret, input?.environmentId, null);
}
