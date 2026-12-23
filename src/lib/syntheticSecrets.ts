/**
 * Synthetic credential fixtures for tests.
 *
 * These values are FAKE test data that match LeakLens's own detection
 * patterns by design (a Slack bot token, Stripe live/test secret keys).
 * They are assembled from fragments at runtime so that no static,
 * credential-shaped literal ever appears in the source tree — GitHub
 * Push Protection scans pushed content and would otherwise block the
 * commit as a detected secret.
 *
 * Never use these (or any real credential) outside of tests.
 */

/** Synthetic Slack bot token (xoxb- prefixed, fake). */
export const SLACK_BOT_TOKEN = [
  'xoxb',
  '1234567890',
  '987654321',
  'abcdefghijklmnopqrstuvwx',
].join('-')

/** Synthetic Stripe live-mode secret key (sk_live_ prefixed, fake). */
export const STRIPE_LIVE_KEY = ['sk', 'live', '4eC39HqLyjWDarjtT1zdp7dc'].join('_')

/** Synthetic Stripe test-mode secret key (sk_test_ prefixed, fake). */
export const STRIPE_TEST_KEY = ['sk', 'test', '4eC39HqLyjWDarjtT1zdp7dc'].join('_')
