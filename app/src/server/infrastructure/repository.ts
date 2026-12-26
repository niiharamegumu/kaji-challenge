import {
  and,
  eq,
  ne,
  lt,
  lte,
  gte,
  or,
  isNull,
  inArray,
  exists,
  desc,
  count,
  sql,
  type SQLWrapper,
  type SQL,
} from "drizzle-orm";
import type * as P from "../application/ports";
import { AppError } from "../domain/errors";
import { addDays, midnightJST, todayJST, weekStart } from "../domain/dates";
import type { WeeklyRequirement } from "../domain/task-requirements";
import { requiredForWeekSql } from "./task-requirements";
import { summaryStatements } from "./summary-statements";
import type { Database } from "./database";
import { user } from "./auth-schema";
import {
  teams,
  teamMembers,
  tasks,
  taskWeeklyRequirements,
  taskCompletionDaily,
  taskCompletionWeeklyEntries,
  inviteCodes,
  reminders,
  penaltyRules,
  monthlyPenaltySummaries,
  monthlyPenaltySummaryTriggeredRules,
  closeRuns,
  pushSubscriptions,
} from "./schema";

function required<T>(rows: T[], operation: string): T {
  if (!rows[0]) throw new AppError(404, "not_found", `${operation}: not found`);
  return rows[0];
}
type AccessState = { authenticated: number; member: number };
function requireAccess(row: AccessState | undefined): asserts row is AccessState {
  if (!row?.authenticated) throw new AppError(401, "unauthorized", "認証が失効しています。");
  if (!row.member) throw new AppError(403, "forbidden", "所属が変わりました。再取得してください。");
}
const emptyText = (column: SQLWrapper) => sql<string>`COALESCE(${column}, '')`;
const iso = (column: SQLWrapper) =>
  sql<string>`${column}`.mapWith((value: string) => new Date(value).toISOString());
const nullableIso = (column: SQLWrapper) =>
  sql<string | null>`${column}`.mapWith((value: string | null) =>
    value === null ? null : new Date(value).toISOString(),
  );
const effectiveName = sql<string>`COALESCE(NULLIF(${user.nickname}, ''), ${user.name}, '')`;
const inviteFields = {
  Code: inviteCodes.code,
  TeamID: inviteCodes.team_id,
  ExpiresAt: iso(inviteCodes.expires_at),
  CreatedAt: iso(inviteCodes.created_at),
};
function weeklyRequirements(window?: P.WeeklyRequirementWindow) {
  // Separate indexed lookups keep older settings out of the JSON projection. An OR
  // over the full history would still visit all historical rows for each task.
  const rows = window
    ? sql`SELECT effective_week, required_completions_per_week
        FROM task_weekly_requirements WHERE task_id=${tasks.id}
          AND effective_week=(SELECT effective_week FROM task_weekly_requirements
            WHERE task_id=${tasks.id} AND effective_week<=${window.fromWeek}
            ORDER BY effective_week DESC LIMIT 1)
        ${
          window.beforeWeek
            ? sql`UNION ALL
          SELECT effective_week, required_completions_per_week FROM task_weekly_requirements
          WHERE task_id=${tasks.id} AND effective_week>${window.fromWeek}
            AND effective_week<${window.beforeWeek}`
            : sql``
        }
        ${
          window.includeNext
            ? sql`UNION ALL
          SELECT effective_week, required_completions_per_week FROM task_weekly_requirements
          WHERE task_id=${tasks.id} AND effective_week=(
            SELECT effective_week FROM task_weekly_requirements
            WHERE task_id=${tasks.id} AND effective_week>=${window.beforeWeek ?? window.fromWeek}
              AND effective_week>${window.fromWeek}
            ORDER BY effective_week LIMIT 1)`
            : sql``
        }`
    : sql`SELECT effective_week, required_completions_per_week
        FROM task_weekly_requirements WHERE task_id=${tasks.id}`;
  return sql<string>`CASE WHEN ${tasks.type}='weekly' THEN (
    SELECT json_group_array(json_object('effectiveWeek', r.effective_week,
      'requiredCompletionsPerWeek', r.required_completions_per_week))
    FROM (${rows}) r
  ) ELSE '[]' END`.mapWith((value: string): WeeklyRequirement[] =>
    value === "[]" ? [] : JSON.parse(value),
  );
}
const monthlyTaskFields = {
  ID: tasks.id,
  Title: tasks.title,
  Notes: tasks.notes,
  Type: tasks.type,
  PenaltyPoints: tasks.penalty_points,
  RequiredCompletionsPerWeek: tasks.required_completions_per_week,
  SortKey: tasks.sort_key,
  CreatedAt: iso(tasks.created_at),
  DeletedAt: nullableIso(tasks.deleted_at),
};
const taskFields = {
  ...monthlyTaskFields,
  TeamID: tasks.team_id,
  AssigneeUserID: emptyText(tasks.assignee_user_id),
  UpdatedAt: iso(tasks.updated_at),
};
const pushFields = {
  ID: pushSubscriptions.id,
  TeamID: pushSubscriptions.team_id,
  UserID: pushSubscriptions.user_id,
  Endpoint: pushSubscriptions.endpoint,
  P256dh: pushSubscriptions.p256dh,
  Auth: pushSubscriptions.auth,
  UserAgent: emptyText(pushSubscriptions.user_agent),
  Platform: pushSubscriptions.platform,
  IsActive: sql<boolean>`${pushSubscriptions.is_active}`.mapWith(Boolean),
  LastSeenAt: iso(pushSubscriptions.last_seen_at),
  CreatedAt: iso(pushSubscriptions.created_at),
  UpdatedAt: iso(pushSubscriptions.updated_at),
};
const reminderFields = {
  ID: reminders.id,
  TeamID: reminders.team_id,
  Title: reminders.title,
  Notes: reminders.notes,
  Kind: reminders.kind,
  ScheduleType: reminders.schedule_type,
  StartDate: reminders.start_date,
  EndDate: reminders.end_date,
  CreatedAt: iso(reminders.created_at),
  UpdatedAt: iso(reminders.updated_at),
};
const penaltyFields = {
  ID: penaltyRules.id,
  TeamID: penaltyRules.team_id,
  Threshold: penaltyRules.threshold,
  Name: penaltyRules.name,
  Description: penaltyRules.description,
  DeletedAt: nullableIso(penaltyRules.deleted_at),
  CreatedAt: iso(penaltyRules.created_at),
  UpdatedAt: iso(penaltyRules.updated_at),
};

