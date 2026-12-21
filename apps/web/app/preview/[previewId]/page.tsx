import { isUuid } from '@reporty/shared';
import { BrandLogo } from '@/components/brand-logo';
import { DashboardPage } from '@/components/dashboard-page';
import { ThemeSwitch } from '@/components/theme-switch';
import { Badge } from '@/components/ui/badge';
import { createClient } from '@/lib/supabase/server';
import { previewSecret } from '@/lib/dashboard-preview';
import { ProjectReports } from '../../dashboard/project-reports';
import { PreviewUnavailable } from '../unavailable';

export const metadata = { title: 'Anteprima dashboard · Reporty', robots: { index: false, follow: false } };

export default async function Preview({ params, searchParams }: {
  params: Promise<{ previewId: string }>;
  searchParams: Promise<{ report?: string }>;
}) {
  const { previewId } = await params;
  const secret = await previewSecret(previewId);
  if (!secret) return <PreviewUnavailable />;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('preview_context', { secret });
  if (error || !data) return <PreviewUnavailable />;
  const { projectId, projectName, environment, participants } = data;
  const { report } = await searchParams;
  return <DashboardPage>
    <header className="flex items-center gap-3 border-b pb-5 sm:gap-5">
      <BrandLogo className="hidden sm:inline-flex" />
      <BrandLogo compact className="sm:hidden" />
      <div className="min-w-0 flex-1 border-l pl-3 sm:pl-5">
        <div className="flex items-center gap-2">
          <h1 className="truncate text-lg font-semibold" title={projectName}>{projectName}</h1>
          <Badge variant="secondary">Anteprima</Badge>
        </div>
        <p className="truncate text-sm text-muted-foreground">{environment.name} · {environment.origin}</p>
      </div>
      <ThemeSwitch />
    </header>
    <ProjectReports previewId={previewId} projectId={projectId} participants={participants} environments={[environment]}
      initialReportId={typeof report === 'string' && isUuid(report) ? report : undefined} />
  </DashboardPage>;
}
