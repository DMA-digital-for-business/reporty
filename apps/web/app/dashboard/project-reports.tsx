import { ReportList } from './report-list';
import type { ProjectParticipant } from '@reporty/shared';
import { cookies } from 'next/headers';

export async function ProjectReports({ previewId, projectId, environments, participants, initialReportId }: { previewId?: string; projectId: string; initialReportId?: string; participants: ProjectParticipant[]; environments: { id: string; name: string; origin: string }[] }) {
  const savedView = (await cookies()).get(previewId ? 'reporty-preview-view' : 'reporty-report-view')?.value;
  const initialView = savedView === 'list' ? 'list' : 'kanban';
  return <ReportList key={previewId ?? projectId} previewId={previewId} projectId={projectId} initialView={initialView} initialReportId={initialReportId} environments={environments} participants={participants} />;
}