export class D1Repository implements P.Repository {
  constructor(
    private readonly db: Database,
    private readonly member?: { teamId: string; userId: string },
    private readonly authorization?: { sessionId: string; userId: string },
  ) {}
  forSession(userId: string, sessionId: string): P.Repository {
    if (this.member || this.authorization) throw new AppError(403, "forbidden", "Already scoped");
    return new D1Repository(this.db, undefined, { userId, sessionId });
  }
  forMember(teamId: string, userId: string): P.Repository {
    if (this.member && (this.member.teamId !== teamId || this.member.userId !== userId))
      throw new AppError(403, "forbidden", "Cannot change repository identity");
    return new D1Repository(this.db, { teamId, userId }, this.authorization);
  }
  private membershipAccess() {
    return this.member
      ? sql`EXISTS (SELECT 1 FROM team_members WHERE team_id=${this.member.teamId} AND user_id=${this.member.userId})`
      : sql`1`;
  }
  private authentication() {
    if (!this.authorization) return sql`1`;
    const authorization = this.authorization;
    const actor = this.member ? sql`${this.member.userId}=${authorization.userId}` : sql`1`;
    return sql`(${actor}) AND EXISTS (
      SELECT 1 FROM auth_session WHERE id=${authorization.sessionId} AND user_id=${authorization.userId}
        AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
    )`;
  }
  private access() {
    return sql`(${this.membershipAccess()}) AND (${this.authentication()})`;
  }
  private identityAccess(userId: string | SQLWrapper) {
    const actor = this.authorization?.userId ?? this.member?.userId;
    return sql`(${this.authentication()}) AND (${actor === undefined ? sql`1` : sql`${userId}=${actor}`})`;
  }
  private teamAccess(teamId: string | SQLWrapper) {
    // Authenticated requests resolve membership before team data access. Only trusted
    // jobs/bootstrap use the unscoped repository to span teams.
    return and(
      this.access(),
      this.member ? sql`${teamId}=${this.member.teamId}` : this.authorization ? sql`0` : sql`1`,
    )!;
  }
  private requireSystemAccess() {
    if (this.member || this.authorization)
      throw new AppError(403, "forbidden", "System operation required");
  }
  async assertAccess(): Promise<void> {
    const row = await this.db.get<AccessState>(sql`
      SELECT ${this.authentication()} AS authenticated, ${this.membershipAccess()} AS member
    `);
    requireAccess(row);
  }
  async ResolveMembershipByUserID(userID: string): Promise<P.ListMembershipsByUserIDRow> {
    const actor = this.authorization?.userId ?? this.member?.userId;
    const row = await this.db.get<
      AccessState & { TeamID: string | null; Role: string | null; TeamName: string | null }
    >(sql`
      SELECT access.authenticated, access.member,
        teams.id AS TeamID, membership.role AS Role, teams.name AS TeamName
      FROM (
        SELECT ${this.authentication()} AS authenticated, ${this.membershipAccess()} AS member
      ) AS access
      LEFT JOIN team_members AS membership ON access.authenticated AND access.member
        AND membership.user_id=${userID}
        AND ${actor === undefined ? sql`1` : sql`membership.user_id=${actor}`}
      LEFT JOIN teams ON teams.id=membership.team_id
    `);
    // Preserve an error row even when authentication or a fixed membership is gone.
    // The guarded join exposes no membership fields unless both checks pass.
    requireAccess(row);
    if (row.TeamID === null || row.Role === null || row.TeamName === null)
      throw new AppError(403, "forbidden", "user has no team membership");
    return { TeamID: row.TeamID, Role: row.Role, TeamName: row.TeamName };
  }
  // Separate index ranges for live and recently deleted tasks. A single OR
  // scans the entire team's history for each of the three monthly queries.
  private taskIdsActiveSince(teamId: string, since: string | null, type?: "daily" | "weekly") {
    const ids = (deletion: SQL) =>
      this.db
        .select({ id: tasks.id })
        .from(tasks)
        .where(
          and(
            eq(tasks.team_id, teamId),
            this.teamAccess(tasks.team_id),
            type && eq(tasks.type, type),
            deletion,
          ),
        );
    const active = ids(isNull(tasks.deleted_at));
    return since === null ? active : active.unionAll(ids(gte(tasks.deleted_at, since)));
  }

