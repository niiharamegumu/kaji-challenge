import { useAtom, useSetAtom } from "jotai";
import { Plus } from "lucide-react";
import { useState } from "react";

import type { UpdateTaskRequest } from "../../../lib/api/operations";
import { FooterQuickAction } from "../../../shared/components/FooterQuickAction";
import { statusMessageAtom } from "../../../shared/state/status";
import { TaskCreateForm, TaskManager } from "../components/TaskManager";
import { useTaskMutations, useTasksQuery } from "../hooks/useTasks";
import { buildCreateTaskRequest, canSubmitTaskForm } from "../model/tasks";
import { initialTaskFormState, taskFormAtom } from "../state/forms";

export function TasksPage() {
  const tasksQuery = useTasksQuery();
  const [isCreateOpen, setIsCreateOpen] = useState(false);

  const [taskForm, setTaskForm] = useAtom(taskFormAtom);
  const setStatus = useSetAtom(statusMessageAtom);
  const { createTask, removeTask, updateTask, reorderTasks } = useTaskMutations(setStatus);

  const handleCreateTask = async () => {
    const payload = buildCreateTaskRequest(taskForm);
    if ("error" in payload) {
      setStatus(payload.error);
      return;
    }
    await createTask.mutateAsync(payload);
    setTaskForm(initialTaskFormState);
    setIsCreateOpen(false);
  };

  const handleUpdateTask = async (taskId: string, payload: UpdateTaskRequest) => {
    await updateTask.mutateAsync({ taskId, payload });
  };

  return (
    <section className="mt-2 w-full pb-1 md:mt-4">
      <TaskManager
        tasks={tasksQuery.data}
        isUpdating={updateTask.isPending}
        isReordering={reorderTasks.isPending}
        onDelete={(taskId) => {
          removeTask.mutate(taskId);
        }}
        onReorder={(payload) => {
          reorderTasks.mutate(payload);
        }}
        onUpdate={handleUpdateTask}
      />
      <FooterQuickAction
        isOpen={isCreateOpen}
        isSubmitting={createTask.isPending}
        submitFailed={createTask.isError}
        title="タスクを追加"
        submitIcon={<Plus size={16} aria-hidden="true" />}
        submitDisabled={!canSubmitTaskForm(taskForm)}
        onOpen={() => {
          createTask.reset();
          setIsCreateOpen(true);
        }}
        onClose={() => setIsCreateOpen(false)}
        onSubmit={handleCreateTask}
      >
        <TaskCreateForm form={taskForm} onFormChange={setTaskForm} />
      </FooterQuickAction>
    </section>
  );
}
