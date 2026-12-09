import type { ReactNode } from "react"
import type { HapticKind } from "@/lib/feel"

const textOf = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number" ? String(node) : ""

// The same words hooks/use-toast.ts lets through when a warning/error was sent without the destructive
// variant: such a toast LOOKS like a default one but is a failure, so it must FEEL like one.
const WARNING_WORDS = /(warning|warn)/i
const ERROR_WORDS = /(error|failed|failure|unable|cannot|can't|invalid|denied|expired|timeout|not found|missing)/i

/**
 * What a toast should feel like. A destructive toast is an error, and a plain one that reports a failure or a warning
 * is too. Everything else is just information ("One moment", "Link copied", a progress note), and information is not a
 * victory: it gets the lightest tap, never the double-tap "success" that is kept for real wins (a match, a sent message).
 */
export const feelFor = (variant: string | null | undefined, title: ReactNode, description: ReactNode): HapticKind => {
  if (variant === "destructive") return "error"
  const words = `${textOf(title)} ${textOf(description)}`
  if (WARNING_WORDS.test(words)) return "warning"
  if (ERROR_WORDS.test(words)) return "error"
  return "light"
}
