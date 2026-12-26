import { lazy } from "react";

// import自体がmoduleをキャッシュする。失敗したPromiseを独自に保持して再試行を妨げない。
export const preloadTasksPageChunk = () => import("../features/tasks/routes/TasksPage");
export const preloadPenaltiesPageChunk = () => import("../features/penalties/routes/PenaltiesPage");
export const preloadSettingsPageChunk = () => import("../features/settings/routes/SettingsPage");
export const preloadSummaryPageChunk = () => import("../features/summary/routes/SummaryPage");
export const preloadReminderCalendarPageChunk = () =>
  import("../features/reminders/routes/ReminderCalendarPage");

export const TasksPage = lazy(async () => {
  const module = await preloadTasksPageChunk();
  return { default: module.TasksPage };
});

export const PenaltiesPage = lazy(async () => {
  const module = await preloadPenaltiesPageChunk();
  return { default: module.PenaltiesPage };
});

export const SettingsPage = lazy(async () => {
  const module = await preloadSettingsPageChunk();
  return { default: module.SettingsPage };
});

export const SummaryPage = lazy(async () => {
  const module = await preloadSummaryPageChunk();
  return { default: module.SummaryPage };
});

export const ReminderCalendarPage = lazy(async () => {
  const module = await preloadReminderCalendarPageChunk();
  return { default: module.ReminderCalendarPage };
});
