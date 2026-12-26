import { useEffect, useState } from "react";
import { subscribeToasts, dismissToast, type ToastItem } from "./toast";
import { t } from "./i18n";

/** Renders the toast stack (bottom-right). Click a toast to dismiss it early. */
export default function ToastHost() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  useEffect(() => subscribeToasts(setToasts), []);
  if (!toasts.length) return null;
  return (
    <div className="toast-host">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`toast toast--${toast.type}`}
          onClick={() => dismissToast(toast.id)}
          title={t("Dismiss")}
        >
          {toast.msg}
          {toast.action && (
            <button
              className="toast-action"
              onClick={(e) => { e.stopPropagation(); dismissToast(toast.id); toast.action!.run(); }}
            >
              {toast.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