  async ListTaskCompletionDailyByMonthAndTeam(
    arg: P.ListTaskCompletionDailyByMonthAndTeamParams,
  ): Promise<P.ListTaskCompletionDailyByMonthAndTeamRow[]> {
    return this.db
      .select({
        TaskID: taskCompletionDaily.task_id,
        CompletedByUserID: emptyText(taskCompletionDaily.completed_by_user_id),
        CompletedByEffectiveName: effectiveName,
        CompletedByColorHex: user.colorHex,
        TargetDate: taskCompletionDaily.target_date,
      })
      .from(taskCompletionDaily)
      .leftJoin(user, eq(user.id, taskCompletionDaily.completed_by_user_id))
      .where(
        and(
          inArray(
            taskCompletionDaily.task_id,
            this.taskIdsActiveSince(arg.TeamID, midnightJST(arg.TargetDate), "daily"),
          ),
          gte(taskCompletionDaily.target_date, arg.TargetDate),
          lt(taskCompletionDaily.target_date, arg.BeforeDate),
        ),
      )
      .orderBy(taskCompletionDaily.target_date, taskCompletionDaily.task_id);
  }
  async ListTaskCompletionDailyByTeamAndDate(
    arg: P.ListTaskCompletionDailyByTeamAndDateParams,
  ): Promise<P.ListTaskCompletionDailyByTeamAndDateRow[]> {
    return this.db
      .select({
        TaskID: taskCompletionDaily.task_id,
        CompletedByUserID: emptyText(taskCompletionDaily.completed_by_user_id),
        CompletedByEffectiveName: effectiveName,
        CompletedByColorHex: user.colorHex,
      })
      .from(taskCompletionDaily)
      .innerJoin(tasks, eq(tasks.id, taskCompletionDaily.task_id))
      .leftJoin(user, eq(user.id, taskCompletionDaily.completed_by_user_id))
      .where(
        and(
          eq(tasks.team_id, arg.TeamID),
          eq(tasks.type, "daily"),
          arg.ActiveOnly ? isNull(tasks.deleted_at) : undefined,
          this.teamAccess(tasks.team_id),
          eq(taskCompletionDaily.target_date, arg.TargetDate),
        ),
      )
      .orderBy(taskCompletionDaily.task_id);
  }
  async ListTaskCompletionWeeklyCountsByTeamAndWeek(
    arg: P.ListTaskCompletionWeeklyCountsByTeamAndWeekParams,
  ): Promise<P.ListTaskCompletionWeeklyCountsByTeamAndWeekRow[]> {
    return this.db
      .select({ TaskID: taskCompletionWeeklyEntries.task_id, CompletionCount: count() })
      .from(taskCompletionWeeklyEntries)
      .innerJoin(tasks, eq(tasks.id, taskCompletionWeeklyEntries.task_id))
      .where(
        and(
          eq(tasks.team_id, arg.TeamID),
          eq(tasks.type, "weekly"),
          this.teamAccess(tasks.team_id),
          eq(taskCompletionWeeklyEntries.week_start, arg.WeekStart),
        ),
      )
      .groupBy(taskCompletionWeeklyEntries.task_id)
      .orderBy(taskCompletionWeeklyEntries.task_id);
  }
  async ListTaskCompletionWeeklySlotsByMonthAndTeam(
    arg: P.ListTaskCompletionWeeklySlotsByMonthAndTeamParams,
  ): Promise<P.ListTaskCompletionWeeklySlotsByMonthAndTeamRow[]> {
    return this.db
      .select({
        TaskID: taskCompletionWeeklyEntries.task_id,
        WeekStart: taskCompletionWeeklyEntries.week_start,
        Slot: sql<number>`ROW_NUMBER() OVER (PARTITION BY ${taskCompletionWeeklyEntries.task_id}, ${taskCompletionWeeklyEntries.week_start} ORDER BY ${taskCompletionWeeklyEntries.created_at}, ${taskCompletionWeeklyEntries.id})`.mapWith(
          Number,
        ),
        CompletedByUserID: emptyText(taskCompletionWeeklyEntries.completed_by_user_id),
        CompletedByEffectiveName: effectiveName,
        CompletedByColorHex: user.colorHex,
      })
      .from(taskCompletionWeeklyEntries)
      .leftJoin(user, eq(user.id, taskCompletionWeeklyEntries.completed_by_user_id))
      .where(
        and(
          inArray(
            taskCompletionWeeklyEntries.task_id,
            this.taskIdsActiveSince(arg.TeamID, midnightJST(arg.WeekStart), "weekly"),
          ),
          gte(taskCompletionWeeklyEntries.week_start, arg.WeekStart),
          lt(taskCompletionWeeklyEntries.week_start, arg.BeforeWeekStart),
        ),
      )
      .orderBy(
        taskCompletionWeeklyEntries.week_start,
        taskCompletionWeeklyEntries.task_id,
        taskCompletionWeeklyEntries.created_at,
        taskCompletionWeeklyEntries.id,
      );
  }
  async ListTaskCompletionWeeklySlotsByTeamAndWeek(
    arg: P.ListTaskCompletionWeeklySlotsByTeamAndWeekParams,
  ): Promise<P.ListTaskCompletionWeeklySlotsByTeamAndWeekRow[]> {
    return this.db
      .select({
        TaskID: taskCompletionWeeklyEntries.task_id,
        Slot: sql<number>`ROW_NUMBER() OVER (PARTITION BY ${taskCompletionWeeklyEntries.task_id}, ${taskCompletionWeeklyEntries.week_start} ORDER BY ${taskCompletionWeeklyEntries.created_at}, ${taskCompletionWeeklyEntries.id})`.mapWith(
          Number,
        ),
        CompletedByUserID: emptyText(taskCompletionWeeklyEntries.completed_by_user_id),
        CompletedByEffectiveName: effectiveName,
        CompletedByColorHex: user.colorHex,
      })
      .from(taskCompletionWeeklyEntries)
      .innerJoin(tasks, eq(tasks.id, taskCompletionWeeklyEntries.task_id))
      .leftJoin(user, eq(user.id, taskCompletionWeeklyEntries.completed_by_user_id))
      .where(
        and(
          eq(tasks.team_id, arg.TeamID),
          eq(tasks.type, "weekly"),
          eq(taskCompletionWeeklyEntries.week_start, arg.WeekStart),
          arg.ActiveOnly ? isNull(tasks.deleted_at) : undefined,
          this.teamAccess(tasks.team_id),
        ),
      )
      .orderBy(
        taskCompletionWeeklyEntries.week_start,
        taskCompletionWeeklyEntries.task_id,
        taskCompletionWeeklyEntries.created_at,
        taskCompletionWeeklyEntries.id,
      );
  }
  async ListMembershipsByUserID(userID: string): Promise<P.ListMembershipsByUserIDRow[]> {
    return this.db
      .select({ TeamID: teamMembers.team_id, Role: teamMembers.role, TeamName: teams.name })
      .from(teamMembers)
      .innerJoin(teams, eq(teams.id, teamMembers.team_id))
      .where(and(eq(teamMembers.user_id, userID), this.identityAccess(teamMembers.user_id)));
  }
  async ListTeamIDsForClose(): Promise<string[]> {
    this.requireSystemAccess();
    const rows = await this.db
      .select({ id: teams.id })
      .from(teams)
      .where(
        exists(
          this.db
            .select({ id: teamMembers.user_id })
            .from(teamMembers)
            .where(eq(teamMembers.team_id, teams.id)),
        ),
      )
      .orderBy(teams.created_at, teams.id);
    return rows.map((row) => row.id);
  }
  async ListTeamMembersByTeamID(teamID: string): Promise<P.ListTeamMembersByTeamIDRow[]> {
    return this.db
      .select({
        TeamID: teamMembers.team_id,
        UserID: teamMembers.user_id,
        Role: teamMembers.role,
        CreatedAt: iso(teamMembers.created_at),
        DisplayName: user.name,
        Nickname: emptyText(user.nickname),
        ColorHex: user.colorHex,
      })
      .from(teamMembers)
      .innerJoin(user, eq(user.id, teamMembers.user_id))
      .where(and(eq(teamMembers.team_id, teamID), this.teamAccess(teamMembers.team_id)))
      .orderBy(teamMembers.created_at);
  }
  async UpdateTeamName(arg: P.UpdateTeamNameParams): Promise<void> {
    await this.db
      .update(teams)
      .set({ name: arg.Name })
      .where(and(eq(teams.id, arg.ID), this.teamAccess(teams.id)))
      .run();
  }
  async GetInviteCode(code: string): Promise<P.InviteCode> {
    const rows = await this.db
      .select(inviteFields)
      .from(inviteCodes)
      // The invite is the capability for joining another team. MoveMember rechecks it.
      .where(and(eq(inviteCodes.code, code), this.access()));
    return required(rows, "GetInviteCode");
  }
  async GetLatestInviteCodeByTeamID(teamID: string): Promise<P.InviteCode> {
    const rows = await this.db
      .select(inviteFields)
      .from(inviteCodes)
      .where(and(eq(inviteCodes.team_id, teamID), this.teamAccess(inviteCodes.team_id)))
      .orderBy(desc(inviteCodes.created_at))
      .limit(1);
    return required(rows, "GetLatestInviteCodeByTeamID");
  }
  async CreateTask(arg: P.CreateTaskParams): Promise<void> {
    const assigneeIsMember = arg.AssigneeUserID
      ? sql`EXISTS (
          SELECT 1 FROM team_members
          WHERE team_id = ${arg.TeamID} AND user_id = ${arg.AssigneeUserID}
        )`
      : sql`1`;
    const valid = sql`${this.teamAccess(arg.TeamID)} AND ${assigneeIsMember}`;
    const group = and(eq(tasks.type, arg.Type), isNull(tasks.deleted_at));
    const first = sql`(SELECT MIN(sort_key) FROM tasks WHERE team_id=${arg.TeamID} AND ${group})`;
    // Leave room for future prepends. Shift only when the first positive key is occupied.
    const headroom = 1_000_000;
    const [, created] = await this.db.batch([
      this.db
        .update(tasks)
        .set({ sort_key: sql`${tasks.sort_key}+${headroom}` })
        // A NULL lookup key avoids scanning the group when no shift is needed.
        .where(
          and(sql`${tasks.team_id} = CASE WHEN ${first}=1 THEN ${arg.TeamID} END`, group, valid),
        ),
      this.db
        .insert(tasks)
        .select(
          sql`SELECT ${arg.ID},${arg.TeamID},${arg.Title},${arg.Notes},${arg.Type},${arg.PenaltyPoints},${arg.AssigneeUserID || null},${arg.RequiredCompletionsPerWeek},COALESCE(${first}-1,${headroom}),${arg.CreatedAt},${arg.UpdatedAt},NULL WHERE ${valid}`,
        ),
    ]);
    if (!created.meta.changes)
      throw new AppError(
        409,
        "membership_changed",
        "所属または担当者が変わりました。再取得してお試しください。",
      );
  }

