import { z } from "zod";
import { summaryMonthSchema } from "./operations";

// 保存応答と同じ通知だけを照合する。ユーザーや端末を識別する情報は含めない。
export const completionNoticeSchema = z.object({
  id: z.uuid(),
  month: summaryMonthSchema,
});
export type CompletionNotice = z.infer<typeof completionNoticeSchema>;

export const teamChangeScopeSchema = z.enum([
  "profile",
  "membership",
  "invite",
  "tasks",
  "task-completions",
  "reminders",
  "penalty-rules",
  "month-close",
  "push-subscriptions",
]);
export type TeamChangeScope = z.infer<typeof teamChangeScopeSchema>;

export const realtimeMessageSchema = z.discriminatedUnion("type", [
  // 旧Workerや定期ジョブの通知は全体を再取得する。
  z.object({
    type: z.literal("team-changed"),
    changes: z.array(teamChangeScopeSchema).optional(),
    completion: completionNoticeSchema.optional(),
  }),
  z.object({ type: z.literal("presence"), userIds: z.array(z.string()) }),
]);
export type RealtimeMessage = z.infer<typeof realtimeMessageSchema>;
