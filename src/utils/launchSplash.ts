/**
 * The launch splash lives in index.html (drawn before any app code runs) and fades out once there is something
 * real on screen. DripCheck's first photo dismisses it on its own ('dl:first-photo'); every other first screen
 * (signed-out welcome, sign-up, another tab, another page, an error) calls this. Safe to call any number of times.
 */
export function hideLaunchSplash(): void {
  try {
    (window as unknown as { __dlSplash?: { hide: () => void } }).__dlSplash?.hide();
  } catch {
    /* no splash (tests, or already gone) */
  }
}