  async DeleteTask(id: string): Promise<void> {
    await this.db
      .update(tasks)
      .set({
        deleted_at: new Date().toISOString(),
      })
      .where(and(eq(tasks.id, id), isNull(tasks.deleted_at), this.teamAccess(tasks.team_id)))
      .run();
  }
  async GetEarliestTaskCreatedAtByTeam(teamID: string): Promise<string> {
    const rows = await this.db
      .select({ createdAt: sql<string>`COALESCE(MIN(${tasks.created_at}), '')` })
      .from(tasks)
      .where(and(eq(tasks.team_id, teamID), this.teamAccess(tasks.team_id)));
    return required(rows, "GetEarliestTaskCreatedAtByTeam").createdAt;
  }
  async GetTaskByID(id: string, window?: P.WeeklyRequirementWindow): Promise<P.GetTaskByIDRow> {
    const rows = await this.db
      .select({ ...taskFields, WeeklyRequirements: weeklyRequirements(window) })
      .from(tasks)
      .where(and(eq(tasks.id, id), this.teamAccess(tasks.team_id)));
    return required(rows, "GetTaskByID");
  }
  async ListReorderGroup(teamId: string, firstId: string) {
    const scope = and(
      eq(tasks.team_id, teamId),
      isNull(tasks.deleted_at),
      this.teamAccess(tasks.team_id),
    );
    const firstType = this.db
      .select({ type: tasks.type })
      .from(tasks)
      .where(and(scope, eq(tasks.id, firstId)));
    return this.db
      .select({ ID: tasks.id, Type: tasks.type })
      .from(tasks)
      .where(and(scope, eq(tasks.type, firstType)));
  }
  async ListTasksByTeamID(
    teamID: string,
    window?: P.WeeklyRequirementWindow,
    type?: string,
  ): Promise<P.ListTasksByTeamIDRow[]> {
    return this.db
      .select({ ...taskFields, WeeklyRequirements: weeklyRequirements(window) })
      .from(tasks)
      .where(
        and(
          eq(tasks.team_id, teamID),
          isNull(tasks.deleted_at),
          type ? eq(tasks.type, type) : undefined,
          this.teamAccess(tasks.team_id),
        ),
      )
      .orderBy(tasks.type, tasks.sort_key, tasks.created_at, tasks.id);
  }
  async ListTasksEffectiveForCloseByTeamAndType(
    arg: P.ListTasksEffectiveForCloseByTeamAndTypeParams,
  ): Promise<P.ListTasksEffectiveForCloseByTeamAndTypeRow[]> {
    return this.db
      .select({ ...taskFields, WeeklyRequirements: weeklyRequirements(arg.RequirementWindow) })
      .from(tasks)
      .where(
        and(
          eq(tasks.team_id, arg.TeamID),
          eq(tasks.type, arg.Type),
          lt(tasks.created_at, arg.CreatedAt),
          or(isNull(tasks.deleted_at), gte(tasks.deleted_at, arg.CreatedAt)),
          this.teamAccess(tasks.team_id),
        ),
      )
      .orderBy(tasks.sort_key, tasks.created_at, tasks.id);
  }
  async ListTasksForMonthlyStatusByTeam(
    arg: P.ListTasksForMonthlyStatusByTeamParams,
  ): Promise<P.ListTasksForMonthlyStatusByTeamRow[]> {
    return this.db
      .select({
        ...monthlyTaskFields,
        WeeklyRequirements: weeklyRequirements(arg.RequirementWindow),
      })
      .from(tasks)
      .where(
        and(
          inArray(tasks.id, this.taskIdsActiveSince(arg.TeamID, arg.DeletedAt)),
          lt(tasks.created_at, arg.CreatedAt),
        ),
      )
      .orderBy(tasks.type, tasks.sort_key, tasks.created_at, tasks.id);
  }
  async UpdateTask(arg: P.UpdateTaskParams): Promise<void> {
    const scope = and(
      eq(tasks.id, arg.ID),
      isNull(tasks.deleted_at),
      this.teamAccess(tasks.team_id),
      arg.AssigneeUserID
        ? sql`EXISTS(SELECT 1 FROM team_members WHERE team_id=${tasks.team_id} AND user_id=${arg.AssigneeUserID})`
        : undefined,
    );
    const update = this.db
      .update(tasks)
      .set({
        title: arg.Title,
        notes: arg.Notes,
        penalty_points: arg.PenaltyPoints,
        assignee_user_id: arg.AssigneeUserID === undefined ? undefined : arg.AssigneeUserID || null,
        updated_at: arg.UpdatedAt,
      })
      .where(scope);
    // Keep the initial value and all completed weeks. Re-editing replaces only next week's plan.
    const result =
      arg.RequiredCompletionsPerWeek === undefined
        ? await update.run()
        : (
            await this.db.batch([
              update,
              this.db
                .insert(taskWeeklyRequirements)
                .select(sql`SELECT ${tasks.id}, ${addDays(weekStart(todayJST(new Date(arg.UpdatedAt))), 7)}, ${arg.RequiredCompletionsPerWeek}
              FROM ${tasks} WHERE ${scope} AND ${tasks.type} = 'weekly'`)
                .onConflictDoUpdate({
                  target: [taskWeeklyRequirements.task_id, taskWeeklyRequirements.effective_week],
                  set: { required_completions_per_week: arg.RequiredCompletionsPerWeek },
                }),
            ])
          )[0];
    if (!result.meta.changes)
      throw new AppError(
        409,
        "task_changed",
        "タスクまたは担当者が変わりました。再取得してお試しください。",
      );
  }
  async DeactivatePushSubscriptionByEndpoint(
    arg: P.DeactivatePushSubscriptionByEndpointParams,
  ): Promise<number> {
    this.requireSystemAccess();
    const result = await this.db
      .update(pushSubscriptions)
      .set({
        is_active: 0,
        updated_at: arg.UpdatedAt,
      })
      .where(
        and(
          and(eq(pushSubscriptions.endpoint, arg.Endpoint), eq(pushSubscriptions.is_active, 1))!,
          this.access(),
        ),
      )
      .run();
    return result.meta.changes;
  }
  async DeactivatePushSubscriptionByIDAndUser(
    arg: P.DeactivatePushSubscriptionByIDAndUserParams,
  ): Promise<number> {
    const result = await this.db
      .update(pushSubscriptions)
      .set({
        is_active: 0,
        updated_at: arg.UpdatedAt,
      })
      .where(
        and(
          and(eq(pushSubscriptions.id, arg.ID), eq(pushSubscriptions.user_id, arg.UserID))!,
          this.teamAccess(pushSubscriptions.team_id),
          this.identityAccess(pushSubscriptions.user_id),
        ),
      )
      .run();
    return result.meta.changes;
  }
  async ListActivePushSubscriptionsByTeamID(
    teamID: string,
  ): Promise<P.ListActivePushSubscriptionsByTeamIDRow[]> {
    this.requireSystemAccess();
    return this.db
      .select(pushFields)
      .from(pushSubscriptions)
      .where(
        and(
          eq(pushSubscriptions.team_id, teamID),
          eq(pushSubscriptions.is_active, 1),
          exists(
            this.db
              .select({ id: teamMembers.user_id })
              .from(teamMembers)
              .where(
                and(
                  eq(teamMembers.team_id, pushSubscriptions.team_id),
                  eq(teamMembers.user_id, pushSubscriptions.user_id),
                ),
              ),
          ),
        ),
      )
      .orderBy(desc(pushSubscriptions.updated_at), desc(pushSubscriptions.id));
  }
  async ListPushSubscriptionsByUserID(
    userID: string,
  ): Promise<P.ListPushSubscriptionsByUserIDRow[]> {
    return this.db
      .select(pushFields)
      .from(pushSubscriptions)
      .where(
        and(
          eq(pushSubscriptions.user_id, userID),
          this.identityAccess(pushSubscriptions.user_id),
          this.teamAccess(pushSubscriptions.team_id),
        ),
      )
      .orderBy(
        desc(pushSubscriptions.is_active),
        desc(pushSubscriptions.updated_at),
        desc(pushSubscriptions.id),
      );
  }
  async ListTeamIDsForPush(): Promise<string[]> {
    this.requireSystemAccess();
    const rows = await this.db
      .selectDistinct({ id: pushSubscriptions.team_id })
      .from(pushSubscriptions)
      .where(
        and(
          eq(pushSubscriptions.is_active, 1),
          exists(
            this.db
              .select({ id: teamMembers.user_id })
              .from(teamMembers)
              .where(
                and(
                  eq(teamMembers.team_id, pushSubscriptions.team_id),
                  eq(teamMembers.user_id, pushSubscriptions.user_id),
                ),
              ),
          ),
        ),
      )
      .orderBy(pushSubscriptions.team_id);
    return rows.map((row) => row.id);
  }
  async UpsertPushSubscription(
    arg: P.UpsertPushSubscriptionParams,
  ): Promise<P.UpsertPushSubscriptionRow> {
    const allowed = and(this.teamAccess(arg.TeamID), this.identityAccess(arg.UserID))!;
    await this.db.batch([
      this.db.delete(pushSubscriptions).where(
        and(
          eq(pushSubscriptions.endpoint, arg.Endpoint),
          eq(pushSubscriptions.user_id, arg.UserID),
          ne(pushSubscriptions.team_id, arg.TeamID),
          // A new registration may replace only this user's inactive old device
          // record. It cannot remove an active subscription in another team.
          this.member ? eq(pushSubscriptions.is_active, 0) : undefined,
          allowed,
        ),
      ),
      this.db
        .insert(pushSubscriptions)
        .select(
          sql`SELECT ${arg.ID},${arg.TeamID},${arg.UserID},${arg.Endpoint},${arg.P256dh},${arg.Auth},${arg.UserAgent || null},${arg.Platform},1,${arg.LastSeenAt},${arg.CreatedAt},${arg.UpdatedAt} WHERE ${allowed}`,
        )
        .onConflictDoUpdate({
          target: [pushSubscriptions.team_id, pushSubscriptions.user_id],
          set: {
            endpoint: arg.Endpoint,
            p256dh: arg.P256dh,
            auth: arg.Auth,
            user_agent: arg.UserAgent || null,
            platform: arg.Platform,
            is_active: 1,
            last_seen_at: arg.LastSeenAt,
            updated_at: arg.UpdatedAt,
          },
        }),
    ]);
    return required(
      (await this.ListPushSubscriptionsByUserID(arg.UserID)).filter((r) => r.TeamID === arg.TeamID),
      "UpsertPushSubscription",
    );
  }

