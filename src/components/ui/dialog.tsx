import * as React from "react"
import * as DialogPrimitive from "@radix-ui/react-dialog"

import { cn } from "@/lib/utils"

const hasDialogDescription = (node: React.ReactNode): boolean => {
  const stack: React.ReactNode[] = [node];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === null || current === undefined || typeof current === "boolean") continue;

    if (Array.isArray(current)) {
      for (const child of current) stack.push(child);
      continue;
    }

    if (React.isValidElement(current)) {
      // Detect Radix or wrapped Description components.
      if (current.type === DialogPrimitive.Description) return true;
      const typeAny = current.type as any;
      if (typeAny?.displayName === DialogPrimitive.Description.displayName || typeAny?.displayName === "DialogDescription") {
        return true;
      }

      if (current.props?.children) stack.push(current.props.children);
    }
  }
  return false;
};

const Dialog = DialogPrimitive.Root

const DialogTrigger = DialogPrimitive.Trigger

const DialogPortal = DialogPrimitive.Portal

const DialogClose = DialogPrimitive.Close

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      // dl-overlay: the shared backdrop fade (src/motion.css), opacity only.
      "fixed inset-0 z-50 bg-transparent dl-overlay",
      className
    )}
    {...props}
  />
))
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
    hideCloseButton?: boolean;
  }
>(({ className, children, hideCloseButton = false, ...props }, ref) => (
  <DialogPortal>
    <DialogOverlay />
    <DialogPrimitive.Content
      ref={ref}
      className={cn(
        // bg-background/text-foreground (not hardcoded neutral-900/white) so
        // this follows whichever theme scope it renders in - the app's
        // global dark theme by default, or the admin panel's deliberate
        // light-theme override (.admin-page-container in index.css). A
        // hardcoded dark background with hardcoded white text ignored that
        // override entirely, so every admin dialog's inputs (which DO read
        // the same variables) ended up rendering white-on-white.
        // dl-dialog: the shared enter / exit (src/motion.css). It assumes the translate(-50%, -50%) centring
        // in the classes below, so keep that centring if this is ever restyled.
        "fixed left-[50%] top-[50%] z-50 grid w-[calc(100%-2rem)] max-w-lg max-h-[90dvh] overflow-y-auto translate-x-[-50%] translate-y-[-50%] gap-4 rounded-card dl-surface-light border border-black/10 bg-background text-foreground p-6 shadow-dl-lg dl-dialog sm:rounded-lg",
        className
      )}
      {...props}
      {...(props["aria-describedby"] === undefined && !hasDialogDescription(children)
        ? { "aria-describedby": undefined }
        : {})}
    >
      {children}
    </DialogPrimitive.Content>
  </DialogPortal>
))
DialogContent.displayName = DialogPrimitive.Content.displayName

const DialogHeader = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "flex flex-col space-y-1.5 text-center sm:text-left",
      className
    )}
    {...props}
  />
)
DialogHeader.displayName = "DialogHeader"

const DialogFooter = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2",
      className
    )}
    {...props}
  />
)
DialogFooter.displayName = "DialogFooter"

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn(
      "text-lg font-semibold leading-none tracking-tight",
      className
    )}
    {...props}
  />
))
DialogTitle.displayName = DialogPrimitive.Title.displayName

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn("text-sm text-muted-foreground", className)}
    {...props}
  />
))
DialogDescription.displayName = DialogPrimitive.Description.displayName

export {
  Dialog,
  
  
  
  
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
}
