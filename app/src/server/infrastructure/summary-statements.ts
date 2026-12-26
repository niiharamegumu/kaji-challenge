import { sql, and, eq, gte, isNull, lt, or, type SQL } from "drizzle-orm";
import type { Database } from "./database";
import {
  monthlyPenaltySummaries as summaries,
  monthlyPenaltySummaryTriggeredRules as triggered,
  closeRuns,
  penaltyRules,
} from "./schema";
import { addDays, midnightJST, nextMonth, weekStart } from "../domain/dates";
import { requiredForWeekSql } from "./task-requirements";

type SummaryOptions = {
  teamId: string;
  month: string;
  ensureCoverage: boolean;
  closeMonth?: boolean;
  openPeriodOnly?: boolean;
  access: SQL;
};

/** 翌月初の境界ちょうどの追加・削除は、どちらも翌月の変更として扱う。 */
export function penaltyRuleEffectiveBefore(cutoff: string) {
  return and(
    lt(penaltyRules.created_at, cutoff),
    or(isNull(penaltyRules.deleted_at), gte(penaltyRules.deleted_at, cutoff)),
  );
}

/** 日次は当月の日付、週次は日曜日が当月に含まれる週だけを計上する。 */
function monthCoverageDates(start: string, end: string) {
  const dates: { scope: "close_day" | "close_week"; date: string }[] = [];
  for (let date = start; date < end; date = addDays(date, 1)) {
    dates.push({ scope: "close_day", date });
  }
  for (let date = weekStart(start); date < end; date = addDays(date, 7)) {
    const sunday = addDays(date, 6);
    if (sunday >= start && sunday < end) dates.push({ scope: "close_week", date });
  }
  return dates;
}

/** 保存・再集計・ルール更新を呼出元のD1 batchへ組み込み、同じcommitで確定する。 */
export function summaryStatements(db: Database, options: SummaryOptions) {
  const { teamId, month, ensureCoverage, closeMonth = false, access } = options;
  const start = month + "-01";
  const end = nextMonth(month);

  // 月次締めの再実行では確定済みの集計を変えない。最後のSQLでclosedにする。
  const allowed = closeMonth
    ? sql`${access} AND NOT EXISTS (
        SELECT 1 FROM monthly_penalty_summaries
        WHERE team_id = ${teamId} AND month_start = ${start} AND is_closed = 1
      )`
    : access;
  const summaryScope = and(
    eq(summaries.team_id, teamId),
    eq(summaries.month_start, start),
    allowed,
  );

  const createSummary = db
    .insert(summaries)
    .select(sql`SELECT ${teamId}, ${start}, 0, 0, 0 WHERE ${allowed}`)
    .onConflictDoNothing();

  // 日付ごとにSQLを増やさず、月内の不足した締め記録を1文で補う。
  const fillCloseRuns = () =>
    db
      .insert(closeRuns)
      .select(sql`
      SELECT ${teamId}, json_extract(value, '$.scope'), json_extract(value, '$.date'),
             strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      FROM json_each(${JSON.stringify(monthCoverageDates(start, end))})
      WHERE ${allowed}
    `)
      .onConflictDoNothing();

  // JSTの期間終了時点で有効な家事だけを対象に、DBの現在の完了記録から再計算する。
  const penaltyBase = (type: "daily" | "weekly") => {
    const daily = type === "daily";
    // Compute each cutoff once. Use two disjoint index ranges to keep earlier
    // deletions out of the period × task join, including for crossing weeks.
    const candidates = sql`SELECT id, created_at, deleted_at, penalty_points, required_completions_per_week
      FROM tasks WHERE team_id = ${teamId} AND type = ${type}`;
    return sql`
      WITH periods AS MATERIALIZED (
        SELECT target_date, strftime('%Y-%m-%dT%H:%M:%fZ', target_date,
          ${daily ? "+1 day" : "+7 days"}, '-9 hours') AS cutoff
        FROM close_runs
        WHERE team_id = ${teamId} AND scope = ${daily ? "close_day" : "close_week"}
          AND target_date >= ${daily ? start : addDays(start, -6)}
          AND target_date < ${daily ? end : addDays(end, -6)}
      ), candidates AS MATERIALIZED (
        ${candidates} AND deleted_at IS NULL
        UNION ALL
        ${candidates} AND deleted_at >= ${midnightJST(start)}
      )
      SELECT COALESCE(SUM(t.penalty_points), 0)
      FROM periods c JOIN candidates t ON t.created_at < c.cutoff
      WHERE (t.deleted_at IS NULL OR t.deleted_at >= c.cutoff)
    `;
  };
  const dailyPenalty = sql`(
    ${penaltyBase("daily")}
      AND NOT EXISTS (
        SELECT 1 FROM task_completion_daily d
        WHERE d.task_id = t.id AND d.target_date = c.target_date
      )
  )`;
  const weeklyPenalty = sql`(
    ${penaltyBase("weekly")}
      AND (
        SELECT COUNT(*) FROM task_completion_weekly_entries w
        WHERE w.task_id = t.id AND w.week_start = c.target_date
      ) < ${requiredForWeekSql(sql`t.id`, sql`t.required_completions_per_week`, sql`c.target_date`)}
  )`;
  const updateTotals = db
    .update(summaries)
    .set({ daily_penalty_total: dailyPenalty, weekly_penalty_total: weeklyPenalty })
    .where(summaryScope);

  // 定期締めでは呼び出し側が期間を登録済みで、締め済みの月は更新対象外。
  if (options.openPeriodOnly) return [createSummary, updateTotals] as const;

  // 未締めの月は表示時にルールを評価する。締める月と締め済みの過去修正だけ保存する。
  const clearTriggeredRules = db.delete(triggered).where(sql`
    team_id = ${teamId} AND month_start = ${start} AND ${allowed}
    AND EXISTS (
      SELECT 1 FROM monthly_penalty_summaries
      WHERE team_id = ${teamId} AND month_start = ${start}
        AND (is_closed = 1 OR ${closeMonth ? 1 : 0})
    )
  `);
  const insertTriggeredRules = db
    .insert(triggered)
    .select(sql`
      SELECT s.team_id, s.month_start, penalty_rules.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      FROM penalty_rules
      JOIN monthly_penalty_summaries s ON s.team_id = penalty_rules.team_id
      WHERE s.team_id = ${teamId} AND s.month_start = ${start}
        AND (s.is_closed = 1 OR ${closeMonth ? 1 : 0})
        AND ${penaltyRuleEffectiveBefore(midnightJST(end))}
        AND penalty_rules.threshold <= s.daily_penalty_total + s.weekly_penalty_total
        AND ${allowed}
    `)
    .onConflictDoNothing();

  const statements = [
    createSummary,
    ...(ensureCoverage ? [fillCloseRuns()] : []),
    updateTotals,
    clearTriggeredRules,
    insertTriggeredRules,
  ] as const;
  if (!closeMonth) return statements;

  const markClosed = db.update(summaries).set({ is_closed: 1 }).where(summaryScope);
  return [...statements, markClosed] as const;
}
