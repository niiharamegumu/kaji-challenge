import type { Repository, ListActivePushSubscriptionsByTeamIDRow } from "./ports";
import { addDays, todayJST, weekday, weekStart } from "../domain/dates";
import { requiredForWeek } from "../domain/task-requirements";
export const crons = {
  day: "5 15 * * *",
  daily_2100: "0 12 * * *",
  weekly_prev_sat_1900: "0 10 * * SAT",
  weekly_due_sun_1000: "0 1 * * SUN",
} as const;
type PushSlot = "daily_2100" | "weekly_prev_sat_1900" | "weekly_due_sun_1000";
interface PushPayload {
  title: string;
  body: string;
  tag: string;
  url: string;
  teamId: string;
  slotKind: PushSlot;
}
export interface DeliveryPort {
  claim(
    subscription: ListActivePushSubscriptionsByTeamIDRow,
    slot: PushSlot,
    date: string,
  ): Promise<string | null>;
  send(
    subscription: ListActivePushSubscriptionsByTeamIDRow,
    payload: PushPayload,
  ): Promise<"sent" | "expired">;
  finish(
    subscription: ListActivePushSubscriptionsByTeamIDRow,
    slot: PushSlot,
    date: string,
    claim: string,
  ): Promise<void>;
}
export async function closeOutstanding(
  repository: Repository,
  scope: "day" | "week",
  now: Date,
  notify: (teamId: string) => Promise<void> = async () => {},
) {
  const today = todayJST(now);
  const daysPerPeriod = scope === "day" ? 1 : 7;
  const last = scope === "day" ? addDays(today, -1) : addDays(weekStart(today), -7);
  let periods = 0;
  const failures = new Set<string>();
  for (const teamId of await repository.ListTeamIDsForClose()) {
    let changed = false;
    try {
      if (
        scope === "day" &&
        (await repository.DeleteExpiredOneTimeRemindersByTeam({ TeamID: teamId, StartDate: today }))
      )
        changed = true;
      const createdAt = await repository.GetEarliestTaskCreatedAtByTeam(teamId);
      const firstDay = createdAt ? todayJST(new Date(createdAt)) : null;
      const gaps = await repository.ListCloseRunGaps({
        TeamID: teamId,
        Scope: scope,
        FirstTaskPeriod: firstDay && scope === "week" ? weekStart(firstDay) : firstDay,
        LastDuePeriod: last,
      });
      for (const { StartDate, EndDate } of gaps) {
        for (let date = StartDate; date <= EndDate; date = addDays(date, daysPerPeriod)) {
          const closed = await repository.ClosePeriod(teamId, scope, date);
          if (closed) {
            periods++;
            changed = true;
          }
        }
      }
    } catch {
      failures.add(teamId);
    } finally {
      // Earlier batches remain committed if a later period fails. Sync those changes once.
      if (changed)
        try {
          await notify(teamId);
        } catch {
          failures.add(teamId);
        }
    }
  }
  console.info(JSON.stringify({ event: "close_run", scope, periods, failedTeams: [...failures] }));
  if (failures.size) throw new Error(`Closing failed for ${failures.size} teams`);
}

export async function closeScheduledPeriods(
  repository: Repository,
  scheduledTime: Date,
  notify: (teamId: string) => Promise<void>,
) {
  const scopes: ("day" | "week")[] = ["day"];
  if (weekday(todayJST(scheduledTime)) === 1) scopes.push("week");

  const failures: Error[] = [];
  for (const scope of scopes) {
    try {
      await closeOutstanding(repository, scope, scheduledTime, notify);
    } catch (cause) {
      failures.push(new Error(`${scope} close failed`, { cause }));
    }
  }
  if (failures.length)
    throw new AggregateError(failures, failures.map((error) => error.message).join(", "));
}

export function pushMessage(slot: PushSlot, tasks: { title: string; remaining: number }[]) {
  const daily = slot === "daily_2100";
  const parts = tasks
    .slice(0, 3)
    .map((t) => (!daily && t.remaining > 1 ? `${t.title}（あと${t.remaining}回）` : t.title));
  if (tasks.length > 3) parts.push(`ほか${tasks.length - 3}件`);
  return {
    title: `${daily ? "今日" : "今週"}の未完了が${tasks.length}件あります`,
    body: `${daily ? "日間" : "週間"}タスク\n${parts.join("、")}`,
  };
}
/** 配信対象の残り回数を取得する。保存や通知はこの読み取りに含めない。 */
async function loadOutstandingTasks(
  repo: Repository,
  teamId: string,
  daily: boolean,
  today: string,
  now: Date,
) {
  const week = weekStart(today);
  const rows = await repo.ListTasksEffectiveForCloseByTeamAndType({
    TeamID: teamId,
    Type: daily ? "daily" : "weekly",
    CreatedAt: now.toISOString(),
    RequirementWindow: { fromWeek: week },
  });
  if (!rows.length) return [];
  const counts = new Map<string, number>();
  if (daily)
    for (const r of await repo.ListTaskCompletionDailyByTeamAndDate({
      TeamID: teamId,
      TargetDate: today,
    }))
      counts.set(r.TaskID, 1);
  else
    for (const r of await repo.ListTaskCompletionWeeklyCountsByTeamAndWeek({
      TeamID: teamId,
      WeekStart: week,
    }))
      counts.set(r.TaskID, r.CompletionCount);
  return rows
    .map((t) => ({
      title: t.Title,
      remaining: (daily ? 1 : requiredForWeek(t, week)) - (counts.get(t.ID) ?? 0),
    }))
    .filter((t) => t.remaining > 0);
}

export async function notifyOutstanding(
  repository: Repository,
  delivery: DeliveryPort,
  slot: PushSlot,
  now: Date,
) {
  const daily = slot === "daily_2100";
  const today = todayJST(now);
  const date = daily ? today : addDays(weekStart(today), 6);
  let sent = 0;
  let skipped = 0;
  let failed = 0;
  for (const teamId of await repository.ListTeamIDsForPush()) {
    try {
      const tasks = await loadOutstandingTasks(repository, teamId, daily, today, now);
      if (!tasks.length) {
        skipped++;
        continue;
      }
      const payload: PushPayload = {
        ...pushMessage(slot, tasks),
        tag: `team:${teamId}:${slot}:${date}`,
        url: "/",
        teamId,
        slotKind: slot,
      };
      // Workers share the iterator so a slow endpoint does not hold up the next batch.
      // Bound the whole claim/send/finish sequence, including its database requests.
      const recipients = await repository.ListActivePushSubscriptionsByTeamID(teamId);
      const subscriptions = recipients.values();
      await Promise.all(
        Array.from({ length: Math.min(4, recipients.length) }, async () => {
          for (const subscription of subscriptions) {
            try {
              const claim = await delivery.claim(subscription, slot, date);
              if (!claim) {
                skipped++;
                continue;
              }
              const result = await delivery.send(subscription, payload);
              if (result === "expired")
                await repository.DeactivatePushSubscriptionByEndpoint({
                  Endpoint: subscription.Endpoint,
                  UpdatedAt: now.toISOString(),
                });
              await delivery.finish(subscription, slot, date, claim);
              sent++;
            } catch {
              failed++;
            }
          }
        }),
      );
    } catch {
      failed++;
    }
  }
  console.info(JSON.stringify({ event: "push_run", slot, date, sent, skipped, failed }));
  if (failed) throw new Error(`Push failed for ${failed} deliveries or teams`);
}
