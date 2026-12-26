import {
  queryOptions,
  useMutation,
  useMutationState,
  useQueryClient,
  usePrefetchQuery,
  useSuspenseQuery,
  useSuspenseQueries,
} from "@tanstack/react-query";

import {
  getMonthlyPenaltyTotals,
  getTaskOverview,
  postDailyTaskCompletions,
  postTaskCompletion,
  type DailyTaskCompletionsRequest,
  type TaskCompletionActor,
  type TaskCompletionRequest,
  type TaskOverviewResponse,
} from "../../../lib/api/operations";
import { penaltyRulesWithDeletedQueryOptions } from "../../../shared/query/monthlyPenaltyQueries";
import { queryKeys } from "../../../shared/query/queryKeys";
import { requestTeamRefresh } from "../../../shared/query/teamStateRefresh";
import { dateStringInJST, endOfWeekDateKey } from "../../../shared/utils/dates";
import { formatError } from "../../../shared/utils/errors";
import { previousMonthKey } from "../utils/month";

type CompletionAction = TaskCompletionRequest["action"];
type CompletionIntent = { taskId: string; action?: "toggle" | "increment" | "decrement" };
const completionMutationKey = ["task-completion"];
type CompletionChange = {
  taskId: string;
  action: CompletionAction;
  targetDate: string;
  actor?: TaskCompletionActor;
  completed: boolean;
  count: number;
  weekly?: true;
};
type CompletionMutation =
  | CompletionChange
  | (DailyTaskCompletionsRequest & { actor?: TaskCompletionActor });

function changesFor(input: CompletionMutation): CompletionChange[] {
  if ("taskId" in input) return [input];
  const { targetDate, action, actor } = input;
  return input.taskIds.map((taskId) => ({
    taskId,
    targetDate,
    action,
    actor,
    completed: action === "complete",
    count: 0,
  }));
}

function hasPendingTask(input: CompletionMutation, matches: (taskId: string) => boolean) {
  return "taskId" in input ? matches(input.taskId) : input.taskIds.some(matches);
}

/** 確定済みデータへ未完了mutationを重ねる。共有キャッシュの全体rollbackはしない。 */
function applyChanges(
  home: TaskOverviewResponse,
  changes: CompletionChange[],
): TaskOverviewResponse {
  const byTask = new Map<string, CompletionChange[]>();
  for (const change of changes) {
    if (home.today !== change.targetDate) continue;
    const taskChanges = byTask.get(change.taskId);
    if (taskChanges) taskChanges.push(change);
    else byTask.set(change.taskId, [change]);
  }
  if (byTask.size === 0) return home;

  let dailyChanged = false;
  const dailyTasks = home.dailyTasks.map((item) => {
    const taskChanges = byTask.get(item.task.id);
    if (!taskChanges) return item;
    let completedToday = item.completedToday;
    let completedBy = item.completedBy;
    for (const change of taskChanges) {
      if (completedToday === change.completed) continue;
      completedToday = change.completed;
      completedBy = completedToday ? change.actor : null;
    }
    if (completedToday === item.completedToday && completedBy === item.completedBy) return item;
    dailyChanged = true;
    return { ...item, completedToday, completedBy };
  });

  let weeklyChanged = false;
  const weeklyTasks = home.weeklyTasks.map((item) => {
    const taskChanges = byTask.get(item.task.id);
    if (!taskChanges) return item;
    let weekCompletedCount = item.weekCompletedCount;
    let completionSlots = item.completionSlots;
    for (const change of taskChanges) {
      weekCompletedCount =
        change.action === "increment" || change.action === "decrement"
          ? Math.max(
              0,
              Math.min(
                item.requiredCompletionsPerWeek,
                weekCompletedCount + (change.action === "increment" ? 1 : -1),
              ),
            )
          : change.count;
      let slotsChanged = false;
      const nextSlots = completionSlots.map((slot) => {
        const completed = slot.slot <= weekCompletedCount;
        if (completed === slot.completed) return slot;
        slotsChanged = true;
        return { ...slot, completed, actor: completed ? change.actor : null };
      });
      if (slotsChanged) completionSlots = nextSlots;
    }
    if (weekCompletedCount === item.weekCompletedCount && completionSlots === item.completionSlots)
      return item;
    weeklyChanged = true;
    return { ...item, weekCompletedCount, completionSlots };
  });
  return dailyChanged || weeklyChanged
    ? {
        ...home,
        dailyTasks: dailyChanged ? dailyTasks : home.dailyTasks,
        weeklyTasks: weeklyChanged ? weeklyTasks : home.weeklyTasks,
      }
    : home;
}

