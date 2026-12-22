import { TaskDTO } from '../shared/types';

export function updateTaskAlerts(
  tasks: TaskDTO[],
  taskAlerts: Array<{ task_id: string; unread_cnt: number; crit_cnt: number }>,
): TaskDTO[] {
  const alerts = new Map(taskAlerts.map((item) => [item.task_id, item]));
  let changed = false;
  const updated = tasks.map((task) => {
    const item = alerts.get(task.id);
    const unread = Boolean(item && item.unread_cnt > 0);
    const critical = Boolean(item && item.crit_cnt > 0);
    if (task.has_unread_alert === unread && task.has_critical_alert === critical) return task;
    changed = true;
    return { ...task, has_unread_alert: unread, has_critical_alert: critical };
  });
  return changed ? updated : tasks;
}