  async FindOldestMonthCloseCandidate(
    arg: P.FindOldestMonthCloseCandidateParams,
  ): Promise<P.FindOldestMonthCloseCandidateRow> {
    // Group lifetimes once. The latest end among tasks already started tells us
    // whether each month has any coverage, even across gaps and overlapping tasks.
    const rows = await this.db.all<{ MonthStart: string; PendingMonthCount: number }>(sql`
      WITH RECURSIVE lifetimes AS MATERIALIZED (
        SELECT strftime('%Y-%m-01', created_at, '+9 hours') AS first_month,
               MAX(COALESCE(strftime('%Y-%m-01', deleted_at, '+9 hours'), ${arg.CurrentMonthStart})) AS last_month
        FROM tasks
        WHERE team_id = ${arg.TeamID} AND ${this.teamAccess(tasks.team_id)}
        GROUP BY first_month
      ), months(month_start) AS (
        SELECT MIN(first_month) FROM lifetimes
        UNION ALL
        SELECT date(month_start, '+1 month') FROM months
        WHERE date(month_start, '+1 month') < ${arg.CurrentMonthStart}
      ), coverage AS (
        SELECT month_start, MAX(last_month) OVER (ORDER BY month_start) AS through_month
        FROM months LEFT JOIN lifetimes ON first_month = month_start
      )
      SELECT MIN(month_start) AS MonthStart, COUNT(*) AS PendingMonthCount
      FROM coverage c
      WHERE month_start < ${arg.CurrentMonthStart} AND month_start <= through_month
        AND NOT EXISTS (
          SELECT 1 FROM monthly_penalty_summaries s
          WHERE s.team_id = ${arg.TeamID} AND s.month_start = c.month_start AND s.is_closed = 1
        )
      HAVING COUNT(*) > 0
    `);
    return required(rows, "FindOldestMonthCloseCandidate");
  }
  async GetMonthlyPenaltySummary(
    arg: P.GetMonthlyPenaltySummaryParams,
  ): Promise<P.MonthlyPenaltySummary> {
    const rows = await this.db
      .select({
        TeamID: monthlyPenaltySummaries.team_id,
        MonthStart: monthlyPenaltySummaries.month_start,
        DailyPenaltyTotal: monthlyPenaltySummaries.daily_penalty_total,
        WeeklyPenaltyTotal: monthlyPenaltySummaries.weekly_penalty_total,
        IsClosed: sql<boolean>`${monthlyPenaltySummaries.is_closed}`.mapWith(Boolean),
      })
      .from(monthlyPenaltySummaries)
      .where(
        and(
          eq(monthlyPenaltySummaries.team_id, arg.TeamID),
          eq(monthlyPenaltySummaries.month_start, arg.MonthStart),
          this.teamAccess(monthlyPenaltySummaries.team_id),
        ),
      );
    return required(rows, "GetMonthlyPenaltySummary");
  }

