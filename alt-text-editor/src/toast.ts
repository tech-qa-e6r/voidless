// Lightweight module-level toast bus so any module (App, EditorPane, hooks) can raise a
// notification without prop-drilling. <ToastHost> subscribes and renders the stack.

export type ToastType = "info" | "success" | "error";
export interface ToastItem {
  id: number;
  msg: string;
  type: ToastType;
  /** A button on the toast — "Undo" after a delete. */
  action?: { label: string; run: () => void };
}

type Listener = (toasts: ToastItem[]) => void;

let toasts: ToastItem[] = [];
let listeners: Listener[] = [];
let nextId = 1;

function emit(): void {
  for (const l of listeners) l(toasts);
}

/** Show a toast. Errors stick longer; pass durationMs=0 to keep until dismissed. */
export function showToast(msg: string, type: ToastType = "info", durationMs?: number, action?: ToastItem["action"]): number {
  const id = nextId++;
  toasts = [...toasts, { id, msg, type, action }];
  emit();
  const ttl = durationMs ?? (type === "error" ? 6000 : 3000);
  if (ttl > 0) setTimeout(() => dismissToast(id), ttl);
  return id;
}

export function dismissToast(id: number): void {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

export function subscribeToasts(fn: Listener): () => void {
  listeners.push(fn);
  fn(toasts);
  return () => { listeners = listeners.filter((l) => l !== fn); };
}
