import type { CollisionDetection, Over } from "@dnd-kit/core";
import { TASK_STATUSES, type ID, type Task, type TaskStatus } from "@/api/types";

export type Columns = Map<TaskStatus, Task[]>;
export interface DropTarget {
  status: TaskStatus;
  beforeId: ID | null; // null = end of the column
}

export function targetFor(over: Over | null, tasks: Task[]): DropTarget | null {
  if (!over) return null;
  const id = String(over.id);
  if (id.startsWith("col:")) return { status: id.slice(4) as TaskStatus, beforeId: null };
  const task = tasks.find((t) => `card:${t.id}` === id);
  return task ? { status: task.status, beforeId: task.id } : null;
}

/** Target insertion slots, including the gaps between cards. A drop outside the lanes cancels. */
export function insertionSlots(columns: Columns, keyboardSlot: DropTarget | null): CollisionDetection {
  return ({ active, pointerCoordinates, collisionRect, droppableRects }) => {
    if (!pointerCoordinates && keyboardSlot) {
      const { status, beforeId } = keyboardSlot;
      return [{ id: beforeId ? `card:${beforeId}` : `col:${status}` }];
    }
    const { x, y } = pointerCoordinates ?? {
      x: collisionRect.left + collisionRect.width / 2,
      y: collisionRect.top + collisionRect.height / 2,
    };
    for (const [status, cards] of columns) {
      const lane = droppableRects.get(`col:${status}`);
      if (!lane || x < lane.left || x > lane.right || y < lane.top || y > lane.bottom) continue;
      for (const task of cards) {
        if (task.id === active.id) continue;
        const rect = droppableRects.get(`card:${task.id}`);
        if (rect && y < rect.top + rect.height / 2) return [{ id: `card:${task.id}` }];
      }
      return [{ id: `col:${status}` }];
    }
    return [];
  };
}

/** Move by logical slots. Moving a physical overlay by pixels can miss or skip a row as a column scrolls. */
export function keyboardSlot(columns: Columns, active: ID, target: DropTarget, code: string): DropTarget {
  const dx = Number(code === "ArrowRight") - Number(code === "ArrowLeft");
  const dy = Number(code === "ArrowDown") - Number(code === "ArrowUp");
  const status = TASK_STATUSES[TASK_STATUSES.indexOf(target.status) + dx];
  if (!status) return target;
  const withoutActive = (s: TaskStatus) => columns.get(s)!.filter((t) => t.id !== active);
  const from = withoutActive(target.status);
  const to = withoutActive(status);
  const row = target.beforeId ? from.findIndex((t) => t.id === target.beforeId) : from.length;
  const index = Math.max(0, Math.min(to.length, row + dy));
  return { status, beforeId: to[index]?.id ?? null };
}