  async ListTriggeredRuleIDsByMonth(arg: P.ListTriggeredRuleIDsByMonthParams): Promise<string[]> {
    const rows = await this.db
      .select({ id: monthlyPenaltySummaryTriggeredRules.rule_id })
      .from(monthlyPenaltySummaryTriggeredRules)
      .where(
        and(
          eq(monthlyPenaltySummaryTriggeredRules.team_id, arg.TeamID),
          eq(monthlyPenaltySummaryTriggeredRules.month_start, arg.MonthStart),
          this.teamAccess(monthlyPenaltySummaryTriggeredRules.team_id),
        ),
      )
      .orderBy(monthlyPenaltySummaryTriggeredRules.rule_id);
    return rows.map((row) => row.id);
  }

  async ListCloseRunGaps(arg: P.ListCloseRunGapsParams): Promise<P.CloseRunGap[]> {
    const daily = arg.Scope === "day";
    const step = daily ? "+1 day" : "+7 days";
    const back = daily ? "-1 day" : "-7 days";
    // The final boundary also exposes an unclosed tail. Earlier boundaries may come
    // from month coverage filled ahead of Cron, leaving gaps on either side.
    return this.db.all<P.CloseRunGap>(sql`
      WITH boundaries(target_date) AS (
        SELECT target_date FROM close_runs
        WHERE team_id = ${arg.TeamID} AND scope = ${daily ? "close_day" : "close_week"}
          AND target_date <= ${arg.LastDuePeriod}
        UNION ALL SELECT date(${arg.LastDuePeriod}, ${step})
      ), gaps AS (
        SELECT COALESCE(date(LAG(target_date) OVER (ORDER BY target_date), ${step}),
                        ${arg.FirstTaskPeriod}) AS StartDate,
               date(target_date, ${back}) AS EndDate
        FROM boundaries
      )
      SELECT StartDate, EndDate FROM gaps
      WHERE StartDate <= EndDate AND ${this.teamAccess(arg.TeamID)}
      ORDER BY StartDate
    `);
  }
  async CreateReminder(arg: P.CreateReminderParams): Promise<void> {
    await this.db
      .run(sql`INSERT INTO reminders(id,team_id,title,notes,kind,schedule_type,start_date,end_date,created_at,updated_at)
      SELECT ${arg.ID},${arg.TeamID},${arg.Title},${arg.Notes},${arg.Kind},${arg.ScheduleType},${arg.StartDate},${arg.EndDate},${arg.CreatedAt},${arg.UpdatedAt} WHERE ${this.teamAccess(arg.TeamID)}`);
  }

  async DeleteExpiredOneTimeRemindersByTeam(
    arg: P.DeleteExpiredOneTimeRemindersByTeamParams,
  ): Promise<number> {
    const result = await this.db
      .delete(reminders)
      .where(
        and(
          and(
            eq(reminders.team_id, arg.TeamID),
            eq(reminders.kind, "one_time"),
            lt(reminders.start_date, arg.StartDate),
          )!,
          this.teamAccess(reminders.team_id),
        ),
      )
      .run();
    return result.meta.changes;
  }
  async DeleteReminder(id: string): Promise<number> {
    const result = await this.db
      .delete(reminders)
      .where(and(eq(reminders.id, id), this.teamAccess(reminders.team_id)))
      .run();
    return result.meta.changes;
  }
  async GetReminderByID(id: string): Promise<P.Reminder> {
    const rows = await this.db
      .select(reminderFields)
      .from(reminders)
      .where(and(eq(reminders.id, id), this.teamAccess(reminders.team_id)));
    return required(rows, "GetReminderByID");
  }
  async ListRemindersByTeamID(teamID: string, period?: P.ReminderPeriod): Promise<P.Reminder[]> {
    return this.db
      .select(reminderFields)
      .from(reminders)
      .where(
        and(
          eq(reminders.team_id, teamID),
          this.teamAccess(reminders.team_id),
          period
            ? and(
                lte(reminders.start_date, period.to),
                or(isNull(reminders.end_date), gte(reminders.end_date, period.from)),
                or(
                  eq(reminders.kind, "recurring"),
                  gte(
                    reminders.start_date,
                    period.from > period.today ? period.from : period.today,
                  ),
                ),
              )
            : undefined,
        ),
      )
      .orderBy(reminders.created_at, reminders.id);
  }
  async UpdateReminder(arg: P.UpdateReminderParams): Promise<void> {
    await this.db
      .update(reminders)
      .set({
        title: arg.Title,
        notes: arg.Notes,
        kind: arg.Kind,
        schedule_type: arg.ScheduleType,
        start_date: arg.StartDate,
        end_date: arg.EndDate,
        updated_at: arg.UpdatedAt,
      })
      .where(and(eq(reminders.id, arg.ID), this.teamAccess(reminders.team_id)))
      .run();
  }
  async CreatePenaltyRule(arg: P.CreatePenaltyRuleParams): Promise<void> {
    await this.db
      .run(sql`INSERT INTO penalty_rules(id,team_id,threshold,name,description,created_at,updated_at)
      SELECT ${arg.ID},${arg.TeamID},${arg.Threshold},${arg.Name},${arg.Description},${arg.CreatedAt},${arg.UpdatedAt} WHERE ${this.teamAccess(arg.TeamID)}`);
  }

