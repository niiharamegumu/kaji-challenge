import { afterAll, beforeAll, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDatabase } from "../helpers/d1";
import { provisionUser } from "../../src/server/application/provision-user";
import { executeOperation } from "../../src/server/application/operations";
import { responseSchemas } from "../../src/contracts/operations";
import { monthlySummary, overview } from "../../src/server/application/summary";
import { user } from "../../src/server/infrastructure/auth-schema";
import {
  penaltyRules,
  tasks,
  taskCompletionDaily,
  taskCompletionWeeklyEntries,
} from "../../src/server/infrastructure/schema";

let connection: Awaited<ReturnType<typeof createTestDatabase>>;
let teamId: string;
const now = new Date("2026-09-29T03:00:00.000Z");
const createdAt = "2026-08-01T00:00:00.000Z";

beforeAll(async () => {
  connection = await createTestDatabase();
  for (const id of ["member", "outsider"]) {
    await connection.db.insert(user).values({ id, name: id, email: `${id}@example.com` });
    await provisionUser(connection.repository, id, new Date(createdAt));
  }
  teamId = (await connection.repository.ListMembershipsByUserID("member"))[0].TeamID;
  const otherTeamId = (await connection.repository.ListMembershipsByUserID("outsider"))[0].TeamID;
  await connection.db.insert(tasks).values(
    ["daily-a", "daily-b", "weekly-a", "weekly-b", "other"].map((id) => ({
      id,
      team_id: id === "other" ? otherTeamId : teamId,
      title: id,
      type: id.startsWith("weekly") ? "weekly" : "daily",
      penalty_points: 2,
      required_completions_per_week: id.startsWith("weekly") ? 2 : 1,
      sort_key: 100,
      created_at: createdAt,
      updated_at: createdAt,
    })),
  );
  await connection.db.insert(taskCompletionDaily).values([
    {
      task_id: "daily-a",
      target_date: "2026-09-28",
      completed_by_user_id: "member",
      created_at: createdAt,
    },
    {
      task_id: "daily-b",
      target_date: "2026-09-29",
      completed_by_user_id: null,
      created_at: createdAt,
    },
    {
      task_id: "other",
      target_date: "2026-09-29",
      completed_by_user_id: "outsider",
      created_at: createdAt,
    },
  ]);
  await connection.db.insert(taskCompletionWeeklyEntries).values(
    [
      { id: "w1", task_id: "weekly-a", week_start: "2026-08-31" },
      { id: "w2", task_id: "weekly-a", week_start: "2026-08-31" },
      { id: "w3", task_id: "weekly-b", week_start: "2026-08-31" },
      { id: "w4", task_id: "weekly-a", week_start: "2026-09-07" },
      { id: "w5", task_id: "weekly-a", week_start: "2026-09-28" },
    ].map((entry) => ({ ...entry, completed_by_user_id: "member", created_at: createdAt })),
  );
});

afterAll(async () => {
  await connection?.close();
});

it("keeps overview completions separate by task, period and team, including deleted actors", async () => {
  const result = await overview(connection.repository, teamId, now);
  expect(result.dailyTasks.map((item) => [item.task.id, item.completedToday])).toEqual([
    ["daily-a", false],
    ["daily-b", true],
  ]);
  expect(result.weeklyTasks.map((item) => [item.task.id, item.weekCompletedCount])).toEqual([
    ["weekly-a", 1],
    ["weekly-b", 0],
  ]);
  expect(result.weeklyTasks[0].completionSlots.map((slot) => slot.actor?.userId ?? null)).toEqual([
    "member",
    null,
  ]);
});

