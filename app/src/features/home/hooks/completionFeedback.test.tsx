import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Suspense } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TaskOverviewResponse } from "../../../lib/api/operations";
import { queryKeys } from "../../../shared/query/queryKeys";
import { dateStringInJST } from "../../../shared/utils/dates";
import { previousMonthKey } from "../utils/month";
import { useHomePageQueries, useToggleCompletionMutation } from "./useHomeQueries";

const api = vi.hoisted(() => ({ save: vi.fn(), bulk: vi.fn(), load: vi.fn() }));
vi.mock("../../../lib/api/operations", async (original) => ({
  ...(await original<object>()),
  postTaskCompletion: api.save,
  postDailyTaskCompletions: api.bulk,
  getTaskOverview: api.load,
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const actor = { userId: "me", effectiveName: "自分", colorHex: "#123456" };
function fixture(): TaskOverviewResponse {
  const task = (id: string, type: "daily" | "weekly") => ({
    id,
    teamId: "team",
    title: id,
    type,
    penaltyPoints: 1,
    requiredCompletionsPerWeek: type === "weekly" ? 3 : 1,
    sortKey: 1,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  });
  return {
    today: dateStringInJST(),
    month: dateStringInJST().slice(0, 7),
    elapsedDaysInWeek: 3,
    monthlyPenaltyTotal: 0,
    dailyTasks: ["A", "B"].map((id) => ({ task: task(id, "daily"), completedToday: false })),
    weeklyTasks: [
      {
        task: task("W", "weekly"),
        weekCompletedCount: 1,
        requiredCompletionsPerWeek: 3,
        completionSlots: [
          { slot: 1, completed: true, actor: { userId: "other", effectiveName: "別の人" } },
          { slot: 2, completed: false },
          { slot: 3, completed: false },
        ],
      },
    ],
    weeklyReminders: [],
  };
}
function Probe({ status }: { status: (message: string) => void }) {
  const { home } = useHomePageQueries();
  const mutation = useToggleCompletionMutation(home.today, status, actor);
  return (
    <>
      <button onClick={() => mutation.toggleAllDaily()}>一括切り替え</button>
      {home.dailyTasks.map((item) => (
        <button
          key={item.task.id}
          onClick={() => mutation.toggle({ taskId: item.task.id, action: "toggle" })}
        >
          {item.task.id}:{item.completedToday ? "完了" : "未完了"}
        </button>
      ))}
      <output>{home.weeklyTasks[0].weekCompletedCount}/3</output>
      <output>
        {home.weeklyTasks[0].completionSlots
          .map((slot) => (slot.completed ? (slot.actor?.effectiveName ?? "完了者不明") : "空"))
          .join(",")}
      </output>
      <button onClick={() => mutation.toggle({ taskId: "W", action: "increment" })}>増やす</button>
      <button onClick={() => mutation.toggle({ taskId: "W", action: "decrement" })}>減らす</button>
    </>
  );
}
function setup(home = fixture()) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } },
  });
  client.setQueryData(queryKeys.home, home);
  client.setQueryData([...queryKeys.rules, "withDeleted"], []);
  client.setQueryData(
    [...queryKeys.monthlySummary, previousMonthKey(dateStringInJST().slice(0, 7)), "totals"],
    {
      totalPenalty: 0,
    },
  );
  const status = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <Suspense fallback="loading">
        <Probe status={status} />
      </Suspense>
    </QueryClientProvider>,
  );
  return { client, status, user: userEvent.setup() };
}
beforeEach(() => {
  api.save.mockReset();
  api.bulk.mockReset().mockResolvedValue({ data: { skippedTaskIds: [] } });
  api.load.mockReset().mockReturnValue(new Promise(() => {}));
});