  async GetUndeletedPenaltyRuleByID(id: string): Promise<P.PenaltyRule> {
    const rows = await this.db
      .select(penaltyFields)
      .from(penaltyRules)
      .where(
        and(
          eq(penaltyRules.id, id),
          isNull(penaltyRules.deleted_at),
          this.teamAccess(penaltyRules.team_id),
        ),
      );
    return required(rows, "GetUndeletedPenaltyRuleByID");
  }
  async ListPenaltyRulesByTeamID(teamID: string): Promise<P.PenaltyRule[]> {
    return this.db
      .select(penaltyFields)
      .from(penaltyRules)
      .where(and(eq(penaltyRules.team_id, teamID), this.teamAccess(penaltyRules.team_id)))
      .orderBy(penaltyRules.threshold);
  }
  async ListPenaltyRulesEffectiveAtByTeamID(
    arg: P.ListPenaltyRulesEffectiveAtByTeamIDParams,
  ): Promise<P.PenaltyRule[]> {
    return this.db
      .select(penaltyFields)
      .from(penaltyRules)
      .where(
        and(
          eq(penaltyRules.team_id, arg.TeamID),
          this.teamAccess(penaltyRules.team_id),
          lt(penaltyRules.created_at, arg.AsOf),
          or(isNull(penaltyRules.deleted_at), gte(penaltyRules.deleted_at, arg.AsOf)),
        ),
      )
      .orderBy(penaltyRules.threshold);
  }
  async ListUndeletedPenaltyRulesByTeamID(teamID: string): Promise<P.PenaltyRule[]> {
    return this.db
      .select(penaltyFields)
      .from(penaltyRules)
      .where(
        and(
          eq(penaltyRules.team_id, teamID),
          isNull(penaltyRules.deleted_at),
          this.teamAccess(penaltyRules.team_id),
        ),
      )
      .orderBy(penaltyRules.threshold);
  }
  async SoftDeletePenaltyRule(arg: P.SoftDeletePenaltyRuleParams): Promise<number> {
    const result = await this.db
      .update(penaltyRules)
      .set({
        deleted_at: arg.DeletedAt,
        updated_at: arg.DeletedAt,
      })
      .where(
        and(
          eq(penaltyRules.id, arg.ID),
          isNull(penaltyRules.deleted_at),
          this.teamAccess(penaltyRules.team_id),
        ),
      )
      .run();
    return result.meta.changes;
  }
  async UpdatePenaltyRule(arg: P.UpdatePenaltyRuleParams): Promise<void> {
    await this.db
      .update(penaltyRules)
      .set({
        threshold: arg.Threshold,
        name: arg.Name,
        description: arg.Description,
        updated_at: arg.UpdatedAt,
      })
      .where(and(eq(penaltyRules.id, arg.ID), this.teamAccess(penaltyRules.team_id)))
      .run();
  }
  async GetUserByID(id: string): Promise<P.GetUserByIDRow> {
    const rows = await this.db
      .select({
        ID: user.id,
        Email: user.email,
        DisplayName: user.name,
        Nickname: emptyText(user.nickname),
        ColorHex: user.colorHex,
        CreatedAt: iso(user.createdAt),
      })
      .from(user)
      .where(and(eq(user.id, id), this.identityAccess(user.id), this.access()));
    return required(rows, "GetUserByID");
  }
  async UpdateUserColorHex(arg: P.UpdateUserColorHexParams): Promise<void> {
    await this.db
      .update(user)
      .set({
        colorHex: arg.ColorHex || null,
        updatedAt: new Date(),
      })
      .where(and(eq(user.id, arg.ID), this.identityAccess(user.id), this.access()))
      .run();
  }
  async UpdateUserNickname(arg: P.UpdateUserNicknameParams): Promise<void> {
    await this.db
      .update(user)
      .set({
        nickname: arg.Nickname || null,
        updatedAt: new Date(),
      })
      .where(and(eq(user.id, arg.ID), this.identityAccess(user.id), this.access()))
      .run();
  }
  async ProvisionUser(userId: string, teamId: string, name: string, now: string): Promise<void> {
    this.requireSystemAccess();
    await this.db.batch([
      this.db.insert(teams).select(sql`SELECT ${teamId},${name},${now}
        WHERE NOT EXISTS(SELECT 1 FROM team_members WHERE user_id=${userId})`),
      this.db.insert(teamMembers).select(sql`SELECT ${teamId},${userId},'owner',${now}
        WHERE EXISTS(SELECT 1 FROM teams WHERE id=${teamId}) AND NOT EXISTS(SELECT 1 FROM team_members WHERE user_id=${userId})`),
    ]);
  }
  async MoveMember(arg: P.MoveMemberParams): Promise<void> {
    const currentMembership = sql`EXISTS (
      SELECT 1 FROM team_members
      WHERE team_id = ${arg.fromTeamId} AND user_id = ${arg.userId}
    )`;
    const validInvite = arg.inviteCode
      ? sql`EXISTS (
          SELECT 1 FROM invite_codes
          WHERE code = ${arg.inviteCode} AND team_id = ${arg.toTeamId}
            AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
        )`
      : sql`1`;
    const valid = sql`${currentMembership} AND ${validInvite}
      AND ${this.teamAccess(arg.fromTeamId)} AND ${this.identityAccess(arg.userId)}`;
    // 所属の移動、担当解除、owner引継ぎ、空チーム削除を一度にcommitする。
    const [, , , , membershipUpdate] = await this.db.batch([
      this.db
        .insert(teams)
        .select(
          sql`SELECT ${arg.toTeamId},${arg.newTeamName ?? ""},${arg.now} WHERE ${!arg.inviteCode} AND ${valid}`,
        ),
      this.db
        .update(tasks)
        .set({ assignee_user_id: null })
        .where(
          and(eq(tasks.team_id, arg.fromTeamId), eq(tasks.assignee_user_id, arg.userId), valid),
        ),
      this.db
        .update(pushSubscriptions)
        .set({ is_active: 0, updated_at: arg.now })
        .where(
          and(
            eq(pushSubscriptions.team_id, arg.fromTeamId),
            eq(pushSubscriptions.user_id, arg.userId),
            valid,
          ),
        ),
      // Select the successor while the original membership still authorizes the batch.
      this.db.update(teamMembers).set({ role: "owner" }).where(sql`
        team_id=${arg.fromTeamId} AND ${valid}
        AND user_id=(SELECT user_id FROM team_members WHERE team_id=${arg.fromTeamId}
          AND user_id<>${arg.userId} ORDER BY created_at,user_id LIMIT 1)
        AND NOT EXISTS(SELECT 1 FROM team_members WHERE team_id=${arg.fromTeamId}
          AND user_id<>${arg.userId} AND role='owner')`),
      this.db
        .update(teamMembers)
        .set({
          team_id: arg.toTeamId,
          role: arg.inviteCode ? "member" : "owner",
          created_at: arg.now,
        })
        .where(
          and(eq(teamMembers.team_id, arg.fromTeamId), eq(teamMembers.user_id, arg.userId), valid),
        ),
      // SQLite changes() refers to the immediately preceding membership UPDATE in this
      // atomic batch. A rejected move must not delete an unrelated empty team.
      this.db
        .delete(teams)
        .where(
          and(
            eq(teams.id, arg.fromTeamId),
            sql`changes()>0`,
            sql`NOT EXISTS(SELECT 1 FROM team_members WHERE team_id=${arg.fromTeamId})`,
          ),
        ),
    ]);
    if (!membershipUpdate.meta.changes)
      throw new AppError(
        409,
        "membership_changed",
        "所属または招待コードが変わりました。再取得してお試しください。",
      );
  }
  async ReplaceInvite(arg: P.CreateInviteCodeParams, userId: string): Promise<void> {
    const owner = sql`EXISTS(SELECT 1 FROM team_members WHERE team_id=${arg.TeamID} AND user_id=${userId} AND role='owner')`;
    const allowed = and(owner, this.teamAccess(arg.TeamID), this.identityAccess(userId))!;
    const [, result] = await this.db.batch([
      this.db.delete(inviteCodes).where(and(eq(inviteCodes.team_id, arg.TeamID), allowed)),
      this.db
        .insert(inviteCodes)
        .select(
          sql`SELECT ${arg.Code},${arg.TeamID},${arg.ExpiresAt},strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE ${allowed}`,
        ),
    ]);
    if (!result.meta.changes) throw new AppError(403, "forbidden", "owner role required");
  }
  async Reorder(arg: P.ReorderParams): Promise<void> {
    if (!arg.ids.length) return;
    const ids = JSON.stringify(arg.ids);
    const scope = and(
      eq(tasks.team_id, arg.teamId),
      eq(tasks.type, arg.type),
      isNull(tasks.deleted_at),
    );
    // 件数・対象IDが保存時点でも一致するときだけ全行を更新する。
    const valid = sql`(SELECT COUNT(*) FROM ${tasks} WHERE ${scope})=${arg.ids.length}
      AND (SELECT COUNT(*) FROM ${tasks} WHERE ${scope} AND ${tasks.id} IN (SELECT id FROM requested))=${arg.ids.length}`;
    // Materialize once so SQLite can index the requested IDs. A correlated JSON
    // lookup (or a direct json_each join) rescans the full list for every row.
    const result = await this.db.run(sql`
      WITH requested AS MATERIALIZED (
        SELECT value AS id, (CAST(key AS INTEGER)+1)*100 AS rank FROM json_each(${ids})
      )
      UPDATE ${tasks} SET sort_key=requested.rank, updated_at=${arg.now}
      FROM requested
      WHERE ${tasks.id}=requested.id AND ${scope} AND ${this.teamAccess(tasks.team_id)} AND ${valid}
    `);
    if (result.meta.changes !== arg.ids.length)
      throw new AppError(409, "items_changed", "一覧が変わりました。再取得してお試しください。");
  }
  /** 単発は状態の指定、複数回はDBの現在件数に対する加減算として保存する。 */
  private completionChange(arg: P.SetCompletionParams, allowed: SQL) {
    const adding = arg.action === "complete" || arg.action === "increment";
    if (arg.type === "daily") {
      if (adding) {
        return this.db
          .insert(taskCompletionDaily)
          .select(sql`
            SELECT ${arg.taskId}, ${arg.target}, ${arg.userId}, ${arg.now}
            WHERE ${allowed}
          `)
          .onConflictDoNothing();
      }
      return this.db.delete(taskCompletionDaily).where(sql`
        task_id = ${arg.taskId} AND target_date = ${arg.target} AND ${allowed}
      `);
    }

    if (adding) {
      return this.db.insert(taskCompletionWeeklyEntries).select(sql`
        SELECT ${crypto.randomUUID()}, ${arg.taskId}, ${arg.target}, ${arg.userId}, ${arg.now}
        WHERE ${allowed}
          AND (
            SELECT COUNT(*) FROM task_completion_weekly_entries
            WHERE task_id = ${arg.taskId} AND week_start = ${arg.target}
          ) < ${requiredForWeekSql(sql`${arg.taskId}`, sql`(SELECT required_completions_per_week FROM tasks WHERE id = ${arg.taskId})`, sql`${arg.target}`)}
      `);
    }
    // 取消は新しい完了記録から1件だけ削除する。
    return this.db.delete(taskCompletionWeeklyEntries).where(sql`
      id = (
        SELECT id FROM task_completion_weekly_entries
        WHERE task_id = ${arg.taskId} AND week_start = ${arg.target}
        ORDER BY created_at DESC, id DESC LIMIT 1
      ) AND ${allowed}
    `);
  }