it("keeps monthly task/date groups isolated and assigns crossing weeks to their ending month", async () => {
  const result = await monthlySummary(connection.repository, teamId, "2026-09", now);
  const byDate = new Map(result.taskStatusByDate.map((group) => [group.date, group.items]));
  const completed = (date: string, id: string) =>
    byDate.get(date)?.find((item) => item.taskId === id)?.completed;
  expect(completed("2026-09-28", "daily-a")).toBe(true);
  expect(completed("2026-09-28", "daily-b")).toBe(false);
  expect(completed("2026-09-29", "daily-a")).toBe(false);
  expect(completed("2026-09-29", "daily-b")).toBe(true);
  expect(completed("2026-09-01", "weekly-a")).toBe(true);
  expect(completed("2026-09-01", "weekly-b")).toBe(false);
  expect(completed("2026-09-07", "weekly-a")).toBe(false);
  expect(completed("2026-09-28", "weekly-a")).toBeUndefined();
  expect(
    byDate
      .get("2026-09-01")
      ?.find((item) => item.taskId === "weekly-b")
      ?.completionSlots.map((slot) => slot.actor?.userId ?? null),
  ).toEqual(["member", null]);
  expect(
    result.taskStatusByDate.flatMap((group) => group.items).some((item) => item.taskId === "other"),
  ).toBe(false);
});

it("preserves open and closed penalty rules when loading totals alone", async () => {
  const { db, repository } = connection;
  const context = { userId: "member", now, vapidPublicKey: "" };
  const params = { month: "2026-08" };
  await db.run(sql`INSERT INTO penalty_rules(id,team_id,name,threshold,created_at,updated_at)
    VALUES ('rule',${teamId},'Triggered',1,${createdAt},${createdAt})`);
  for (const closeMonth of [false, true]) {
    await repository.RecalculateMonth({
      teamId,
      month: params.month,
      ensureCoverage: true,
      closeMonth,
    });
    if (closeMonth)
      await db.run(sql`UPDATE penalty_rules SET deleted_at=${createdAt} WHERE id='rule'`);
    const result = await executeOperation(
      repository,
      { operation: "getMonthlyPenaltyTotals", params },
      context,
    );
    const totals = responseSchemas.getMonthlyPenaltyTotals.parse(result.data);
    expect(totals).toMatchObject({ isClosed: closeMonth, triggeredPenaltyRuleIds: ["rule"] });
    expect(totals.totalPenalty).toBeGreaterThan(0);
    expect(responseSchemas.getPenaltySummaryMonthly.safeParse(result.data).success).toBe(false);
    expect(await monthlySummary(repository, teamId, params.month, now)).toMatchObject(totals);
  }
});

