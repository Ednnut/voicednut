import { UiWorkspacePulse } from '@/components/ui/AdminPrimitives';

type DashboardOverviewMetricsProps = {
  isDashboardDegraded: boolean;
  syncModeLabel: string;
  hasSuccessfulPoll: boolean;
  pollFreshnessLabel: string;
  openIncidentCount: number;
  hasIncidentData: boolean;
  queueBacklogTotal: number;
  hasQueueBacklogData: boolean;
};

export function DashboardOverviewMetrics({
  isDashboardDegraded,
  syncModeLabel,
  hasSuccessfulPoll,
  pollFreshnessLabel,
  openIncidentCount,
  hasIncidentData,
  queueBacklogTotal,
  hasQueueBacklogData,
}: DashboardOverviewMetricsProps): JSX.Element {
  const status = !hasSuccessfulPoll
    ? 'Unknown'
    : isDashboardDegraded
      ? 'Attention needed'
      : syncModeLabel === 'Paused'
        ? 'Paused'
        : 'Healthy';
  const tone = !hasSuccessfulPoll
    ? 'info'
    : isDashboardDegraded
      ? 'warning'
      : syncModeLabel === 'Paused'
        ? 'info'
        : 'success';

  return (
    <section aria-label="Overview status">
      <UiWorkspacePulse
        title="System posture"
        description="Sync health, incident status, and the known queue backlog."
        status={status}
        tone={tone}
        items={[
          { label: 'Sync mode', value: syncModeLabel },
          { label: 'Open incidents', value: hasIncidentData ? openIncidentCount : 'Unknown' },
          { label: 'Queue backlog', value: hasQueueBacklogData ? queueBacklogTotal : 'Unknown' },
          { label: 'Data age', value: hasSuccessfulPoll ? pollFreshnessLabel : 'No successful poll yet' },
        ]}
      />
    </section>
  );
}
