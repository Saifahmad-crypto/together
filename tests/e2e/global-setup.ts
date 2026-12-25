import { GATEWAY_URL, resetLocalTestData, assertLocalStackIsUp } from './helpers';

/**
 * Runs once before the whole e2e suite. The local test stack (scripts/dev-stack)
 * must already be running — `npm run test:e2e` starts it first.
 */
export default async function globalSetup(): Promise<void> {
  await assertLocalStackIsUp();
  await resetLocalTestData();
  // Make sure nothing from a previous run lingers in the emulated outbox.
  await fetch(`${GATEWAY_URL}/auth/v1/__test/outbox`, { method: 'DELETE' }).catch(() => undefined);
}