it.each([
  ["A:未完了", "weeklyTasks"],
  ["増やす", "dailyTasks"],
] as const)("keeps unrelated task lists stable while saving %s", async (button, unchangedList) => {
  const { client, user } = setup();
  const pending = deferred<{ data: { completed: boolean; weeklyCompletedCount: number } }>();
  api.save.mockReturnValue(pending.promise);
  const { result } = renderHook(() => useHomePageQueries().home, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  const original = result.current;
  await user.click(screen.getByRole("button", { name: button }));
  await waitFor(() => expect(result.current).not.toBe(original));
  expect(result.current[unchangedList]).toBe(original[unchangedList]);
  expect(result.current.weeklyReminders).toBe(original.weeklyReminders);
  if (unchangedList === "dailyTasks") {
    expect(result.current.weeklyTasks[0].completionSlots[0]).toBe(
      original.weeklyTasks[0].completionSlots[0],
    );
  }
  await act(async () => pending.resolve({ data: { completed: true, weeklyCompletedCount: 2 } }));
});

it("bulk completes only unfinished daily tasks and then clears all daily completions", async () => {
  const home = fixture();
  const other = { userId: "other", effectiveName: "別の人" };
  home.dailyTasks[0] = { ...home.dailyTasks[0], completedToday: true, completedBy: other };
  const { client, user } = setup(home);
  await user.click(screen.getByRole("button", { name: "一括切り替え" }));
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(api.save).not.toHaveBeenCalled();
  expect(api.bulk).toHaveBeenCalledOnce();
  expect(api.bulk).toHaveBeenCalledWith({
    taskIds: ["B"],
    targetDate: home.today,
    action: "complete",
  });
  expect(screen.getByRole("button", { name: "A:完了" })).toBeVisible();
  expect(screen.getByRole("button", { name: "B:完了" })).toBeVisible();
  const saved = client.getQueryData<TaskOverviewResponse>(queryKeys.home)!;
  expect(saved.dailyTasks[0].completedBy).toEqual(other);
  expect(saved.dailyTasks[1].completedBy).toEqual(actor);
  expect(saved.weeklyTasks).toEqual(home.weeklyTasks);

  api.bulk.mockClear();
  await user.click(screen.getByRole("button", { name: "一括切り替え" }));
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(api.bulk.mock.calls).toEqual([
    [{ taskIds: ["A", "B"], targetDate: home.today, action: "incomplete" }],
  ]);
  expect(screen.getByRole("button", { name: "A:未完了" })).toBeVisible();
  expect(screen.getByRole("button", { name: "B:未完了" })).toBeVisible();
  expect(
    client
      .getQueryData<TaskOverviewResponse>(queryKeys.home)
      ?.dailyTasks.every((item) => item.completedBy === null),
  ).toBe(true);
});

it("previews bulk completion, blocks duplicate taps before rendering, and retries only failed tasks", async () => {
  const saved = deferred<{ data: { skippedTaskIds: string[] } }>();
  api.bulk.mockReturnValueOnce(saved.promise);
  const { client, status, user } = setup();
  const button = screen.getByRole("button", { name: "一括切り替え" });
  act(() => {
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.click(screen.getByRole("button", { name: "A:未完了" }));
  });
  await waitFor(() => expect(api.bulk).toHaveBeenCalledOnce());
  expect(await screen.findByRole("button", { name: "A:完了" })).toBeVisible();
  expect(screen.getByRole("button", { name: "B:完了" })).toBeVisible();
  await user.click(button);
  expect(api.bulk).toHaveBeenCalledOnce();
  expect(api.save).not.toHaveBeenCalled();
  await act(async () => saved.resolve({ data: { skippedTaskIds: ["B"] } }));
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(screen.getByRole("button", { name: "A:完了" })).toBeVisible();
  expect(screen.getByRole("button", { name: "B:未完了" })).toBeVisible();
  expect(status).toHaveBeenCalledWith(expect.stringContaining("更新失敗"));

  api.bulk.mockClear();
  await user.click(button);
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(api.bulk.mock.calls).toEqual([
    [{ taskIds: ["B"], targetDate: dateStringInJST(), action: "complete" }],
  ]);
});

it("sends one request for a large daily list and restores it on network failure", async () => {
  const home = fixture();
  const ids = Array.from({ length: 200 }, (_, index) => `task-${index}`);
  home.dailyTasks = ids.map((id) => ({
    task: { ...home.dailyTasks[0].task, id },
    completedToday: false,
  }));
  const saved = deferred<never>();
  api.bulk.mockReturnValueOnce(saved.promise);
  const { client, status, user } = setup(home);
  await user.click(screen.getByRole("button", { name: "一括切り替え" }));
  expect(await screen.findByText("task-199:完了")).toBeVisible();
  expect(api.bulk).toHaveBeenCalledOnce();
  expect(api.bulk).toHaveBeenCalledWith({
    taskIds: ids,
    targetDate: home.today,
    action: "complete",
  });
  expect(api.save).not.toHaveBeenCalled();
  await act(async () => saved.reject(new Error("offline")));
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(screen.getByText("task-199:未完了")).toBeVisible();
  expect(status).toHaveBeenCalledWith(expect.stringContaining("更新失敗"));
  expect(api.bulk).toHaveBeenCalledOnce();
});

it("does not start a bulk change during an individual daily save", async () => {
  const saved = deferred<never>();
  api.save.mockReturnValue(saved.promise);
  const { user } = setup();
  await user.click(screen.getByRole("button", { name: "A:未完了" }));
  await user.click(screen.getByRole("button", { name: "一括切り替え" }));
  expect(api.save).toHaveBeenCalledTimes(1);
  expect(api.bulk).not.toHaveBeenCalled();
  await act(async () => saved.reject(new Error("offline")));
});

it("does not save when the daily list is empty", async () => {
  const { user } = setup({ ...fixture(), dailyTasks: [] });
  await user.click(screen.getByRole("button", { name: "一括切り替え" }));
  expect(api.save).not.toHaveBeenCalled();
  expect(api.bulk).not.toHaveBeenCalled();
});

it("refreshes a previous day's task overview before allowing a bulk update", async () => {
  const { client, status, user } = setup({ ...fixture(), today: "2000-01-01" });
  const button = screen.getByRole("button", { name: "一括切り替え" });
  await user.click(button);
  expect(api.save).not.toHaveBeenCalled();
  expect(api.bulk).not.toHaveBeenCalled();
  expect(status).toHaveBeenCalledWith(expect.stringContaining("日付が変わりました"));
  await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));

  act(() => client.setQueryData(queryKeys.home, fixture()));
  await user.click(button);
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(api.bulk.mock.calls).toEqual([
    [{ taskIds: ["A", "B"], targetDate: dateStringInJST(), action: "complete" }],
  ]);
});