it("uses the November month-end rules for the preview, close and past completion changes", async () => {
  const { db, repository } = connection;
  const userId = "month-end-member";
  const taskDate = new Date("2026-11-29T00:00:00+09:00");
  const lastInstant = "2026-11-30T14:59:59.999Z";
  const boundary = "2026-11-30T15:00:00.000Z";
  const december2 = "2026-12-01T15:00:00.000Z";
  const context = { userId, now: new Date("2026-12-03T00:00:00+09:00"), vapidPublicKey: "" };
  const params = { month: "2026-11" };
  await db.insert(user).values({ id: userId, name: userId, email: "month-end@example.com" });
  await provisionUser(repository, userId, taskDate);
  const task = responseSchemas.postTask.parse(
    (
      await executeOperation(
        repository,
        {
          operation: "postTask",
          params: {},
          body: { title: "掃除", type: "daily", penaltyPoints: 3 },
        },
        { ...context, now: taskDate },
      )
    ).data,
  );
  const rule = (id: string, threshold: number, created: string, deleted: string | null = null) => ({
    id,
    name: id,
    threshold,
    team_id: task.teamId,
    created_at: created,
    deleted_at: deleted,
    updated_at: deleted ?? created,
  });
  await db
    .insert(penaltyRules)
    .values([
      rule("added-last-ms", 1, lastInstant),
      rule("deleted-last-ms", 2, taskDate.toISOString(), lastInstant),
      rule("deleted-at-midnight", 3, taskDate.toISOString(), boundary),
      rule("added-at-midnight", 4, boundary),
      rule("added-dec-2", 5, december2),
      rule("deleted-dec-2", 6, taskDate.toISOString(), december2),
    ]);

  const readTotals = async (at = context.now) =>
    responseSchemas.getMonthlyPenaltyTotals.parse(
      (
        await executeOperation(
          repository,
          { operation: "getMonthlyPenaltyTotals", params },
          { ...context, now: at },
        )
      ).data,
    );
  const expectMonth = async (closed: boolean, total: number, ruleIds: string[]) => {
    const totals = await readTotals();
    expect(totals).toMatchObject({ isClosed: closed, totalPenalty: total });
    expect([...totals.triggeredPenaltyRuleIds].sort()).toEqual(ruleIds);
    const summary = await executeOperation(
      repository,
      { operation: "getPenaltySummaryMonthly", params },
      context,
    );
    expect(responseSchemas.getPenaltySummaryMonthly.parse(summary.data)).toMatchObject(totals);
  };
  const lowRules = ["added-last-ms", "deleted-at-midnight"];
  const allRules = [...lowRules, "deleted-dec-2"];

  await repository.ClosePeriod(task.teamId, "day", "2026-11-29");
  const novemberPreview = await readTotals(new Date(lastInstant));
  expect([...novemberPreview.triggeredPenaltyRuleIds].sort()).toEqual(lowRules);
  await repository.ClosePeriod(task.teamId, "day", "2026-11-30");
  await expectMonth(false, 6, allRules);
  await executeOperation(repository, { operation: "postMonthClose", params }, context);
  await expectMonth(true, 6, allRules);

  const correctNovember = (action: "complete" | "incomplete") =>
    executeOperation(
      repository,
      {
        operation: "postTaskCompletion",
        params: { taskId: task.id },
        body: { action, targetDate: "2026-11-30" },
      },
      context,
    );
  await correctNovember("complete");
  await expectMonth(true, 3, lowRules);
  await correctNovember("incomplete");
  await expectMonth(true, 6, allRules);
});

it("only changes requested effective daily tasks and keeps the original actor on conflict", async () => {
  const { db, repository } = connection;
  const targetDate = "2026-10-01";
  const context = { userId: "member", now: new Date("2026-09-30T15:00:00Z"), vapidPublicKey: "" };
  await db.insert(tasks).values(
    ["deleted", "future", "untouched"].map((id) => ({
      id,
      team_id: teamId,
      title: id,
      type: "daily",
      penalty_points: 1,
      required_completions_per_week: 1,
      sort_key: 300,
      created_at: id === "future" ? "2026-10-01T15:00:00.000Z" : createdAt,
      deleted_at: id === "deleted" ? "2026-10-01T14:59:59.999Z" : null,
      updated_at: createdAt,
    })),
  );
  await db.insert(taskCompletionDaily).values({
    task_id: "daily-b",
    target_date: targetDate,
    completed_by_user_id: null,
    created_at: createdAt,
  });
  const skippedTaskIds = ["weekly-a", "other", "deleted", "future", "missing"];
  const run = (action: "complete" | "incomplete", date = targetDate) =>
    executeOperation(
      repository,
      {
        operation: "postDailyTaskCompletions",
        params: {},
        body: { targetDate: date, action, taskIds: ["daily-a", "daily-b", ...skippedTaskIds] },
      },
      context,
    );
  for (const date of ["2026-09-30", "2026-10-02"]) {
    await expect(run("complete", date)).rejects.toMatchObject({ status: 409 });
  }
  const records = () =>
    db.all(sql`SELECT task_id,completed_by_user_id FROM task_completion_daily
    WHERE target_date=${targetDate} ORDER BY task_id`);
  expect((await run("complete")).data).toEqual({ skippedTaskIds });
  expect(await records()).toEqual([
    { task_id: "daily-a", completed_by_user_id: "member" },
    { task_id: "daily-b", completed_by_user_id: null },
  ]);
  expect((await run("incomplete")).data).toEqual({ skippedTaskIds });
  expect(await records()).toEqual([]);
});
