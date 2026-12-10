import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The toaster once put a fixed className after {...props}, which threw away a toast's own styling:
// the upgrade toast's dark surface and gold edge came out as the plain default look. Toast itself adds
// toast-safe and merges className, so the toaster must pass the props through untouched.
describe('toaster', () => {
  it('does not override a toast\'s own className', () => {
    const toaster = readFileSync(new URL('../components/ui/toaster.tsx', import.meta.url), 'utf8');
    expect(toaster).not.toMatch(/\{\.\.\.props\}\s+className=/);
    const toast = readFileSync(new URL('../components/ui/toast.tsx', import.meta.url), 'utf8');
    expect(toast).toMatch(/cn\(toastVariants\(\{ variant \}\), "toast-safe", className\)/);
  });
});