it.each([
  ["A:完了", "A:未完了", "A", "complete"],
  ["減らす", "増やす", "W", "increment"],
])(
  "refreshes a Sunday overview before accepting the Monday action for %s",
  async (staleButton, currentButton, taskId, action) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-11T14:59:59Z"));
    const sunday = fixture();
    sunday.dailyTasks[0].completedToday = true;
    sunday.elapsedDaysInWeek = 7;
    const { client, status, user } = setup(sunday);
    const refresh = deferred<{ data: TaskOverviewResponse }>();
    api.load.mockReturnValueOnce(refresh.promise);

    vi.setSystemTime(new Date("2026-01-11T15:00:00Z"));
    await user.click(screen.getByRole("button", { name: staleButton }));
    expect(status).toHaveBeenCalledWith(expect.stringContaining("日付が変わりました"));
    expect(api.load).toHaveBeenCalledOnce();
    expect(api.save).not.toHaveBeenCalled();
    expect(api.bulk).not.toHaveBeenCalled();

    const monday = fixture();
    monday.elapsedDaysInWeek = 1;
    monday.weeklyTasks[0].weekCompletedCount = 0;
    monday.weeklyTasks[0].completionSlots = [1, 2, 3].map((slot) => ({ slot, completed: false }));
    await act(async () => refresh.resolve({ data: monday }));
    expect(await screen.findByText("0/3")).toBeVisible();
    expect(api.save).not.toHaveBeenCalled();
    api.save.mockResolvedValueOnce({ data: { completed: taskId === "A" } });
    await user.click(screen.getByRole("button", { name: currentButton }));
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(api.save.mock.calls).toEqual([[taskId, { targetDate: "2026-01-12", action }]]);
  },
);

