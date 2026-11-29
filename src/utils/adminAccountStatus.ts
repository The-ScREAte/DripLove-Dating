// One place for admin account-status changes (Hold / Block / Activate / Unblock), used by the Users
// tab, the reported-chats Block button and the Debugger. Every change goes through the
// admin_update_account_status RPC, which checks the caller is an admin and writes the audit row
// (admin_actions, with the previous status). The Debugger used to update profiles directly, which
// skipped that log.
import { supabase } from '@/integrations/supabase/client';

export type AccountStatus = 'active' | 'on_hold' | 'blocked';

/** The push the person receives after the change (sent by the caller, see notifyAccountStatus). */
export const ACCOUNT_STATUS_PUSH: Record<AccountStatus, { title: string; body: string }> = {
  active: {
    title: 'Account Activated',
    body: 'Your account has been activated. You can now use all features of the app.',
  },
  on_hold: {
    title: 'Account On Hold',
    body: 'Your account has been placed on hold pending review. Please contact support for more information.',
  },
  blocked: {
    title: 'Account Blocked',
    body: 'Your account has been blocked due to policy violations. Contact support if you believe this is an error.',
  },
};

/**
 * The confirmation an admin sees before the change, spelling out what happens to the person.
 * `from` is the status they have now (Activate after Hold vs Unblock after Block read differently).
 */
export function accountStatusConfirmText(name: string, to: AccountStatus, from?: string | null): string {
  const who = name.trim() || 'this person';
  const push = ACCOUNT_STATUS_PUSH[to];
  if (to === 'on_hold') {
    return `Put ${who} on hold?\n\n- They are signed out and cannot sign in until you activate them again.\n- They get a push notification: "${push.title}".\n\nYou can undo this with Activate.`;
  }
  if (to === 'blocked') {
    return `Block ${who}?\n\n- They are signed out and cannot sign in again.\n- They get a push notification: "${push.title}".\n\nYou can undo this with Unblock.`;
  }
  const verb = from === 'blocked' ? 'Unblock' : 'Activate';
  return `${verb} ${who}?\n\n- They can sign in and use the app again.\n- They get a push notification: "${push.title}".`;
}

/** Calls the audited RPC. Throws the Supabase error on failure. */
export async function setAccountStatus(userId: string, status: AccountStatus): Promise<void> {
  const { error } = await supabase.rpc('admin_update_account_status', {
    target_user_id: userId,
    new_status: status,
  });
  if (error) throw error;
}
