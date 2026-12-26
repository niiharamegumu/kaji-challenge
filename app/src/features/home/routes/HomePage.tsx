import { useSetAtom } from "jotai";

import { SuspenseQueryBoundary } from "../../../shared/components/SuspenseQueryBoundary";
import { statusMessageAtom } from "../../../shared/state/status";
import { useOutletContext } from "../../../shared/router/navigation";
import type { RootLayoutOutletContext } from "../../../shared/router/rootLayoutContext";
import { DailyTasksPanel } from "../components/DailyTasksPanel";
import { HOME_PANEL_SKELETON_CLASS_NAME } from "../components/panelStyles";
import { TriggeredPenaltiesPanel } from "../components/TriggeredPenaltiesPanel";
import { WeeklyRemindersPanel } from "../components/WeeklyRemindersPanel";
import { WeeklyTasksPanel } from "../components/WeeklyTasksPanel";
import {
  useHomePenalties,
  useHomePageQueries,
  useToggleCompletionMutation,
} from "../hooks/useHomeQueries";

export function HomePageSkeleton() {
  return (
    <output
      className="mt-2 space-y-1.5 md:mt-4 md:space-y-3"
      aria-label="ホームを読み込み中"
      aria-live="polite"
    >
      <section className="grid gap-2 md:grid-cols-2 md:gap-4">
        {["daily", "weekly"].map((panel) => (
          <article key={panel} className={HOME_PANEL_SKELETON_CLASS_NAME}>
            <div className="mx-2 h-6 w-28 rounded bg-surface-active md:mx-0" />
            <div className="mx-2 mt-3 space-y-2 md:mx-0">
              {[0, 1, 2].map((row) => (
                <div
                  key={`${panel}-${row}`}
                  className="rounded-xl border border-line-subtle bg-surface-subtle p-3"
                >
                  <div className="h-4 w-2/5 rounded bg-surface-active" />
                  <div className="mt-2 h-3 w-4/5 rounded bg-surface-muted" />
                  <div className="mt-3 h-3 w-3/5 rounded bg-surface-muted" />
                </div>
              ))}
            </div>
          </article>
        ))}
      </section>

      <article className={HOME_PANEL_SKELETON_CLASS_NAME}>
        <div className="mx-2 h-6 w-28 rounded bg-surface-active md:mx-0" />
        <div className="mx-2 mt-3 space-y-2 md:mx-0">
          {[0, 1, 2].map((row) => (
            <div key={row} className="rounded-xl border border-line-subtle bg-surface-subtle p-3">
              <div className="h-4 w-2/5 rounded bg-surface-active" />
              <div className="mt-2 h-3 w-4/5 rounded bg-surface-muted" />
              <div className="mt-3 h-3 w-3/5 rounded bg-surface-muted" />
            </div>
          ))}
        </div>
      </article>

      <article className={HOME_PANEL_SKELETON_CLASS_NAME}>
        <div className="mx-2 h-6 w-48 rounded bg-surface-active md:mx-0" />
        <div className="mx-2 mt-3 grid gap-2 md:mx-0 md:grid-cols-2 xl:grid-cols-3">
          {[0, 1].map((row) => (
            <div
              key={`penalty-${row}`}
              className="h-16 rounded-xl border border-line-subtle bg-surface-subtle"
            />
          ))}
        </div>
      </article>
    </output>
  );
}

function HomePenalties({ month }: { month: string }) {
  const { summary, rules } = useHomePenalties(month);
  return (
    <TriggeredPenaltiesPanel
      triggeredPenaltyRuleIds={summary.triggeredPenaltyRuleIds}
      rules={rules}
      summaryMonth={month}
    />
  );
}

export function HomePage() {
  const setStatus = useSetAtom(statusMessageAtom);
  const { home, previousMonth, pendingTaskIds } = useHomePageQueries();
  const { currentUserId, displayName, colorHex } = useOutletContext<RootLayoutOutletContext>();
  const toggleMutation = useToggleCompletionMutation(
    home.today,
    setStatus,
    currentUserId ? { userId: currentUserId, effectiveName: displayName, colorHex } : undefined,
  );

  const completedWeeklyTasks = home.weeklyTasks.filter(
    (item) => item.weekCompletedCount >= item.requiredCompletionsPerWeek,
  ).length;

  return (
    <div className="mt-2 space-y-1.5 md:mt-4 md:space-y-3">
      <section className="grid gap-2 md:grid-cols-2 md:gap-4">
        <DailyTasksPanel
          items={home.dailyTasks}
          pendingTaskIds={pendingTaskIds}
          onToggleAll={toggleMutation.toggleAllDaily}
          onToggle={(taskId) => {
            toggleMutation.toggle({ taskId, action: "toggle" });
          }}
        />
        <WeeklyTasksPanel
          items={home.weeklyTasks}
          pendingTaskIds={pendingTaskIds}
          elapsedDaysInWeek={home.elapsedDaysInWeek}
          weeklyProgress={`${completedWeeklyTasks}/${home.weeklyTasks.length}`}
          onToggle={(taskId) => {
            toggleMutation.toggle({ taskId, action: "toggle" });
          }}
          onIncrement={(taskId) => {
            toggleMutation.toggle({ taskId, action: "increment" });
          }}
          onDecrement={(taskId) => {
            toggleMutation.toggle({ taskId, action: "decrement" });
          }}
        />
      </section>

      <WeeklyRemindersPanel items={home.weeklyReminders} />

      <SuspenseQueryBoundary
        errorMessage="前月のペナルティを取得できませんでした。"
        loadingFallback={
          <p role="status" className="p-3 text-sm text-muted">
            前月のペナルティを読み込み中
          </p>
        }
      >
        <HomePenalties month={previousMonth} />
      </SuspenseQueryBoundary>
    </div>
  );
}