it("blocks taps on yesterday's rendered overview while today's cache update is being delivered", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-11T14:59:59Z"));
  const yesterday = fixture();
  yesterday.dailyTasks[0].completedToday = true;
  const { client, status, user } = setup(yesterday);
  const staleButton = screen.getByRole("button", { name: "A:完了" });
  const bulkButton = screen.getByRole("button", { name: "一括切り替え" });

  vi.setSystemTime(new Date("2026-01-11T15:00:00Z"));
  act(() => {
    client.setQueryData(queryKeys.home, fixture());
    fireEvent.click(staleButton);
    fireEvent.click(bulkButton);
  });
  const currentButton = await screen.findByRole("button", { name: "A:未完了" });
  expect(status).toHaveBeenCalledWith(expect.stringContaining("日付が変わりました"));
  expect(api.load).not.toHaveBeenCalled();
  expect(api.save).not.toHaveBeenCalled();
  expect(api.bulk).not.toHaveBeenCalled();

  api.save.mockResolvedValueOnce({ data: { completed: true } });
  await user.click(currentButton);
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(api.save.mock.calls).toEqual([["A", { targetDate: "2026-01-12", action: "complete" }]]);
});

it("shows completion before the response, rejects duplicate taps, and keeps other pending changes on failure", async () => {
  const a = deferred<never>(),
    b = deferred<never>();
  api.save.mockImplementation((id: string) => (id === "A" ? a.promise : b.promise));
  const { client, status, user } = setup();
  await user.click(await screen.findByRole("button", { name: "A:未完了" }));
  expect(await screen.findByRole("button", { name: "A:完了" })).toBeVisible();
  expect(
    client.getQueryData<TaskOverviewResponse>(queryKeys.home)?.dailyTasks[0].completedToday,
  ).toBe(false);
  await user.click(screen.getByRole("button", { name: "A:完了" }));
  expect(api.save).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "B:未完了" }));
  expect(await screen.findByRole("button", { name: "B:完了" })).toBeVisible();
  // 古い再取得結果が届いても、未確定の表示は消えない。
  act(() => {
    client.setQueryData(queryKeys.home, fixture());
  });
  expect(screen.getByRole("button", { name: "A:完了" })).toBeVisible();
  await act(async () => {
    a.reject(new Error("offline"));
  });
  expect(await screen.findByRole("button", { name: "A:未完了" })).toBeVisible();
  expect(screen.getByRole("button", { name: "B:完了" })).toBeVisible();
  expect(status).toHaveBeenCalledWith(expect.stringContaining("更新失敗"));
  await act(async () => {
    b.reject(new Error("offline"));
  });
});

it("keeps confirmed completion without waiting for the home refetch", async () => {
  const saved = deferred<{
    data: { taskId: string; targetDate: string; completed: boolean; weeklyCompletedCount: number };
  }>();
  api.save.mockReturnValue(saved.promise);
  const { client, user } = setup();
  await user.click(await screen.findByRole("button", { name: "A:未完了" }));
  await act(async () => {
    saved.resolve({
      data: {
        taskId: "A",
        targetDate: dateStringInJST(),
        completed: true,
        weeklyCompletedCount: 0,
      },
    });
  });
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(screen.getByRole("button", { name: "A:完了" })).toBeVisible();
  expect(
    client.getQueryData<TaskOverviewResponse>(queryKeys.home)?.dailyTasks[0].completedBy,
  ).toEqual(actor);
});

