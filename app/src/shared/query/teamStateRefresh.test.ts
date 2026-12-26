import { expect, it, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { queryKeys } from "./queryKeys";
import {
  cancelPendingRefresh,
  requestTeamRefresh,
  refreshTeamState,
  teamStateRefreshQueryKeys,
} from "./teamStateRefresh";

it("refreshes all team query groups", async () => {
  const invalidateQueries = vi.fn().mockResolvedValue(undefined);
  await refreshTeamState({ invalidateQueries });
  expect(invalidateQueries.mock.calls.map(([arg]) => arg.queryKey)).toEqual(
    teamStateRefreshQueryKeys,
  );
});

it("deduplicates overlapping query groups and fully refreshes membership changes", async () => {
  const invalidateQueries = vi.fn().mockResolvedValue(undefined);
  await refreshTeamState({ invalidateQueries }, ["tasks", "task-completions", "tasks"]);
  expect(invalidateQueries.mock.calls.map(([arg]) => arg.queryKey)).toEqual([
    ["tasks"],
    ["home"],
    ["monthly-summary"],
    ["month-close-candidate"],
  ]);
  invalidateQueries.mockClear();
  await refreshTeamState({ invalidateQueries }, ["membership", "tasks"]);
  expect(invalidateQueries.mock.calls.map(([arg]) => arg.queryKey)).toEqual(
    teamStateRefreshQueryKeys,
  );
});

it("batches local writes across months and avoids fetching unrelated previous-month totals", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  const observe = (key: readonly string[]) => {
    const queryFn = vi.fn(async () => 1);
    client.setQueryData(key, 1);
    const observer = new QueryObserver(client, { queryKey: key, queryFn });
    return { queryFn, unsubscribe: observer.subscribe(() => {}) };
  };
  const home = observe(queryKeys.home);
  const first = observe([...queryKeys.monthlySummary, "2026-08"]);
  const second = observe([...queryKeys.monthlySummary, "2026-09"]);
  const previous = observe([...queryKeys.monthlySummary, "2026-07", "totals"]);
  let done!: () => void;
  const gate = new Promise<void>((resolve) => {
    done = resolve;
  });
  const save = (month: string) =>
    client
      .getMutationCache()
      .build(client, {
        mutationFn: () => gate,
        onSettled: () => requestTeamRefresh(client, { savedMonth: month }),
      })
      .execute(undefined);
  const saves = [save("2026-08"), save("2026-09")];
  requestTeamRefresh(client, {
    changes: ["task-completions"],
    completion: { id: crypto.randomUUID(), month: "2026-08" },
  });
  expect(first.queryFn).not.toHaveBeenCalled();
  done();
  await Promise.all(saves);
  for (const observer of [first, second, home]) {
    expect(observer.queryFn).toHaveBeenCalledOnce();
    observer.unsubscribe();
  }
  expect(previous.queryFn).not.toHaveBeenCalled();
  previous.unsubscribe();
  client.clear();
});

it("discards queued notifications when leaving a team during a save", async () => {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const save = client
    .getMutationCache()
    .build(client, { mutationFn: async () => {} })
    .execute(undefined);
  requestTeamRefresh(client, { changes: ["invite"] });
  cancelPendingRefresh(client);
  await save;
  expect(invalidate).not.toHaveBeenCalled();
  requestTeamRefresh(client, { changes: ["reminders"] });
  expect(invalidate).not.toHaveBeenCalledWith({ queryKey: queryKeys.currentInvite });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.reminders });
  client.clear();
});
