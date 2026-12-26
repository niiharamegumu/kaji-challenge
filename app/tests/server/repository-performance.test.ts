import { afterAll, beforeAll, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDatabase } from "../helpers/d1";
import { createDatabase } from "../../src/server/infrastructure/database";
import { user } from "../../src/server/infrastructure/auth-schema";
import { tasks } from "../../src/server/infrastructure/schema";
import { provisionUser } from "../../src/server/application/provision-user";
import { executeOperation } from "../../src/server/application/operations";
import { operationSchema, responseSchemas } from "../../src/contracts/operations";
import { addDays, midnightJST } from "../../src/server/domain/dates";
import { requiredForWeek } from "../../src/server/domain/task-requirements";

let c: Awaited<ReturnType<typeof createTestDatabase>>;
let teamId: string;
const userId = "performance-member";
const taskId = "performance-weekly";
const created = "2015-01-01T00:00:00.000Z";
const week = "2026-09-28";

function observedDatabase() {
  const statements: string[] = [];
  let batchReads = 0;
  let query = "";
  let parameters: unknown[] = [];
  const database = createDatabase(
    new Proxy(c.binding, {
      get(target, property) {
        if (property === "batch")
          return async (batch: D1PreparedStatement[]) => {
            const results = await target.batch(batch);
            batchReads = results.reduce((sum, result) => sum + result.meta.rows_read, 0);
            return results;
          };
        if (property === "prepare")
          return (statement: string) => {
            const prepared = target.prepare(statement);
            return new Proxy(prepared, {
              get(statementTarget, key) {
                if (key === "bind")
                  return (...values: unknown[]) => {
                    statements.push(statement);
                    query = statement;
                    parameters = values;
                    return statementTarget.bind(...values);
                  };
                const value = Reflect.get(statementTarget, key, statementTarget);
                return typeof value === "function" ? value.bind(statementTarget) : value;
              },
            });
          };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  );
  return {
    ...database,
    statements,
    statement: () => ({ query, parameters }),
    batchReads: () => batchReads,
  };
}

beforeAll(async () => {
  c = await createTestDatabase();
  await c.db.insert(user).values({ id: userId, name: "Performance", email: "perf@example.com" });
  await provisionUser(c.repository, userId, new Date(created));
  teamId = (await c.repository.ListMembershipsByUserID(userId))[0].TeamID;
  await c.db.insert(tasks).values({
    id: taskId,
    team_id: teamId,
    title: "Weekly",
    type: "weekly",
    penalty_points: 1,
    required_completions_per_week: 1,
    sort_key: 100,
    created_at: created,
    updated_at: created,
  });
  const requirements = Array.from({ length: 700 }, (_, i) => ({
    week: addDays("2015-01-05", i * 7),
    count: (i % 7) + 1,
  }));
  await c.db.run(sql`INSERT INTO task_weekly_requirements
    SELECT ${taskId},json_extract(value,'$.week'),json_extract(value,'$.count')
    FROM json_each(${JSON.stringify(requirements)})`);
});

afterAll(async () => {
  await c?.close();
});

it("updates rows and counts expired reminders without returning their contents", async () => {
  await c.db.run(sql`INSERT INTO reminders
    (id, team_id, title, kind, start_date, created_at, updated_at)
    VALUES
      ('expired-a', ${teamId}, 'A', 'one_time', '2026-09-26', ${created}, ${created}),
      ('expired-b', ${teamId}, 'B', 'one_time', '2026-09-27', ${created}, ${created})`);
  const observed = observedDatabase();
  const repo = observed.repository.forMember(teamId, userId);
  await expect(
    repo.UpdateTask({ ID: "missing", Title: "Updated", UpdatedAt: created }),
  ).rejects.toMatchObject({
    status: 409,
    code: "task_changed",
  });
  await repo.UpdateReminder({ ID: "expired-a", Title: "Updated", UpdatedAt: created });
  const removeExpired = () =>
    repo.DeleteExpiredOneTimeRemindersByTeam({ TeamID: teamId, StartDate: week });
  expect(await removeExpired()).toBe(2);
  expect(await removeExpired()).toBe(0);
  expect(observed.statements).toHaveLength(4);
  for (const statement of observed.statements) expect(statement).not.toMatch(/\breturning\b/i);
});

it("reads only the current and next weekly settings instead of the entire history", async () => {
  const observed = observedDatabase();
  const repository = observed.repository.forMember(teamId, userId);
  const all = await repository.GetTaskByID(taskId);
  expect(all.WeeklyRequirements).toHaveLength(700);
  const window = { fromWeek: week, includeNext: true };
  for (const row of [
    await repository.GetTaskByID(taskId, window),
    ...(await repository.ListTasksByTeamID(teamId, window)),
  ]) {
    expect(row.WeeklyRequirements?.length).toBe(2);
    expect(row.WeeklyRequirements?.map((entry) => entry.effectiveWeek)).toEqual([
      week,
      "2026-10-05",
    ]);
    expect(requiredForWeek(row, week)).toBe(requiredForWeek(all, week));
  }
  const { query, parameters } = observed.statement();
  const result = await c.binding
    .prepare(query)
    .bind(...parameters)
    .all();
  // Count actual D1 reads so bounded output cannot hide a full history scan.
  expect(result.meta.rows_read).toBeLessThan(100);
});

it("keeps the baseline and only the changes needed by a historical month", async () => {
  const repository = c.repository.forMember(teamId, userId);
  const all = await repository.GetTaskByID(taskId);
  const [row] = await repository.ListTasksForMonthlyStatusByTeam({
    TeamID: teamId,
    DeletedAt: midnightJST("2026-09-01"),
    CreatedAt: midnightJST("2026-10-01"),
    RequirementWindow: { fromWeek: "2026-08-31", beforeWeek: "2026-10-01" },
  });
  expect(row.WeeklyRequirements?.length).toBe(5);
  expect(row.WeeklyRequirements?.map((entry) => entry.effectiveWeek)).toEqual([
    "2026-08-31",
    "2026-09-07",
    "2026-09-14",
    "2026-09-21",
    "2026-09-28",
  ]);
  for (let date = "2026-08-31"; date < "2026-10-01"; date = addDays(date, 7))
    expect(requiredForWeek(row, date)).toBe(requiredForWeek(all, date));
  const [push] = await repository.ListTasksEffectiveForCloseByTeamAndType({
    TeamID: teamId,
    Type: "weekly",
    CreatedAt: midnightJST("2026-09-29"),
    RequirementWindow: { fromWeek: week },
  });
  expect(push.WeeklyRequirements).toHaveLength(1);
  expect(requiredForWeek(push, week)).toBe(requiredForWeek(all, week));
});

it("keeps the initial count before the first setting and denies another team with a window", async () => {
  const repository = c.repository.forMember(teamId, userId);
  const row = await repository.GetTaskByID(taskId, { fromWeek: "2014-12-29" });
  expect(row.WeeklyRequirements).toEqual([]);
  expect(requiredForWeek(row, "2014-12-29")).toBe(1);
  expect(await repository.ListTasksByTeamID("another-team", { fromWeek: week })).toEqual([]);
});

it("materializes reorder ranks once and uses an indexed join for a large list", async () => {
  const ids = Array.from({ length: 800 }, (_, i) => `performance-daily-${i}`);
  await c.db.run(sql`INSERT INTO tasks
    (id,team_id,title,type,penalty_points,required_completions_per_week,sort_key,created_at,updated_at)
    SELECT value,${teamId},value,'daily',0,1,(CAST(key AS INTEGER)+1)*100,${created},${created}
    FROM json_each(${JSON.stringify(ids)})`);
  const dailyTaskOrder = async () =>
    (await c.repository.ListTasksByTeamID(teamId))
      .filter((task) => task.Type === "daily")
      .map((task) => task.ID);
  const observed = observedDatabase();
  await observed.repository.forMember(teamId, userId).Reorder({
    teamId,
    type: "daily",
    ids: [...ids].reverse(),
    now: created,
  });
  const { query, parameters } = observed.statement();
  expect(query).not.toMatch(/\breturning\b/i);
  const plan = await c.binding
    .prepare(`EXPLAIN QUERY PLAN ${query}`)
    .bind(...parameters)
    .all<{ detail: string }>();
  const details = plan.results.map((row) => row.detail);
  expect(details.some((detail) => /MATERIALIZE requested/.test(detail))).toBe(true);
  expect(details.some((detail) => /SEARCH requested USING AUTOMATIC.*INDEX/.test(detail))).toBe(
    true,
  );
  expect(await dailyTaskOrder()).toEqual([...ids].reverse());
  await expect(
    observed.repository.forMember(teamId, userId).Reorder({
      teamId,
      type: "daily",
      ids: ids.map(() => ids[0]),
      now: created,
    }),
  ).rejects.toMatchObject({ status: 409 });
  expect(await dailyTaskOrder()).toEqual([...ids].reverse());
});

it("saves or clears 500 daily completions with a fixed number of statements", async () => {
  const ids = Array.from({ length: 500 }, (_, i) => `bulk-${i}`);
  await c.db.run(sql`INSERT INTO tasks
    (id,team_id,title,type,penalty_points,required_completions_per_week,sort_key,created_at,updated_at)
    SELECT value,${teamId},value,'daily',0,1,key+1,${created},${created}
    FROM json_each(${JSON.stringify(ids)})`);
  const targetDate = "2026-10-03";
  const context = { userId, now: new Date("2026-10-02T15:00:00Z"), vapidPublicKey: "" };
  const observed = observedDatabase();
  const run = async (action: string) => {
    observed.statements.length = 0;
    const input = operationSchema.parse({
      operation: "postDailyTaskCompletions",
      body: { action, taskIds: ids, targetDate },
    });
    const result = await executeOperation(observed.repository, input, context);
    expect(responseSchemas.postDailyTaskCompletions.parse(result.data)).toEqual({
      skippedTaskIds: [],
    });
    expect(result.changedTeams).toEqual([teamId]);
    expect(result.completionMonth).toBe("2026-10");
    // Membership resolution, write, eligible IDs, final access check.
    expect(observed.statements).toHaveLength(4);
    return c.repository.ListTaskCompletionDailyByTeamAndDate({
      TeamID: teamId,
      TargetDate: targetDate,
    });
  };
  expect(await run("complete")).toHaveLength(ids.length);
  expect(await run("incomplete")).toHaveLength(0);
});

it("reads penalty totals without querying tasks or completion history", async () => {
  const observed = observedDatabase();
  const context = { userId, now: new Date("2026-10-05T00:00:00Z"), vapidPublicKey: "" };
  const month = "2026-09";
  const input = operationSchema.parse({ operation: "getMonthlyPenaltyTotals", params: { month } });
  const result = await executeOperation(observed.repository, input, context);
  expect(result.changedTeams).toEqual([]);
  expect(result.data).not.toHaveProperty("taskStatusByDate");
  expect(observed.statements.join(" ")).not.toMatch(
    /\btasks\b|task_completion|task_weekly_requirements/i,
  );
  const full = await executeOperation(
    c.repository,
    { operation: "getPenaltySummaryMonthly", params: { month } },
    context,
  );
  expect(responseSchemas.getMonthlyPenaltyTotals.parse(full.data)).toEqual(result.data);
});

it("keeps unrelated history out of lists and scans task lifetimes once for close candidates", async () => {
  const id = "history-member";
  await c.db.insert(user).values({ id, name: "History", email: "history@example.com" });
  await provisionUser(c.repository, id, new Date(created));
  const team = (await c.repository.ListMembershipsByUserID(id))[0].TeamID;
  const observed = observedDatabase();
  const repo = observed.repository.forMember(team, id);
  const history = Array.from({ length: 1000 }, (_, i) => `history-${i}`);
  await c.db.run(sql`INSERT INTO tasks
    (id,team_id,title,type,penalty_points,required_completions_per_week,sort_key,created_at,updated_at,deleted_at)
    SELECT value,${team},value,'daily',1,1,key+1,${created},${created},'2015-01-31T14:59:59.999Z'
    FROM json_each(${JSON.stringify(history)})`);
  await c.db.run(sql`INSERT INTO penalty_rules (id,team_id,name,threshold,created_at,updated_at)
    SELECT value,${teamId},value,key+1,${created},${created} FROM json_each(${JSON.stringify(history)})`);
  const readVolume = async () => {
    const { query, parameters } = observed.statement();
    return (
      await c.binding
        .prepare(query)
        .bind(...parameters)
        .all()
    ).meta.rows_read;
  };
  expect(await repo.ListPenaltyRulesByTeamID(team)).toEqual([]);
  expect(await readVolume()).toBeLessThan(history.length);
  expect(await repo.ListTasksByTeamID(team)).toEqual([]);
  expect(await readVolume()).toBeLessThan(history.length);
  expect(
    await repo.ListTasksForMonthlyStatusByTeam({
      TeamID: team,
      DeletedAt: midnightJST("2026-09-01"),
      CreatedAt: midnightJST("2026-10-01"),
    }),
  ).toEqual([]);
  expect(await readVolume()).toBeLessThan(history.length);

  const candidate = () =>
    repo.FindOldestMonthCloseCandidate({ TeamID: team, CurrentMonthStart: "2026-10-01" });
  expect(await candidate()).toEqual({ MonthStart: "2015-01-01", PendingMonthCount: 1 });
  // 141 months with a long gap. Re-scanning the 1,000 tasks for each month would exceed 140k reads.
  expect(await readVolume()).toBeLessThan(history.length * 10);
  await c.db.run(sql`INSERT INTO monthly_penalty_summaries VALUES (${team},'2015-01-01',0,0,1)`);
  await expect(candidate()).rejects.toMatchObject({ status: 404 });
  await c.db.run(sql`INSERT INTO tasks
    (id,team_id,title,type,penalty_points,required_completions_per_week,sort_key,created_at,updated_at,deleted_at)
    VALUES
      ('long',${team},'Long','daily',1,1,1,${midnightJST("2026-03-01")},${created},${midnightJST("2026-06-01")}),
      ('short',${team},'Short','daily',1,1,2,${midnightJST("2026-04-01")},${created},${midnightJST("2026-04-02")}),
      ('live',${team},'Live','daily',1,1,3,${midnightJST("2026-08-01")},${created},NULL)`);
  // March through June inclusive, July gap, August and September.
  expect(await candidate()).toEqual({ MonthStart: "2026-03-01", PendingMonthCount: 6 });
  await repo.RecalculateMonth({ teamId: team, month: "2026-05", ensureCoverage: true });
  expect(observed.batchReads()).toBeLessThan(history.length);
  // Deletion exactly at the end of May still includes the final daily penalty.
  expect(
    await repo.GetMonthlyPenaltySummary({ TeamID: team, MonthStart: "2026-05-01" }),
  ).toMatchObject({ DailyPenaltyTotal: 31, WeeklyPenaltyTotal: 0 });
});

it("prepends tasks without shifting existing keys until the first key is exhausted", async () => {
  const repo = c.repository.forMember(teamId, userId);
  const add = (id: string) =>
    repo.CreateTask({
      ID: id,
      TeamID: teamId,
      Title: id,
      Notes: null,
      Type: "weekly",
      PenaltyPoints: 1,
      AssigneeUserID: "",
      RequiredCompletionsPerWeek: 1,
      SortKey: 100,
      CreatedAt: created,
      UpdatedAt: created,
    });
  const original = (await repo.GetTaskByID(taskId)).SortKey;
  await add("prepend-a");
  expect((await repo.GetTaskByID(taskId)).SortKey).toBe(original);
  await c.db.run(sql`UPDATE tasks SET sort_key=1 WHERE id='prepend-a'`);
  await add("prepend-b");
  const shifted = (await repo.GetTaskByID(taskId)).SortKey;
  expect(shifted).toBeGreaterThan(original);
  await add("prepend-c");
  expect((await repo.GetTaskByID(taskId)).SortKey).toBe(shifted);
  const ordered = (await repo.ListTasksByTeamID(teamId)).filter((task) => task.Type === "weekly");
  expect(ordered.map((task) => task.ID)).toEqual(["prepend-c", "prepend-b", "prepend-a", taskId]);
});

it("reads only the reordered type and only IDs and types before saving", async () => {
  const id = crypto.randomUUID();
  await c.db.insert(user).values({ id, name: "Reorder", email: id + "@example.com" });
  await provisionUser(c.repository, id, new Date(created));
  const team = (await c.repository.ListMembershipsByUserID(id))[0].TeamID;
  const daily = ["order-a", "order-b", "order-c"];
  const weekly = Array.from({ length: 200 }, (_, i) => "week-other-" + i);
  for (const [type, ids] of [
    ["daily", daily],
    ["weekly", weekly],
  ] as const) {
    await c.db.run(sql`INSERT INTO tasks
    (id,team_id,title,type,penalty_points,required_completions_per_week,sort_key,created_at,updated_at)
    SELECT value,${team},value,${type},0,1,(CAST(key AS INTEGER)+1)*100,${created},${created}
    FROM json_each(${JSON.stringify(ids)})`);
  }
  const observed = observedDatabase();
  const repo = observed.repository.forMember(team, id);
  expect(await repo.ListReorderGroup(team, taskId)).toEqual([]);
  const group = await repo.ListReorderGroup(team, daily[0]);
  expect(group).toEqual(expect.arrayContaining(daily.map((ID) => ({ ID, Type: "daily" }))));
  expect(group).toHaveLength(3);
  expect(
    await repo.ListTasksByTeamID(team, { fromWeek: week, includeNext: true }, "daily"),
  ).toHaveLength(3);
  observed.statements.length = 0;
  const reorder = (taskIds: string[]) =>
    executeOperation(
      observed.repository,
      operationSchema.parse({ operation: "postTasksReorder", body: { taskIds } }),
      { userId: id, now: new Date("2026-10-03T03:00:00Z"), vapidPublicKey: "" },
    );
  const reversed = [...daily].reverse();
  const result = await reorder(reversed);
  expect(responseSchemas.postTasksReorder.parse(result.data).items.map((t) => t.id)).toEqual(
    reversed,
  );
  expect(observed.statements).toHaveLength(5);
  expect(observed.statements[1]).not.toMatch(/weekly_requirements|title|notes/i);
  expect(observed.statements[3]).toMatch(/"tasks"\."type"\s*=\s*\?/i);
  await expect(reorder([taskId])).rejects.toMatchObject({ status: 404 });
  await expect(reorder([daily[0], weekly[0], daily[1]])).rejects.toMatchObject({ status: 400 });
  await expect(reorder([daily[0], daily[0], daily[1]])).rejects.toMatchObject({ status: 400 });
});

it.each(["day", "week"] as const)(
  "uses three statements to close an open %s without filling or rewriting triggered rules",
  async (scope) => {
    const observed = observedDatabase();
    const date = "2024-03-04";
    expect(await observed.repository.ClosePeriod(teamId, scope, date)).toBe(true);
    expect(observed.statements).toHaveLength(3);
    expect(observed.statements.join(" ")).not.toMatch(
      /monthly_penalty_summary_triggered_rules|json_each/i,
    );
    expect(await observed.repository.ClosePeriod(teamId, scope, date)).toBe(false);
  },
);
