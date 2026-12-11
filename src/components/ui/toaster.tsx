import { useEffect } from "react"
import { haptic, type HapticKind } from "@/lib/feel"
import { feelFor } from "@/components/ui/toastFeel"
import { useToast } from "@/hooks/use-toast"
import {
  Toast,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastTitle,
  ToastViewport,
} from "@/components/ui/toast"

/**
 * Fires the toast's haptic exactly once, at the moment the toast is shown. It lives INSIDE the toast, so it
 * mounts once per toast (keyed by id in the list below) and never re-fires when the list re-renders.
 */
function ToastFeel({ kind }: { kind: HapticKind }) {
  useEffect(() => {
    haptic(kind)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return null
}

export function Toaster() {
  const { toasts } = useToast()

  return (
    <ToastProvider duration={4000}>
      {toasts.map(function ({ id, title, description, action, ...props }) {
        return (
          // Toast adds toast-safe itself and merges a toast's own className (the upgrade toast's dark surface and
          // gold edge); a fixed className here, placed after the spread, used to throw that styling away.
          <Toast key={id} {...props}>
            <ToastFeel kind={feelFor(props.variant, title, description)} />
            <div className="grid gap-1">
              {title && <ToastTitle>{title}</ToastTitle>}
              {description && (
                <ToastDescription>{description}</ToastDescription>
              )}
            </div>
            {action}
            <ToastClose />
          </Toast>
        )
      })}
      <ToastViewport className="toast-viewport-safe" />
    </ToastProvider>
  )
}
