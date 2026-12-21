'use server';

import { redirect } from 'next/navigation';
import { previewSecret } from '@/lib/dashboard-preview';
import { createClient } from '@/lib/supabase/server';
import { revalidatePath } from 'next/cache';
import { bulkReportRequestSchema, isUuid, reportPageSchema, reportScreenshotPaths, type ReportPage, type ReportSelection } from '@reporty/shared';
import type { PlaygroundReportDetail } from '@/lib/playground-report-cache';
import { requireUser } from '@/lib/auth';
import { executeBulkReports } from '@/lib/bulk-reports';
import { removeStoredFiles } from '@/lib/supabase/storage';

async function reportAccess(previewId?: string) {
  if (previewId === undefined) return { supabase: (await requireUser()).supabase, secret: null };
  const secret = await previewSecret(previewId);
  if (!secret) redirect('/preview');
  return { supabase: await createClient(), secret };
}

export async function mutateReport(environmentId: string, operation: string, payload: { id: string; body?: string; status?: string; priority?: string; replyId?: string; attachments?: string[] }, refreshDashboard = true, previewId?: string) {
  const { supabase, secret } = await reportAccess(previewId);
  if (secret && operation === 'delete') return { error: 'Eliminazione non consentita in anteprima.' };
  if (!isUuid(environmentId) || !isUuid(payload.id) || !['reply', 'edit', 'status', 'priority', 'delete'].includes(operation)) return { error: 'Dati non validi.' };
  const { data, error } = await supabase.rpc('report_operation', { secret, target: environmentId, operation, payload });
  if (error) return { error: 'Operazione non riuscita. Verifica i permessi e riprova.' };
  let warning: string | undefined;
  if (operation === 'delete') {
    try { await removeStoredFiles([...reportScreenshotPaths(data ?? {}),...(data?.attachment_paths ?? [])]); } catch { warning = 'Segnalazione eliminata; pulizia dei file incompleta.'; }
  }
  // Kanban confirms status/priority in its local cache and reloads only its data.
  if (!secret && (refreshDashboard !== false || !['status', 'priority'].includes(operation))) revalidatePath('/dashboard');
  return { success: true, warning };
}

export async function getReportThread(environmentId: string, id: string, previewId?: string) {
  const { supabase, secret } = await reportAccess(previewId);
  if (!isUuid(environmentId) || !isUuid(id)) return { error: 'Dati non validi.' };
  const { data, error } = await supabase.rpc('report_operation', { secret, target: environmentId, operation: 'thread', payload: { id } });
  return error ? { error: 'Segnalazione non disponibile.' } : { data };
}

/** One browser request; both reads retain their existing backend authorization. */
export async function getPlaygroundReport(environmentId: string, pagePath: string, id: string): Promise<{ data: PlaygroundReportDetail; error?: never } | { error: string; data?: never }> {
  const { supabase } = await requireUser();
  const query = reportPageSchema.safeParse({ id, pagePath, environments: [environmentId], limit: 1 });
  if (!isUuid(environmentId) || !query.success) return { error: 'Dati non validi.' };
  const [listing, thread] = await Promise.all([
    supabase.rpc('report_page', { secret: null, target: environmentId, payload: { ...query.data, projectScope: true } }),
    supabase.rpc('report_operation', { secret: null, target: environmentId, operation: 'thread', payload: { id } }),
  ]);
  if (listing.error || thread.error) return { error: 'Caricamento del dettaglio non riuscito. Riprova.' };
  // Match the ID too: an outdated pagination RPC must never open another report.
  const report = (listing.data as ReportPage | null)?.reports?.find(report => report.id === id);
  if (!report || report.environment_id !== environmentId || report.page_path !== pagePath
    || thread.data?.issue?.id !== id || thread.data.issue.environment_id !== environmentId || thread.data.issue.page_path !== pagePath) {
    return { error: 'Segnalazione non disponibile in questa pagina.' };
  }
  return { data: { report: { ...report, attachments: thread.data.issue.attachments ?? [] }, comments: thread.data.comments } };
}

export async function mutateReportsBulk(input: unknown, previewId?: string) {
  const { supabase, secret } = await reportAccess(previewId);
  const parsed = bulkReportRequestSchema.safeParse(input);
  if (!parsed.success) return { error: 'Dati non validi per le azioni in blocco.' };
  const request = parsed.data;
  if (secret && request.operation === 'delete') return { error: 'Eliminazione non consentita in anteprima.' };
  const projects = new Set<string>();
  const result = await executeBulkReports(request, async (target, payload) => {
    const response = await supabase.rpc('report_operation', { secret, target: target.environmentId, operation: request.operation, payload });
    if (!response.error && response.data?.project_id) projects.add(response.data.project_id);
    return response;
  }, async path => {
    await removeStoredFiles([path]);
  });
  if (!secret && result.succeeded.length) {
    revalidatePath('/dashboard');
    for (const id of projects) revalidatePath(`/dashboard/projects/${id}`);
  }
  return { data: result };
}

export async function getReportPage(environmentId: string, input: unknown, previewId?: string): Promise<ReportPage> {
  return (await getReportPages(environmentId, [input], previewId))[0];
}

/** Parallel reads inside one action avoid sequential client-side action dispatch. */
export async function getReportPages(environmentId: string, inputs: unknown[], previewId?: string): Promise<ReportPage[]> {
  const { supabase, secret } = await reportAccess(previewId);
  if (!isUuid(environmentId) || !Array.isArray(inputs) || !inputs.length || inputs.length > 100) throw new Error('Dati di paginazione non validi.');
  const queries = inputs.map(input => {
    const parsed = reportPageSchema.safeParse(input);
    if (!parsed.success) throw new Error('Dati di paginazione non validi.');
    return parsed.data;
  });
  return Promise.all(queries.map(async query => {
    const { data, error } = await supabase.rpc('report_page', { secret, target: environmentId, payload: { ...query, projectScope: secret === null } });
    if (secret && error?.code === '42501') redirect('/preview');
    if (error) throw new Error('Caricamento segnalazioni non riuscito. Verifica che report_pagination.sql sia applicato e riprova.');
    return data as ReportPage;
  }));
}

export async function getReportSelection(environmentId: string, input: unknown, previewId?: string): Promise<ReportSelection[]> {
  const page = await getReportPage(environmentId, { ...reportPageSchema.parse(input), selectionOnly: true }, previewId);
  return page.reports;
}
