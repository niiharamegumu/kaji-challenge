import type { QueryClient } from "@tanstack/react-query";
import type { TeamChangeScope, CompletionNotice } from "../../contracts/realtime";
import { consumeConfirmedCompletion } from "../../lib/api/serverClient";
import { queryKeys } from "./queryKeys";

type QueryInvalidator = Pick<QueryClient, "invalidateQueries">;

export const teamStateRefreshQueryKeys = [
  queryKeys.me,
  queryKeys.pushSubscriptions,
  queryKeys.teamMembers,
  queryKeys.currentInvite,
  queryKeys.home,
  queryKeys.tasks,
  queryKeys.rules,
  queryKeys.reminders,
  queryKeys.reminderDefinitions,
  queryKeys.monthlySummary,
  queryKeys.monthCloseCandidate,
] as const;

const changedQueryKeys = {
  profile: [queryKeys.me, queryKeys.teamMembers, queryKeys.home, queryKeys.monthlySummary],
  membership: teamStateRefreshQueryKeys,
  invite: [queryKeys.currentInvite],
  tasks: [queryKeys.tasks, queryKeys.home, queryKeys.monthlySummary, queryKeys.monthCloseCandidate],
  "task-completions": [queryKeys.home, queryKeys.monthlySummary],
  reminders: [queryKeys.reminders, queryKeys.reminderDefinitions, queryKeys.home],
  "penalty-rules": [queryKeys.rules, queryKeys.monthlySummary],
  "month-close": [queryKeys.home, queryKeys.monthlySummary, queryKeys.monthCloseCandidate],
  "push-subscriptions": [queryKeys.pushSubscriptions],
} satisfies Record<TeamChangeScope, readonly (readonly string[])[]>;

export async function refreshTeamState(
  queryClient: QueryInvalidator,
  changes?: TeamChangeScope[],
  months?: ReadonlySet<string>,
) {
  const keys = new Set<readonly string[]>(
    changes === undefined
      ? teamStateRefreshQueryKeys
      : changes.flatMap((change) => changedQueryKeys[change]),
  );
  if (months?.size) {
    keys.add(queryKeys.home);
    if (!keys.has(queryKeys.monthlySummary)) {
      for (const month of months) keys.add([...queryKeys.monthlySummary, month]);
    }
  }
  await Promise.all([...keys].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

type RefreshRequest =
  | { savedMonth: string }
  | { changes?: TeamChangeScope[]; completion?: CompletionNotice };

type PendingRefresh = {
  all: boolean;
  changes: Set<TeamChangeScope>;
  months: Set<string>;
  notices: Map<string, string>;
  unsubscribe?: () => void;
};

const pendingByClient = new WeakMap<QueryClient, PendingRefresh>();

export function cancelPendingRefresh(client: QueryClient) {
  pendingByClient.get(client)?.unsubscribe?.();
  pendingByClient.delete(client);
}

// 保存応答とWebSocketの到着順に依存せず、保存中に届いた変更をまとめて読み直す。
export function requestTeamRefresh(client: QueryClient, request: RefreshRequest = {}) {
  let pending = pendingByClient.get(client);
  if (!pending) {
    pending = { all: false, changes: new Set(), months: new Set(), notices: new Map() };
    pendingByClient.set(client, pending);
  }
  if ("savedMonth" in request) pending.months.add(request.savedMonth);
  else if (!request.changes) pending.all = true;
  else if (
    request.completion &&
    request.changes.length === 1 &&
    request.changes[0] === "task-completions"
  ) {
    const { id, month } = request.completion;
    // 長時間の保存中に通知が集中した場合は従来の月次全体の同期に戻す。
    if (pending.notices.size < 128) pending.notices.set(id, month);
    else pending.changes.add("task-completions");
  } else {
    for (const change of request.changes) pending.changes.add(change);
  }

  if (pending.unsubscribe) return;
  const batch = pending;
  function flushWhenIdle() {
    if (pendingByClient.get(client) !== batch || client.isMutating() > 0) return;
    cancelPendingRefresh(client);
    for (const [id, month] of batch.notices) {
      if (!consumeConfirmedCompletion(id)) batch.months.add(month);
    }
    if (batch.all || batch.changes.size || batch.months.size)
      void refreshTeamState(client, batch.all ? undefined : [...batch.changes], batch.months);
  }
  if (client.isMutating() > 0)
    batch.unsubscribe = client.getMutationCache().subscribe(flushWhenIdle);
  else flushWhenIdle();
}
