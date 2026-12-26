import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDatabase } from "../helpers/d1";
import { provisionUser } from "../../src/server/application/provision-user";
import { executeOperation } from "../../src/server/application/operations";
import { operationSchema } from "../../src/contracts/operations";
import { crons } from "../../src/server/application/jobs";
import { scheduled } from "../../src/server/transport/scheduled.server";
import type { RuntimeBindings } from "../../src/server/transport/runtime.server";

describe("scheduled entry with D1", () => {
  let connection: Awaited<ReturnType<typeof createTestDatabase>>;
  const userId = crypto.randomUUID();
  let teamId: string;
  // The handler only consumes these bindings for closing jobs.
  const bindings = {
    JOBS_ENABLED: "true",
    MAINTENANCE_MODE: "false",
  } as RuntimeBindings;
  const controller = {
    cron: crons.day,
    scheduledTime: Date.parse("2026-09-06T15:05:00Z"), // Monday 00:05 JST
    noRetry() {},
  } as ScheduledController;
  async function seedTeam(userId: string, now: Date) {
    await connection.query(
      sql`INSERT INTO auth_user(id,name,email) VALUES(${userId},'Scheduled',${userId + "@example.com"})`,
    );
    await provisionUser(connection.repository, userId, now);
    for (const body of [
      { title: "日次", type: "daily", penaltyPoints: 2 },
      { title: "週次", type: "weekly", penaltyPoints: 3, requiredCompletionsPerWeek: 2 },
    ])
      await executeOperation(
        connection.repository,
        operationSchema.parse({ operation: "postTask", body }),
        { userId, now, vapidPublicKey: "" },
      );
    return (await connection.repository.ListMembershipsByUserID(userId))[0].TeamID;
  }
  beforeAll(async () => {
    connection = await createTestDatabase();
    bindings.DB = connection.binding;
    teamId = await seedTeam(userId, new Date("2026-08-24T03:00:00Z"));
  });
  afterAll(async () => {
    await connection?.close();
  });
  async function latestClose(scope: "close_day" | "close_week") {
    const [row] = await connection.db.all<{ date: string }>(
      sql`SELECT COALESCE(MAX(target_date), '') AS date FROM close_runs
          WHERE team_id = ${teamId} AND scope = ${scope}`,
    );
    return row.date;
  }
  it("does not connect or close while disabled or in maintenance", async () => {
    await scheduled(controller, { ...bindings, JOBS_ENABLED: "false" });
    await scheduled(controller, { ...bindings, MAINTENANCE_MODE: "true" });
    expect(await latestClose("close_day")).toBe("");
    expect(await latestClose("close_week")).toBe("");
  });
  it("only closes days on JST Tuesday even when a week is overdue", async () => {
    await scheduled({ ...controller, scheduledTime: Date.parse("2026-08-31T15:05:00Z") }, bindings);
    expect(await latestClose("close_day")).toBe("2026-08-31");
    expect(await latestClose("close_week")).toBe("");
  });
  it("closes both scopes on JST Monday, books the week in its ending month and retries idempotently", async () => {
    await scheduled(controller, bindings);
    const first = await connection.repository.GetMonthlyPenaltySummary({
      TeamID: teamId,
      MonthStart: "2026-09-01",
    });
    // A missed weekly target incurs one task penalty, not one per missing completion.
    expect(first).toMatchObject({ DailyPenaltyTotal: 12, WeeklyPenaltyTotal: 3 });
    expect(await latestClose("close_day")).toBe("2026-09-06");
    expect(await latestClose("close_week")).toBe("2026-08-31");
    await scheduled(controller, bindings);
    expect(
      await connection.repository.GetMonthlyPenaltySummary({
        TeamID: teamId,
        MonthStart: "2026-09-01",
      }),
    ).toEqual(first);
  });
  it("closes pending months oldest first, preserves totals and permits safe replay", async () => {
    const now = new Date("2026-10-05T03:00:00Z");
    async function close(month: string) {
      return executeOperation(
        connection.repository,
        operationSchema.parse({
          operation: "postMonthClose",
          params: { month },
        }),
        { userId, now, vapidPublicKey: "" },
      );
    }
    await expect(close("2026-09")).rejects.toMatchObject({ status: 409 });
    await close("2026-08");
    await close("2026-09");
    const first = await connection.repository.GetMonthlyPenaltySummary({
      TeamID: teamId,
      MonthStart: "2026-09-01",
    });
    expect(first).toMatchObject({ IsClosed: true, WeeklyPenaltyTotal: 12 });
    await close("2026-09");
    expect(
      await connection.repository.GetMonthlyPenaltySummary({
        TeamID: teamId,
        MonthStart: "2026-09-01",
      }),
    ).toEqual(first);
  });
  it("fills daily and weekly gaps when a past completion has already covered a later month", async () => {
    const actor = crypto.randomUUID();
    const team = await seedTeam(actor, new Date("2026-01-09T15:00:00Z")); // January 10 JST
    await connection.repository.ClosePeriod(team, "day", "2026-01-30");
    await connection.repository.ClosePeriod(team, "week", "2026-01-12");

    const [daily] = await connection.repository.ListTasksByTeamID(team, undefined, "daily");
    const monday = new Date("2026-03-01T15:05:00Z");
    await executeOperation(
      connection.repository,
      operationSchema.parse({
        operation: "postTaskCompletion",
        params: { taskId: daily.ID },
        body: { action: "complete", targetDate: "2026-02-01" },
      }),
      { userId: actor, now: monday, vapidPublicKey: "" },
    );
    const summary = (month: string) =>
      connection.repository.GetMonthlyPenaltySummary({ TeamID: team, MonthStart: month + "-01" });
    const february = await summary("2026-02");
    expect(february).toMatchObject({ DailyPenaltyTotal: 54, WeeklyPenaltyTotal: 12 });
    const resumed = { ...controller, scheduledTime: monday.getTime() };
    await scheduled(resumed, bindings);
    const january = await summary("2026-01");
    const march = await summary("2026-03");
    // January 10–31 and all three weeks ending on January 11, 18 and 25.
    expect(january).toMatchObject({ DailyPenaltyTotal: 44, WeeklyPenaltyTotal: 9 });
    expect(march).toMatchObject({ DailyPenaltyTotal: 2, WeeklyPenaltyTotal: 3 });
    expect(await summary("2026-02")).toEqual(february);
    expect(
      await connection.db.all(sql`
        SELECT scope, COUNT(*) AS periods, MIN(target_date) AS first, MAX(target_date) AS last
        FROM close_runs WHERE team_id = ${team} GROUP BY scope ORDER BY scope
      `),
    ).toEqual([
      { scope: "close_day", periods: 51, first: "2026-01-10", last: "2026-03-01" },
      { scope: "close_week", periods: 8, first: "2026-01-05", last: "2026-02-23" },
    ]);

    await scheduled(resumed, bindings);
    expect(await summary("2026-01")).toEqual(january);
    expect(await summary("2026-02")).toEqual(february);
    expect(await summary("2026-03")).toEqual(march);
  });
});
