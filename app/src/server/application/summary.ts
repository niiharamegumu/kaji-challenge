import type { Repository } from "./ports";
import type * as M from "../../contracts/models";
import * as map from "./mappers";
import { addDays, midnightJST, nextMonth, todayJST, weekday, weekStart } from "../domain/dates";
import { effectiveAt, occurrenceDates, validateReminderRange } from "../domain/rules";
import { invariant } from "../domain/errors";
import { requiredForWeek } from "../domain/task-requirements";

function groupBy<T>(items: T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

async function readSummary(repo: Repository, teamId: string, month: string) {
  try {
    return await repo.GetMonthlyPenaltySummary({ TeamID: teamId, MonthStart: month + "-01" });
  } catch (error) {
    if (!(error instanceof Error) || !("status" in error) || error.status !== 404) throw error;
  }
  return {
    TeamID: teamId,
    MonthStart: month + "-01",
    DailyPenaltyTotal: 0,
    WeeklyPenaltyTotal: 0,
    IsClosed: false,
  };
}
export async function monthCandidate(
  repo: Repository,
  teamId: string,
  now: Date,
): Promise<M.MonthCloseCandidateResponse> {
  try {
    const r = await repo.FindOldestMonthCloseCandidate({
      TeamID: teamId,
      CurrentMonthStart: todayJST(now).slice(0, 7) + "-01",
    });
    const end = addDays(nextMonth(r.MonthStart.slice(0, 7)), -1);
    return {
      candidate: {
        month: r.MonthStart.slice(0, 7),
        dailyThroughDate: end,
        weeklyThroughDate: addDays(end, -weekday(end)),
      },
      pendingMonthCount: r.PendingMonthCount,
    };
  } catch (e) {
    if (e instanceof Error && "status" in e && e.status === 404)
      return { candidate: null, pendingMonthCount: 0 };
    throw e;
  }
}
export async function closeMonth(repo: Repository, teamId: string, month: string, now: Date) {
  invariant(month < todayJST(now).slice(0, 7), "only past months can be closed", 409);
  const summary = await readSummary(repo, teamId, month);
  if (summary.IsClosed) return false;
  const candidate = await monthCandidate(repo, teamId, now);
  invariant(
    candidate.candidate?.month === month,
    "month is not the oldest eligible open month",
    409,
  );
  await repo.RecalculateMonth({ teamId, month, ensureCoverage: true, closeMonth: true });
  return true;
}
export async function reminderDays(
  repo: Repository,
  teamId: string,
  from: string,
  to: string,
  today: string = from,
): Promise<M.ReminderCalendarResponse["days"]> {
  // A past window can become empty after the caller clamps it to the current month.
  if (from > to) return [];
  validateReminderRange(from, to);
  const records = await repo.ListRemindersByTeamID(teamId, { from, to, today });
  // Definitions arrive in creation order (then ID). Sort only the distinct dates.
  const days = new Map<string, M.ReminderOccurrence[]>();
  for (const row of records) {
    const r = map.reminder(row);
    for (const date of occurrenceDates(r, from, to)) {
      const items = days.get(date) ?? [];
      items.push({
        reminderId: r.id,
        date,
        title: r.title,
        notes: r.notes,
        kind: r.kind,
        scheduleType: r.scheduleType,
      });
      days.set(date, items);
    }
  }
  return [...days].sort(([a], [b]) => a.localeCompare(b)).map(([date, items]) => ({ date, items }));
}

export async function reminderOccurrences(
  repo: Repository,
  teamId: string,
  from: string,
  to: string,
  today: string = from,
): Promise<M.ReminderOccurrence[]> {
  const days = await reminderDays(repo, teamId, from, to, today);
  return days.flatMap((day) => day.items);
}
export async function overview(
  repo: Repository,
  teamId: string,
  now: Date,
): Promise<M.TaskOverviewResponse> {
  const today = todayJST(now);
  const start = weekStart(today);
  const month = today.slice(0, 7);
  const [summary, tasks, dailyEntries, weekly, weeklyReminders] = await Promise.all([
    readSummary(repo, teamId, month),
    repo.ListTasksByTeamID(teamId, { fromWeek: start, includeNext: true }),
    repo.ListTaskCompletionDailyByTeamAndDate({
      TeamID: teamId,
      TargetDate: today,
      ActiveOnly: true,
    }),
    repo.ListTaskCompletionWeeklySlotsByTeamAndWeek({
      TeamID: teamId,
      WeekStart: start,
      ActiveOnly: true,
    }),
    reminderOccurrences(repo, teamId, today, addDays(start, 6)),
  ]);
  const daily = new Map(dailyEntries.map((entry) => [entry.TaskID, entry]));
  const weeklyByTask = groupBy(weekly, (entry) => entry.TaskID);
  return {
    month,
    today,
    elapsedDaysInWeek: ((weekday(today) + 6) % 7) + 1,
    monthlyPenaltyTotal: summary.DailyPenaltyTotal + summary.WeeklyPenaltyTotal,
    dailyTasks: tasks
      .filter((t) => t.Type === "daily")
      .map((t) => ({
        task: map.task(t, start),
        completedToday: daily.has(t.ID),
        completedBy: daily.has(t.ID) ? map.actor(daily.get(t.ID)!) : undefined,
      })),
    weeklyTasks: tasks
      .filter((t) => t.Type === "weekly")
      .map((t) => {
        const entries = weeklyByTask.get(t.ID) ?? [];
        const task = map.task(t, start);
        const required = task.requiredCompletionsPerWeek;
        return {
          task,
          weekCompletedCount: entries.length,
          requiredCompletionsPerWeek: required,
          completionSlots: map.slots(required, new Map(entries.map((e) => [e.Slot, map.actor(e)]))),
        };
      }),
    weeklyReminders,
  };
}
export async function monthlyPenaltyTotals(
  repo: Repository,
  teamId: string,
  month: string,
  now: Date,
): Promise<M.MonthlyPenaltyTotals> {
  const summary = await readSummary(repo, teamId, month);
  const total = summary.DailyPenaltyTotal + summary.WeeklyPenaltyTotal;
  const end = midnightJST(nextMonth(month));
  const triggered = summary.IsClosed
    ? await repo.ListTriggeredRuleIDsByMonth({ TeamID: teamId, MonthStart: month + "-01" })
    : (
        await repo.ListPenaltyRulesEffectiveAtByTeamID({
          TeamID: teamId,
          AsOf: now.toISOString() < end ? now.toISOString() : end,
        })
      )
        .filter((r) => r.Threshold <= total)
        .map((r) => r.ID);
  return {
    teamId,
    month,
    dailyPenaltyTotal: summary.DailyPenaltyTotal,
    weeklyPenaltyTotal: summary.WeeklyPenaltyTotal,
    totalPenalty: total,
    isClosed: summary.IsClosed,
    triggeredPenaltyRuleIds: triggered,
  };
}

export async function monthlySummary(
  repo: Repository,
  teamId: string,
  month: string,
  now: Date,
): Promise<M.MonthlyPenaltySummary> {
  const start = month + "-01";
  const end = nextMonth(month);
  const today = todayJST(now);
  // Only weeks with a Sunday in this month are included.
  const fromWeek = weekStart(start);
  const beforeWeek = addDays(end, -6);
  const [summary, tasks, daily, weekly] = await Promise.all([
    monthlyPenaltyTotals(repo, teamId, month, now),
    repo.ListTasksForMonthlyStatusByTeam({
      TeamID: teamId,
      DeletedAt: midnightJST(start),
      CreatedAt: midnightJST(end),
      RequirementWindow: { fromWeek, beforeWeek },
    }),
    repo.ListTaskCompletionDailyByMonthAndTeam({
      TeamID: teamId,
      TargetDate: start,
      BeforeDate: end,
    }),
    repo.ListTaskCompletionWeeklySlotsByMonthAndTeam({
      TeamID: teamId,
      WeekStart: fromWeek,
      BeforeWeekStart: beforeWeek,
    }),
  ]);
  const dailyByTaskAndDate = new Map(
    daily.map((entry) => [`${entry.TaskID}:${entry.TargetDate}`, entry]),
  );
  const weeklyByTaskAndWeek = groupBy(weekly, (entry) => `${entry.TaskID}:${entry.WeekStart}`);
  // 週次は日曜日が当月に入る週だけ表示する。月またぎ週は当月1日の行へ置く。
  const weekByDisplayDate = new Map<string, string>();
  for (let week = fromWeek; week < beforeWeek; week = addDays(week, 7)) {
    weekByDisplayDate.set(week < start ? start : week, week);
  }

  const groups: M.MonthlyTaskStatusGroup[] = [];
  const dailyTasks = tasks.filter((task) => task.Type === "daily");
  const lastDisplayDate = today < end ? today : addDays(end, -1);
  for (let date = lastDisplayDate; date >= start; date = addDays(date, -1)) {
    const items: M.MonthlyTaskStatusItem[] = [];
    const week = weekByDisplayDate.get(date);
    const dailyCutoff = midnightJST(addDays(date, 1));
    const weeklyCutoff = week && midnightJST(addDays(week, 7));
    for (const task of week ? tasks : dailyTasks) {
      const dailyTask = task.Type === "daily";
      const cutoff = dailyTask ? dailyCutoff : weeklyCutoff!;
      if (!effectiveAt({ createdAt: task.CreatedAt, deletedAt: task.DeletedAt }, cutoff)) continue;
      invariant(task.Type === "daily" || task.Type === "weekly", "invalid task type");

      let completed: boolean;
      let completionSlots: M.TaskCompletionSlot[];
      if (dailyTask) {
        const entry = dailyByTaskAndDate.get(`${task.ID}:${date}`);
        completed = !!entry;
        completionSlots = [{ slot: 1, completed, actor: entry && map.actor(entry) }];
      } else {
        const entries = weeklyByTaskAndWeek.get(`${task.ID}:${week}`) ?? [];
        const required = requiredForWeek(task, week!);
        completed = entries.length >= required;
        completionSlots = map.slots(
          required,
          new Map(entries.map((entry) => [entry.Slot, map.actor(entry)])),
        );
      }
      items.push({
        taskId: task.ID,
        title: task.Title,
        notes: task.Notes ?? undefined,
        type: task.Type,
        penaltyPoints: task.PenaltyPoints,
        isDeleted: task.DeletedAt !== null,
        completed,
        completionSlots,
      });
    }
    if (items.length) groups.push({ date, items });
  }
  return { ...summary, taskStatusByDate: groups };
}
