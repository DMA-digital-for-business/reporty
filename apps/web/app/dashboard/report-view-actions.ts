'use server';

import { cookies } from 'next/headers';
import { isUuid } from '@reporty/shared';
import { previewSecret } from '@/lib/dashboard-preview';
import { requireUser } from '@/lib/auth';

export async function saveReportView(projectId: string, view: 'list' | 'kanban', previewId?: string) {
  if (previewId === undefined) await requireUser();
  else if (!await previewSecret(previewId)) throw new Error('Anteprima non disponibile.');
  if (!isUuid(projectId) || (view !== 'list' && view !== 'kanban')) throw new Error('Vista non valida.');
  (await cookies()).set(previewId ? 'reporty-preview-view' : 'reporty-report-view', view, {
    path: previewId ? '/preview' : `/dashboard/projects/${projectId}`,
    maxAge: 60 * 60 * 24 * 365,
    sameSite: 'lax',
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
  });
}
