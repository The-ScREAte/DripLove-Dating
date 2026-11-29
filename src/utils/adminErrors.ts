// Admin screens used to put raw database / edge-function error text straight into toasts
// ("new row violates row-level security policy for table ...", "Edge Function returned a
// non-2xx status code", "Failed to fetch"). This turns an error into one short, clear sentence
// for the admin; the raw error still goes to the console for debugging.

interface ErrorShape {
  code?: string;
  status?: number;
  name?: string;
  message?: string;
}

const shape = (error: unknown): ErrorShape => {
  if (!error || typeof error !== 'object') return { message: typeof error === 'string' ? error : undefined };
  return error as ErrorShape;
};

/**
 * One clear sentence describing what went wrong, for an admin toast.
 * `fallback` is the action-specific message ("Could not delete this face.") used when the
 * error is not one of the well-known kinds below.
 */
export function friendlyAdminError(error: unknown, fallback: string): string {
  const e = shape(error);
  const msg = (e.message || '').toLowerCase();
  const code = e.code || '';

  if (msg.includes('failed to fetch') || msg.includes('networkerror') || msg.includes('network request failed') || msg.includes('load failed')) {
    return 'No connection to the server. Check the internet connection and try again.';
  }
  if (code === 'PGRST301' || msg.includes('jwt expired') || msg.includes('invalid jwt') || e.status === 401) {
    return 'Your session has expired. Sign out and sign in again, then retry.';
  }
  if (code === '42501' || msg.includes('row-level security') || msg.includes('permission denied') || msg.includes('admin access required') || msg.includes('unauthorized')) {
    return 'The server refused this action for your account (admin access required).';
  }
  if (code === '23505' || msg.includes('duplicate key')) {
    return 'This already exists - nothing was changed.';
  }
  if (code === 'PGRST202' || code === '42883' || msg.includes('could not find the function')) {
    return `${fallback} A database update this screen needs is not installed yet.`;
  }
  if (code === '57014' || msg.includes('statement timeout') || msg.includes('timed out')) {
    return `${fallback} The server took too long - try again in a minute.`;
  }
  return fallback;
}

/**
 * Some admin RPCs answer { success: false, error: '...' } with a sentence written for people
 * ("Match already exists between Ama and Kofi") but wrap unexpected failures as
 * "Database error: <raw SQL message>". Keep the first kind, replace the second with `fallback`.
 */
export function serverMessageOr(message: string | null | undefined, fallback: string): string {
  const m = (message || '').trim();
  if (!m) return fallback;
  if (/^database error/i.test(m) || /violates|constraint|relation "|column "|syntax error|permission denied|row-level security|jwt|pgrst|non-2xx|failed to fetch/i.test(m)) {
    return fallback;
  }
  return m;
}