/** UIのタップをAPIの希望状態に変換する。複数回の週間タスクだけは加減算を送る。 */
function completionChange(
  home: TaskOverviewResponse,
  intent: CompletionIntent,
  actor?: TaskCompletionActor,
): CompletionChange | undefined {
  const common = { taskId: intent.taskId, targetDate: home.today, actor };
  const daily = home.dailyTasks.find((item) => item.task.id === intent.taskId);
  if (daily) {
    const completed = !daily.completedToday;
    return { ...common, action: completed ? "complete" : "incomplete", completed, count: 0 };
  }

  const weekly = home.weeklyTasks.find((item) => item.task.id === intent.taskId);
  if (!weekly) return;
  const required = weekly.requiredCompletionsPerWeek;
  if (required <= 1) {
    const completed = weekly.weekCompletedCount === 0;
    return {
      ...common,
      weekly: true,
      action: completed ? "complete" : "incomplete",
      completed,
      count: completed ? 1 : 0,
    };
  }

  const action = intent.action === "decrement" ? "decrement" : "increment";
  const delta = action === "increment" ? 1 : -1;
  const count = Math.max(0, Math.min(required, weekly.weekCompletedCount + delta));
  return { ...common, weekly: true, action, count, completed: count >= required };
}

function usePendingCompletions() {
  const pending = useMutationState({
    filters: { mutationKey: completionMutationKey, status: "pending" },
    select: (mutation) => mutation.state.variables as CompletionMutation,
  });
  return pending.flatMap(changesFor);
}

export const homeQueryOptions = queryOptions({
  queryKey: queryKeys.home,
  queryFn: async ({ signal }) => (await getTaskOverview({ signal })).data,
});

export const previousMonthPenaltySummaryQueryOptions = (
  month = previousMonthKey(dateStringInJST().slice(0, 7)),
) =>
  queryOptions({
    queryKey: [...queryKeys.monthlySummary, month, "totals"],
    queryFn: async ({ signal }) => (await getMonthlyPenaltyTotals({ month }, { signal })).data,
  });

export function useHomePageQueries() {
  const pendingCompletions = usePendingCompletions();
  const previousMonth = previousMonthKey(dateStringInJST().slice(0, 7));
  // 一覧の取得中にも並列で開始する。待ち合わせとエラー表示はペナルティ欄だけで行う。
  usePrefetchQuery(previousMonthPenaltySummaryQueryOptions(previousMonth));
  usePrefetchQuery(penaltyRulesWithDeletedQueryOptions);
  const homeQuery = useSuspenseQuery(homeQueryOptions);
  const pendingTaskIds = new Set<string>();
  for (const change of pendingCompletions) {
    if (change.action === "complete" || change.action === "incomplete")
      pendingTaskIds.add(change.taskId);
  }
  return {
    home: applyChanges(homeQuery.data, pendingCompletions),
    previousMonth,
    pendingTaskIds,
  };
}

export function useHomePenalties(month: string) {
  const [summary, rules] = useSuspenseQueries({
    queries: [previousMonthPenaltySummaryQueryOptions(month), penaltyRulesWithDeletedQueryOptions],
  });
  return { summary: summary.data, rules: rules.data };
}

