import { beforeEach, describe, expect, it, vi } from "vitest";
import { cancelTeamRequests, consumeConfirmedCompletion } from "./serverClient";
import {
  postDailyTaskCompletions,
  deleteTask,
  getPenaltySummaryMonthly,
  listTasks,
  patchMeNickname,
} from "./operations";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("../../server/transport/operations.functions", () => ({ invokeOperation: invoke }));

describe("Server Function adapters", () => {
  beforeEach(() => {
    invoke.mockReset();
  });
  it("sends writes immediately without revision or a client write queue", async () => {
    let resolve!: (value: unknown) => void;
    invoke
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      )
      .mockResolvedValue({ ok: true, data: { nickname: "second", effectiveName: "second" } });
    const first = patchMeNickname({ nickname: "first" });
    const second = patchMeNickname({ nickname: "second" });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[0][0].data).toEqual({
      operation: "patchMeNickname",
      params: {},
      body: { nickname: "first" },
    });
    expect((await second).headers.has("ETag")).toBe(false);
    resolve({ ok: true, data: { nickname: "first", effectiveName: "first" } });
    await first;
  });
  it("recognizes only confirmed completion IDs once, within the current team", async () => {
    const id = crypto.randomUUID();
    const body = { taskIds: ["one"], targetDate: "2026-10-01", action: "complete" as const };
    invoke.mockResolvedValue({ ok: true, data: { skippedTaskIds: [] }, completionId: id });
    await postDailyTaskCompletions(body);
    expect(consumeConfirmedCompletion(crypto.randomUUID())).toBe(false);
    expect(consumeConfirmedCompletion(id)).toBe(true);
    expect(consumeConfirmedCompletion(id)).toBe(false);
    await postDailyTaskCompletions(body);
    cancelTeamRequests();
    expect(consumeConfirmedCompletion(id)).toBe(false);
  });
  it("maps errors without retrying writes", async () => {
    invoke.mockResolvedValue({
      ok: false,
      error: { status: 403, code: "forbidden", message: "Forbidden" },
    });
    await expect(deleteTask("task")).rejects.toMatchObject({
      name: "ApiRequestError",
      status: 403,
    });
    expect(invoke).toHaveBeenCalledTimes(1);
  });
  it.each(["invalid", { items: [{ id: false }] }])("rejects malformed DTOs: %s", async (data) => {
    invoke.mockResolvedValue({ ok: true, data });
    await expect(listTasks()).rejects.toThrow();
  });
  it.each(["taskStatusByDate", "triggeredPenaltyRuleIds"])(
    "rejects null %s before rendering the summary",
    async (field) => {
      invoke.mockResolvedValue({
        ok: true,
        data: {
          teamId: "team",
          month: "2026-09",
          dailyPenaltyTotal: 0,
          weeklyPenaltyTotal: 0,
          totalPenalty: 0,
          isClosed: false,
          taskStatusByDate: [],
          triggeredPenaltyRuleIds: [],
          [field]: null,
        },
      });
      await expect(getPenaltySummaryMonthly({ month: "2026-09" })).rejects.toThrow();
    },
  );
  it("honors cancellation before sending and after a late response", async () => {
    const controller = new AbortController();
    let resolve!: (v: unknown) => void;
    invoke.mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const request = listTasks(undefined, { signal: controller.signal });
    controller.abort();
    resolve({ ok: true, data: { items: [] } });
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    await expect(listTasks(undefined, { signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(invoke).toHaveBeenCalledTimes(1);
  });
  it("preserves delete responses", async () => {
    invoke.mockResolvedValue({ ok: true, data: {} });
    await expect(deleteTask("task")).resolves.toMatchObject({ status: 204, data: {} });
  });
});

it("discards old team responses and allows new requests without waiting", async () => {
  let resolve!: (result: unknown) => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const previous = patchMeNickname({ nickname: "Old" });
  cancelTeamRequests();
  invoke.mockResolvedValueOnce({ ok: true, data: { nickname: "New", effectiveName: "New" } });
  await expect(patchMeNickname({ nickname: "New" })).resolves.toMatchObject({
    data: { nickname: "New" },
  });
  resolve({ ok: true, data: { nickname: "Old", effectiveName: "Old" } });
  await expect(previous).rejects.toMatchObject({ name: "AbortError" });
});
