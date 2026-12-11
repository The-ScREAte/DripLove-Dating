import * as React from "react"

import { recordRatingNegative } from "@/rating/ratingMoments"
import type {
  ToastActionElement,
  ToastProps,
} from "@/components/ui/toast"

const TOAST_LIMIT = 1
const TOAST_REMOVE_DELAY = 5000 // 5 seconds

type ToasterToast = Omit<ToastProps, "title"> & {
  id: string
  title?: React.ReactNode
  description?: React.ReactNode
  action?: ToastActionElement
}

const actionTypes = {
  ADD_TOAST: "ADD_TOAST",
  UPDATE_TOAST: "UPDATE_TOAST",
  DISMISS_TOAST: "DISMISS_TOAST",
  REMOVE_TOAST: "REMOVE_TOAST",
} as const

let count = 0

function genId() {
  count = (count + 1) % Number.MAX_SAFE_INTEGER
  return count.toString()
}

type ActionType = typeof actionTypes

type Action =
  | {
      type: ActionType["ADD_TOAST"]
      toast: ToasterToast
    }
  | {
      type: ActionType["UPDATE_TOAST"]
      toast: Partial<ToasterToast>
    }
  | {
      type: ActionType["DISMISS_TOAST"]
      toastId?: ToasterToast["id"]
    }
  | {
      type: ActionType["REMOVE_TOAST"]
      toastId?: ToasterToast["id"]
    }

interface State {
  toasts: ToasterToast[]
}

const toastTimeouts = new Map<string, ReturnType<typeof setTimeout>>()

const addToRemoveQueue = (toastId: string) => {
  if (toastTimeouts.has(toastId)) {
    return
  }

  const timeout = setTimeout(() => {
    toastTimeouts.delete(toastId)
    dispatch({
      type: "REMOVE_TOAST",
      toastId: toastId,
    })
  }, TOAST_REMOVE_DELAY)

  toastTimeouts.set(toastId, timeout)
}

const reducer = (state: State, action: Action): State => {
  switch (action.type) {
    case "ADD_TOAST":
      return {
        ...state,
        toasts: [action.toast, ...state.toasts].slice(0, TOAST_LIMIT),
      }

    case "UPDATE_TOAST":
      return {
        ...state,
        toasts: state.toasts.map((t) =>
          t.id === action.toast.id ? { ...t, ...action.toast } : t
        ),
      }

    case "DISMISS_TOAST": {
      const { toastId } = action

      // ! Side effects ! - This could be extracted into a dismissToast() action,
      // but I'll keep it here for simplicity
      if (toastId) {
        addToRemoveQueue(toastId)
      } else {
        state.toasts.forEach((toast) => {
          addToRemoveQueue(toast.id)
        })
      }

      return {
        ...state,
        toasts: state.toasts.map((t) =>
          t.id === toastId || toastId === undefined
            ? {
                ...t,
                open: false,
              }
            : t
        ),
      }
    }
    case "REMOVE_TOAST":
      if (action.toastId === undefined) {
        return {
          ...state,
          toasts: [],
        }
      }
      return {
        ...state,
        toasts: state.toasts.filter((t) => t.id !== action.toastId),
      }
  }
}

const listeners: Array<(state: State) => void> = []

let memoryState: State = { toasts: [] }

function dispatch(action: Action) {
  memoryState = reducer(memoryState, action)
  listeners.forEach((listener) => {
    listener(memoryState)
  })
}

type Toast = Omit<ToasterToast, "id">

const getText = (node: React.ReactNode): string => {
  if (typeof node === "string") return node
  if (typeof node === "number") return String(node)
  return ""
}

export const shouldShowToast = (props: Toast): boolean => {
  // An error the member has to know about (an action failed): always.
  if (props.variant === "destructive") return true

  // The admin area needs every confirmation ("Saved", "Match created", "User deleted"); the quiet filter
  // below is for members only.
  if (typeof document !== "undefined" && document.querySelector(".admin-page-container")) return true

  const title = getText(props.title).toLowerCase()
  const description = getText(props.description).toLowerCase()
  const text = `${title} ${description}`.trim()

  // The app is kept quiet: a plain confirmation ("Saved", "Updated", "Premium is back on", "Welcome to Premium") is never a
  // toast - the screen itself already shows the change. What is left is only what a member must know:
  //   1. money: a payment / purchase / subscription / store problem (or a purchase that is safe but waiting)
  //   2. security: the session or sign-in
  //   3. a real failure that was not marked as an error
  const money = /(payment|purchase|subscription|billing|charged|restore|app store|google play|premium)/.test(text)
  const moneyProblem = /(couldn't|could not|can't|failed|unable|unavailable|safe|linked|paused|problem|issue|try again|expired|taking longer|confirm|not available)/.test(text)
  if (money && moneyProblem) return true
  if (/(session expired|signed out|sign in again|please sign in|log in again|linked to another account)/.test(text)) return true
  if (/(couldn't|could not|can't|cannot|failed|failure|unable|denied|timed out|timeout)/.test(text)) return true

  // Everything else (successes, tips, welcomes, refreshed, copied, saved ...): not shown.
  return false
}

// The same message is never shown twice within a few seconds (a retry loop or a redelivered purchase used to stack the identical
// pop-up again and again). A different message, or the same one later, shows as usual.
const DUPLICATE_TOAST_WINDOW_MS = 5000
const recentToasts = new Map<string, number>()
const isDuplicateToast = (props: Toast): boolean => {
  const key = `${getText(props.title)}|${getText(props.description)}`
  if (key === "|") return false // nothing to compare (custom content)
  const now = Date.now()
  for (const [k, at] of recentToasts) if (now - at > DUPLICATE_TOAST_WINDOW_MS) recentToasts.delete(k)
  if (recentToasts.has(key)) return true
  recentToasts.set(key, now)
  return false
}

function toast({ ...props }: Toast) {
  const id = genId()
  // A visible error is a bad moment - keeps the store-review engine quiet for a while.
  if (props.variant === "destructive") recordRatingNegative("error_toast")

  const update = (props: ToasterToast) =>
    dispatch({
      type: "UPDATE_TOAST",
      toast: { ...props, id },
    })
  const dismiss = () => dispatch({ type: "DISMISS_TOAST", toastId: id })

  if (!shouldShowToast(props) || isDuplicateToast(props)) {
    return {
      id: id,
      dismiss,
      update,
    }
  }

  dispatch({
    type: "ADD_TOAST",
    toast: {
      ...props,
      id,
      open: true,
      onOpenChange: (open) => {
        if (!open) dismiss()
      },
    },
  })

  return {
    id: id,
    dismiss,
    update,
  }
}

function useToast() {
  const [state, setState] = React.useState<State>(memoryState)

  React.useEffect(() => {
    listeners.push(setState)
    return () => {
      const index = listeners.indexOf(setState)
      if (index > -1) {
        listeners.splice(index, 1)
      }
    }
  }, [state])

  return {
    ...state,
    toast,
    dismiss: (toastId?: string) => dispatch({ type: "DISMISS_TOAST", toastId }),
  }
}

export { useToast, toast }