export function useToggleCompletionMutation(
  displayedDate: string,
  setStatus: (message: string) => void,
  actor?: TaskCompletionActor,
) {
  const queryClient = useQueryClient();

  const mutation = useMutation({
    mutationKey: completionMutationKey,
    onMutate: () => queryClient.cancelQueries({ queryKey: queryKeys.home }),
    mutationFn: async (input: CompletionMutation): Promise<CompletionChange[]> => {
      if ("taskIds" in input) {
        const { taskIds, targetDate, action } = input;
        const { data } = await postDailyTaskCompletions({ taskIds, targetDate, action });
        const skipped = new Set(data.skippedTaskIds);
        return changesFor(input).filter((change) => !skipped.has(change.taskId));
      }
      const { data } = await postTaskCompletion(input.taskId, {
        targetDate: input.targetDate,
        action: input.action,
      });
      return [{ ...input, completed: data.completed }];
    },
    onSuccess: async (changes, input) => {
      if ("taskIds" in input && changes.length !== input.taskIds.length) {
        setStatus(
          `更新失敗: ${input.taskIds.length - changes.length}件のタスクを更新できませんでした。`,
        );
      }
      await queryClient.cancelQueries({ queryKey: queryKeys.home });
      // 週次は応答の絶対件数ではなく、この操作の増減だけを反映する。
      // 応答順が逆転しても、他のpending mutationを二重に数えない。最後にDBと同期する。
      queryClient.setQueryData<TaskOverviewResponse>(
        queryKeys.home,
        (home) => home && applyChanges(home, changes),
      );
    },
    onError: async (error) => {
      setStatus(`更新失敗: ${formatError(error)}`);
    },
    onSettled: (_data, _error, input) => {
      const date =
        "taskId" in input && input.weekly ? endOfWeekDateKey(input.targetDate) : input.targetDate;
      requestTeamRefresh(queryClient, { savedMonth: date.slice(0, 7) });
    },
  });

  function getCurrentHome() {
    const home = queryClient.getQueryData<TaskOverviewResponse>(queryKeys.home);
    if (!home) return;
    const today = dateStringInJST();
    if (home.today === today && displayedDate === today) return home;
    setStatus("日付が変わりました。最新のタスクを確認してからもう一度操作してください。");
    if (home.today !== today) void queryClient.invalidateQueries({ queryKey: queryKeys.home });
  }

  return {
    toggleAllDaily: () => {
      const home = getCurrentHome();
      if (!home || home.dailyTasks.length === 0) return;
      const dailyTaskIds = new Set(home.dailyTasks.map((item) => item.task.id));
      // 再描画前の連打や個別操作との競合も、送信直前のpending確認で防ぐ。
      if (
        queryClient.isMutating({
          mutationKey: completionMutationKey,
          predicate: (item) =>
            hasPendingTask(item.state.variables as CompletionMutation, (id) =>
              dailyTaskIds.has(id),
            ),
        }) > 0
      )
        return;

      const completed = home.dailyTasks.some((item) => !item.completedToday);
      const taskIds = home.dailyTasks
        .filter((item) => item.completedToday !== completed)
        .map((item) => item.task.id);
      mutation.mutate({
        taskIds,
        action: completed ? "complete" : "incomplete",
        targetDate: home.today,
        actor,
      });
    },
    toggle: (intent: CompletionIntent) => {
      const home = getCurrentHome();
      if (!home) return;
      const change = completionChange(home, intent, actor);
      if (!change) return;

      // 日間・週1回は保存中の反転を抑止し、週複数回の加減は連続操作できる。
      const isStateChange = change.action === "complete" || change.action === "incomplete";
      if (
        isStateChange &&
        queryClient.isMutating({
          mutationKey: completionMutationKey,
          predicate: (item) =>
            hasPendingTask(
              item.state.variables as CompletionMutation,
              (id) => id === intent.taskId,
            ),
        }) > 0
      )
        return;

      mutation.mutate(change);
    },
  };
}