  async SetCompletion(arg: P.SetCompletionParams): Promise<number> {
    const settingWeeklyState =
      arg.type === "weekly" && (arg.action === "complete" || arg.action === "incomplete");
    const singleCompletionRequired = settingWeeklyState
      ? sql`${requiredForWeekSql(sql`${arg.taskId}`, sql`(SELECT required_completions_per_week FROM tasks WHERE id = ${arg.taskId})`, sql`${arg.target}`)} = 1`
      : sql`1`;
    // 読み取り後に所属・回数設定が変わっても、更新時点のDBで条件を再確認する。
    const allowed = sql`
      EXISTS (
        SELECT 1 FROM tasks
        WHERE id = ${arg.taskId} AND team_id = ${arg.teamId} AND type = ${arg.type}
          AND created_at < ${arg.cutoff}
          AND (deleted_at IS NULL OR deleted_at >= ${arg.cutoff})
      ) AND ${this.teamAccess(arg.teamId)} AND ${this.identityAccess(arg.userId)} AND ${singleCompletionRequired}
    `;
    const change = this.completionChange(arg, allowed);
    const summaries = arg.recalculateMonth
      ? summaryStatements(this.db, {
          teamId: arg.teamId,
          month: arg.recalculateMonth,
          ensureCoverage: arg.ensureCoverage,
          access: allowed,
        })
      : [];
    const table = arg.type === "daily" ? taskCompletionDaily : taskCompletionWeeklyEntries;
    const target =
      arg.type === "daily"
        ? taskCompletionDaily.target_date
        : taskCompletionWeeklyEntries.week_start;
    const countCompletions = this.db
      .select({ count: count() })
      .from(table)
      .where(and(eq(table.task_id, arg.taskId), eq(target, arg.target), allowed));

    // 完了変更・過去集計・結果の件数取得を同じbatchで確定する。
    const results = await this.db.batch([change, ...summaries, countCompletions]);
    // 集計SQLの数が可変でも、最後は必ずcountCompletionsの結果。
    const rows = results.at(-1) as Awaited<typeof countCompletions>;
    return rows[0].count;
  }
  async SetDailyCompletions(arg: P.SetDailyCompletionsParams): Promise<string[]> {
    // One bound list regardless of the number of tasks. Recheck scope inside the batch.
    const eligible = this.db
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(
          sql`${tasks.id} IN (SELECT value FROM json_each(${JSON.stringify(arg.taskIds)}))`,
          eq(tasks.team_id, arg.teamId),
          eq(tasks.type, "daily"),
          lt(tasks.created_at, arg.cutoff),
          or(isNull(tasks.deleted_at), gte(tasks.deleted_at, arg.cutoff)),
          this.teamAccess(tasks.team_id),
          this.identityAccess(arg.userId),
        ),
      );
    const change =
      arg.action === "complete"
        ? this.db
            .insert(taskCompletionDaily)
            .select(sql`
          SELECT id, ${arg.targetDate}, ${arg.userId}, ${arg.now} FROM (${eligible}) WHERE 1
        `)
            .onConflictDoNothing()
        : this.db
            .delete(taskCompletionDaily)
            .where(
              and(
                eq(taskCompletionDaily.target_date, arg.targetDate),
                sql`${taskCompletionDaily.task_id} IN (${eligible})`,
              ),
            );
    // Already in the requested state is also success. Keep an earlier actor on conflict.
    const [, rows] = await this.db.batch([change, eligible]);
    return rows.map((row) => row.id);
  }

  async RecalculateMonth(arg: P.RecalculateMonthParams): Promise<void> {
    const statements = summaryStatements(this.db, { ...arg, access: this.teamAccess(arg.teamId) });
    await this.db.batch(statements);
  }
  async ClosePeriod(teamId: string, scope: "day" | "week", date: string): Promise<boolean> {
    this.requireSystemAccess();
    const month = (scope === "day" ? date : addDays(date, 6)).slice(0, 7);
    const monthIsOpen = sql`NOT EXISTS (
      SELECT 1 FROM monthly_penalty_summaries
      WHERE team_id = ${teamId} AND month_start = ${month + "-01"} AND is_closed = 1
    )`;
    const [result] = await this.db.batch([
      this.db
        .insert(closeRuns)
        .select(sql`
          SELECT ${teamId}, ${scope === "day" ? "close_day" : "close_week"}, ${date},
                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          WHERE ${monthIsOpen}
        `)
        .onConflictDoNothing(),
      ...summaryStatements(this.db, {
        teamId,
        month,
        ensureCoverage: false,
        openPeriodOnly: true,
        access: monthIsOpen,
      }),
    ]);
    return result.meta.changes > 0;
  }
}
