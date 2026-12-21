import { DashboardPage } from '@/components/dashboard-page';
import { Skeleton } from '@/components/ui/skeleton';
import { ReportListSkeleton } from '@/components/page-skeletons';

export default function PreviewLoading() {
  return <DashboardPage role="status" aria-label="Caricamento anteprima dashboard">
    <div className="flex items-center gap-3 border-b pb-5">
      <Skeleton className="h-8 w-24" /><Skeleton className="h-6 w-40" /><Skeleton className="ml-auto size-9" />
    </div>
    <div className="flex gap-3"><Skeleton className="h-10 flex-1" /><Skeleton className="hidden h-10 w-48 md:block" /></div>
    <div className="flex gap-2">{[0,1,2,3].map(i => <Skeleton key={i} className="h-9 w-24" />)}</div>
    <div className="md:hidden"><ReportListSkeleton mobile /></div>
    <div className="hidden grid-cols-4 gap-4 md:grid">{[0,1,2,3].map(i => <div key={i} className="space-y-3 rounded-xl border bg-muted/40 p-3">
      <Skeleton className="h-6 w-32" />
      {[0,1].map(j => <div key={j} className="space-y-3 rounded-xl border bg-card p-4">
        <Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-2/3" /><Skeleton className="h-5 w-20 rounded-full" /><Skeleton className="h-3 w-1/2" />
      </div>)}
    </div>)}</div>
  </DashboardPage>;
}