it("keeps a daily task's unknown actor when it was already completed during a save", async () => {
  const saved = deferred<{ data: { completed: boolean } }>();
  api.save.mockReturnValueOnce(saved.promise);
  const { client, user } = setup();
  await user.click(screen.getByRole("button", { name: "A:未完了" }));
  const refreshed = fixture();
  refreshed.dailyTasks[0] = { ...refreshed.dailyTasks[0], completedToday: true, completedBy: null };
  act(() => client.setQueryData(queryKeys.home, refreshed));
  const { result } = renderHook(() => useHomePageQueries().home.dailyTasks[0], {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  expect(result.current).toMatchObject({ completedToday: true, completedBy: null });
  await act(async () => saved.resolve({ data: { completed: true } }));
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(result.current).toMatchObject({ completedToday: true, completedBy: null });
});

it("assigns only the new weekly slot to the current user when a completed slot has no actor", async () => {
  const home = fixture();
  home.weeklyTasks[0].completionSlots[0].actor = null;
  const saved = deferred<{ data: { completed: boolean } }>();
  api.save.mockReturnValueOnce(saved.promise);
  const { client, user } = setup(home);
  await user.click(screen.getByRole("button", { name: "増やす" }));
  expect(await screen.findByText("完了者不明,自分,空")).toBeVisible();
  await act(async () => saved.resolve({ data: { completed: false } }));
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(
    client.getQueryData<TaskOverviewResponse>(queryKeys.home)?.weeklyTasks[0].completionSlots,
  ).toEqual([
    { slot: 1, completed: true, actor: null },
    { slot: 2, completed: true, actor },
    { slot: 3, completed: false },
  ]);
});

it("previews weekly increment and decrement while preserving the other member's slot", async () => {
  const saved = deferred<never>();
  api.save.mockReturnValue(saved.promise);
  const { user } = setup();
  await user.click(await screen.findByRole("button", { name: "増やす" }));
  expect(await screen.findByText("2/3")).toBeVisible();
  expect(screen.getByText("別の人,自分,空")).toBeVisible();
  await act(async () => {
    saved.reject(new Error("offline"));
  });
  expect(await screen.findByText("1/3")).toBeVisible();
  const removed = deferred<never>();
  api.save.mockReturnValue(removed.promise);
  await user.click(screen.getByRole("button", { name: "減らす" }));
  expect(await screen.findByText("0/3")).toBeVisible();
  await act(async () => {
    removed.reject(new Error("offline"));
  });
  expect(await screen.findByText("別の人,空,空")).toBeVisible();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("sends explicit states for a once-weekly task and ignores taps while saving", async () => {
  const completed = deferred<{ data: { completed: boolean; weeklyCompletedCount: number } }>();
  const cancelled = deferred<{ data: { completed: boolean; weeklyCompletedCount: number } }>();
  api.save.mockReturnValueOnce(completed.promise).mockReturnValueOnce(cancelled.promise);
  const { client, user } = setup();
  act(() => {
    const home = fixture();
    home.weeklyTasks[0].requiredCompletionsPerWeek = 1;
    home.weeklyTasks[0].task.requiredCompletionsPerWeek = 1;
    home.weeklyTasks[0].weekCompletedCount = 0;
    home.weeklyTasks[0].completionSlots = [{ slot: 1, completed: false }];
    client.setQueryData(queryKeys.home, home);
  });

  await user.click(screen.getByRole("button", { name: "増やす" }));
  expect(api.save).toHaveBeenLastCalledWith("W", {
    targetDate: dateStringInJST(),
    action: "complete",
  });
  await user.click(screen.getByRole("button", { name: "減らす" }));
  expect(api.save).toHaveBeenCalledTimes(1);

  await act(async () => completed.resolve({ data: { completed: true, weeklyCompletedCount: 1 } }));
  await waitFor(() => expect(client.isMutating()).toBe(0));
  await user.click(screen.getByRole("button", { name: "減らす" }));
  expect(api.save).toHaveBeenLastCalledWith("W", {
    targetDate: dateStringInJST(),
    action: "incomplete",
  });
  await act(async () => cancelled.resolve({ data: { completed: false, weeklyCompletedCount: 0 } }));
});

it("accepts three weekly taps before any response and tolerates out-of-order responses", async () => {
  const responses = Array.from({ length: 3 }, () =>
    deferred<{ data: { completed: boolean; weeklyCompletedCount: number } }>(),
  );
  for (const response of responses) api.save.mockReturnValueOnce(response.promise);
  const { client, user } = setup();
  act(() => {
    const home = fixture();
    home.weeklyTasks[0].weekCompletedCount = 0;
    home.weeklyTasks[0].completionSlots = home.weeklyTasks[0].completionSlots.map((slot) => ({
      slot: slot.slot,
      completed: false,
    }));
    client.setQueryData(queryKeys.home, home);
  });
  for (let count = 1; count <= 3; count++) {
    await user.click(screen.getByRole("button", { name: "増やす" }));
    expect(await screen.findByText(`${count}/3`)).toBeVisible();
  }
  expect(api.save).toHaveBeenCalledTimes(3);
  expect(api.save.mock.calls.every(([, body]) => body.action === "increment")).toBe(true);
  for (const index of [1, 2, 0]) {
    await act(async () =>
      responses[index].resolve({
        data: { completed: index === 2, weeklyCompletedCount: index + 1 },
      }),
    );
    expect(await screen.findByText("3/3")).toBeVisible();
  }
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(
    client.getQueryData<TaskOverviewResponse>(queryKeys.home)?.weeklyTasks[0].weekCompletedCount,
  ).toBe(3);
});

it("applies many pending completions with one traversal of the saved task list", () => {
  const home = fixture();
  let taskReads = 0;
  const taskCount = 40;
  home.dailyTasks = Array.from({ length: taskCount }, (_, index) => ({
    ...home.dailyTasks[0],
    task: {
      ...home.dailyTasks[0].task,
      get id() {
        taskReads++;
        return `daily-${index}`;
      },
    },
  }));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(queryKeys.home, home);
  client.setQueryData([...queryKeys.rules, "withDeleted"], []);
  client.setQueryData([...queryKeys.monthlySummary, previousMonthKey(home.month), "totals"], {
    totalPenalty: 0,
  });
  for (let index = 0; index < taskCount; index++) {
    const mutation = client.getMutationCache().build(client, {
      mutationKey: ["task-completion"],
      mutationFn: () => new Promise(() => {}),
    });
    void mutation.execute({
      taskId: `daily-${index}`,
      targetDate: home.today,
      action: "complete",
      completed: true,
      count: 0,
      actor,
    });
  }
  taskReads = 0;
  const { result } = renderHook(() => useHomePageQueries().home, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  expect(result.current.dailyTasks.every((item) => item.completedToday)).toBe(true);
  expect(result.current.dailyTasks.every((item) => item.completedBy === actor)).toBe(true);
  expect(result.current.weeklyTasks).toBe(home.weeklyTasks);
  expect(taskReads).toBeLessThanOrEqual(taskCount * 4);
});

it("preserves weekly actor order through alternating pending additions and removals", async () => {
  const saved = deferred<never>();
  api.save.mockReturnValue(saved.promise);
  const { user } = setup();
  for (const button of ["増やす", "減らす", "増やす"]) {
    await user.click(screen.getByRole("button", { name: button }));
  }
  expect(await screen.findByText("2/3")).toBeVisible();
  expect(screen.getByText("別の人,自分,空")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "減らす" }));
  expect(await screen.findByText("1/3")).toBeVisible();
  expect(screen.getByText("別の人,空,空")).toBeVisible();
});
