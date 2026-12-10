import React from 'react';
import * as ToastPrimitives from '@radix-ui/react-toast';

/**
 * Action button for the upgrade toasts (undo limit). ui/toast.tsx does not export its ToastAction,
 * so this uses the Radix primitive with the same look.
 */
export const UpgradeToastAction: React.FC<{ altText: string; onClick: () => void; children: React.ReactNode }> = ({
  altText,
  onClick,
  children,
}) => (
  <ToastPrimitives.Action
    altText={altText}
    onClick={onClick}
    className="inline-flex h-8 shrink-0 items-center justify-center rounded-full border border-yellow-400/50 bg-yellow-400/10 px-3.5 text-sm font-semibold text-yellow-300 transition-colors hover:bg-yellow-400/20 focus:outline-none focus:ring-2 focus:ring-yellow-400/60"
  >
    {children}
  </ToastPrimitives.Action>
);
