import * as React from "react"
import * as ToastPrimitives from "@radix-ui/react-toast"
import { cva, type VariantProps } from "class-variance-authority"
import { X } from "lucide-react"

import { cn } from "@/lib/utils"
import { extraSwipeAxis, extraSwipeDismisses, type ExtraSwipe } from "@/components/ui/toastSwipe"

const ToastProvider = ToastPrimitives.Provider

const ToastViewport = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Viewport>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Viewport>
>(({ className, ...props }, ref) => (
  <ToastPrimitives.Viewport
    ref={ref}
    className={cn(
      // Make the viewport non-interactive so the container itself doesn't
      // intercept touches; individual toasts remain `pointer-events-auto`.
      "toast-viewport-safe fixed top-0 z-[100000] flex max-h-screen w-full flex-col-reverse p-4 sm:bottom-0 sm:right-0 sm:top-auto sm:flex-col md:max-w-[420px] pointer-events-none",
      className
    )}
    {...props}
  />
))
ToastViewport.displayName = ToastPrimitives.Viewport.displayName

const toastVariants = cva(
  // dl-toast (src/motion.css) owns the whole motion: drop in, leave the way it came, follow the finger on a
  // swipe (no transition while dragging), spring back on cancel, keep going on a fling. Opacity/transform only.
  "group pointer-events-auto relative flex w-full items-center justify-between space-x-2 overflow-hidden rounded-md border p-3 pr-6 shadow-lg dl-toast text-xs sm:text-sm max-w-[90vw] sm:max-w-[420px] min-w-[180px] pointer-events-auto",
  {
    variants: {
      variant: {
        default: "border border-pink-500/40 bg-black text-white",
        destructive:
          "destructive group border-red-400/60 bg-red-950 text-white",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

const Toast = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Root>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Root> &
    VariantProps<typeof toastVariants>
>(({ className, variant, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onOpenChange, ...props }, ref) => {
  // Radix swipes a toast away to the right only. Left and up are added here (see toastSwipe.ts), so every way a thumb
  // flicks a notification away works, like the in-app banner. A rightward swipe is left entirely to Radix.
  const drag = React.useRef<{ x: number; y: number; t: number; dir: ExtraSwipe | 'none' | 'pending' } | null>(null)

  const finish = (el: HTMLElement, dx: number, dy: number, speed: number) => {
    const dir = drag.current?.dir
    drag.current = null
    if (dir !== "left" && dir !== "up") return
    if (extraSwipeDismisses(dir, dx, dy, speed)) {
      el.style.transition = "transform 200ms ease-in, opacity 180ms ease-in"
      el.style.transform = dir === "left" ? "translate3d(-120%, 0, 0)" : "translate3d(0, -140%, 0)"
      el.style.opacity = "0"
      window.setTimeout(() => onOpenChange?.(false), 170)
    } else {
      el.style.transition = "transform 240ms cubic-bezier(0.2, 0.9, 0.25, 1), opacity 160ms ease-out"
      el.style.transform = ""
      el.style.opacity = ""
    }
  }

  return (
    <ToastPrimitives.Root
      ref={ref}
      className={cn(toastVariants({ variant }), "toast-safe", className)}
      onOpenChange={onOpenChange}
      onPointerDown={(e) => {
        onPointerDown?.(e)
        drag.current = { x: e.clientX, y: e.clientY, t: e.timeStamp, dir: "pending" }
      }}
      onPointerMove={(e) => {
        onPointerMove?.(e)
        const g = drag.current
        if (!g || g.dir === "none") return
        const dx = e.clientX - g.x
        const dy = e.clientY - g.y
        if (g.dir === "pending") {
          g.dir = extraSwipeAxis(dx, dy)
          if (g.dir === "pending") return
          if (g.dir === "none") return
        }
        // left / up: the toast follows the finger (transform and opacity only, no transition while it does)
        const el = e.currentTarget
        el.style.transition = "none"
        el.style.transform = g.dir === "left" ? `translate3d(${Math.min(0, dx)}px, 0, 0)` : `translate3d(0, ${Math.min(0, dy)}px, 0)`
        el.style.opacity = String(Math.max(0.25, 1 - (g.dir === "left" ? -dx / 260 : -dy / 120)))
      }}
      onPointerUp={(e) => {
        onPointerUp?.(e)
        const g = drag.current
        if (!g) return
        const dx = e.clientX - g.x
        const dy = e.clientY - g.y
        const elapsed = Math.max(1, e.timeStamp - g.t)
        finish(e.currentTarget, dx, dy, (g.dir === "left" ? -dx : -dy) / elapsed)
      }}
      onPointerCancel={(e) => {
        onPointerCancel?.(e)
        finish(e.currentTarget, 0, 0, 0)
      }}
      {...props}
    />
  )
})
Toast.displayName = ToastPrimitives.Root.displayName

const ToastAction = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Action>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Action>
>(({ className, ...props }, ref) => (
  <ToastPrimitives.Action
    ref={ref}
    className={cn(
      "inline-flex h-8 shrink-0 items-center justify-center rounded-md border bg-transparent px-3 text-sm font-medium ring-offset-background transition-colors hover:bg-secondary focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 group-[.destructive]:border-muted/40 group-[.destructive]:hover:border-destructive/30 group-[.destructive]:hover:bg-destructive group-[.destructive]:hover:text-destructive-foreground group-[.destructive]:focus:ring-destructive",
      className
    )}
    {...props}
  />
))
ToastAction.displayName = ToastPrimitives.Action.displayName

const ToastClose = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Close>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Close>
>(({ className, ...props }, ref) => (
  <ToastPrimitives.Close
    ref={ref}
    className={cn(
      "absolute right-2 top-2 rounded-md p-1 text-white/50 opacity-0 transition-[opacity,transform] [transition-duration:var(--dl-dur-fast)] hover:text-white active:scale-90 active:text-white active:opacity-100 focus:opacity-100 focus:outline-none focus:ring-2 group-hover:opacity-100 group-[.destructive]:text-red-300 group-[.destructive]:hover:text-red-50 group-[.destructive]:focus:ring-red-400 group-[.destructive]:focus:ring-offset-red-600",
      className
    )}
    toast-close=""
    {...props}
  >
    <X className="h-4 w-4" />
  </ToastPrimitives.Close>
))
ToastClose.displayName = ToastPrimitives.Close.displayName

const ToastTitle = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Title>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Title>
>(({ className, ...props }, ref) => (
  <ToastPrimitives.Title
    ref={ref}
    className={cn("text-xs font-semibold sm:text-sm", className)}
    {...props}
  />
))
ToastTitle.displayName = ToastPrimitives.Title.displayName

const ToastDescription = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Description>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Description>
>(({ className, ...props }, ref) => (
  <ToastPrimitives.Description
    ref={ref}
    className={cn("text-xs opacity-90 sm:text-sm", className)}
    {...props}
  />
))
ToastDescription.displayName = ToastPrimitives.Description.displayName

type ToastProps = React.ComponentPropsWithoutRef<typeof Toast>

type ToastActionElement = React.ReactElement<typeof ToastAction>

export {
  type ToastProps,
  type ToastActionElement,
  ToastProvider,
  ToastViewport,
  Toast,
  ToastTitle,
  ToastDescription,
  ToastClose,
  
}
