import { expect, type Dialog, type Page } from '@playwright/test';

type Within = <T>(operation: () => Promise<T>) => Promise<T>;
type PromptObservation = { report: ((htmlDialogOpen: boolean) => void) | undefined };
const observations = new WeakMap<Page, PromptObservation>();
const binding = '__circuitSmokeObserveNativePrompt';

async function observeNativePrompt(page: Page, within: Within) {
  const previous = observations.get(page);
  if (previous) return previous;
  const observation: PromptObservation = { report: undefined };
  await within(() => page.exposeBinding(binding, ({ frame }, htmlDialogOpen: unknown) => {
    if (frame === page.mainFrame() && typeof htmlDialogOpen === 'boolean') observation.report?.(htmlDialogOpen);
  }));
  await within(() => page.evaluate(name => {
    const report = (window as unknown as Record<string, (open: boolean) => Promise<void>>)[name]!;
    const nativePrompt = window.prompt.bind(window);
    // A native prompt can block the renderer before a DOM probe can check it.
    // Observe the open state synchronously, then forward the real prompt unchanged.
    window.prompt = (...args: Parameters<typeof window.prompt>) => {
      void report(document.querySelector('dialog[open]') !== null).catch(() => undefined);
      return nativePrompt(...args);
    };
  }, binding));
  observations.set(page, observation);
  return observation;
}

/** Handle exactly one supported replacement guard in the disposable smoke context. */
export async function discardThroughGuard(page: Page, action: (timeout: number) => Promise<void>, timeout: number) {
  const deadline = performance.now() + timeout;
  const remaining = () => {
    const ms = Math.floor(deadline - performance.now());
    if (ms < 1) throw new Error('discard-guard-timeout');
    return ms;
  };
  const within: Within = async operation => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const limit = remaining();
      const overdue = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('discard-guard-timeout')), limit);
      });
      return await Promise.race([operation(), overdue]);
    } finally { clearTimeout(timer); }
  };

  const observation = await observeNativePrompt(page, within);
  if (observation.report) throw new Error('discard-guard-already-active');
  const openHtmlDialog = page.locator('dialog[open]');
  const modal = openHtmlDialog.and(page.getByRole('dialog', {
    name: 'Replace the current design?', exact: true,
  }));
  let armed = false;
  let nativeCount = 0;
  let proofCount = 0;
  let legacyAccepted = false;
  let domChosen = false;
  let closing = false;
  let problem: string | undefined;
  let recordProof!: (overlap: boolean) => void;
  const proof = new Promise<boolean>(resolve => { recordProof = resolve; });
  observation.report = overlap => {
    proofCount++;
    if (proofCount > 1) problem ??= 'discard-guard-unexpected';
    recordProof(overlap);
  };
  const pending = new Set<Promise<void>>();

  const onNative = (dialog: Dialog) => {
    nativeCount++;
    const handle = (async () => {
      try {
        if (!armed || nativeCount !== 1 || domChosen || dialog.type() !== 'prompt'
            || !dialog.message().includes('Unsaved or unconfirmed work')) {
          problem ??= 'discard-guard-unexpected';
          await within(() => dialog.dismiss());
          return;
        }
        if (await within(() => proof)) {
          problem ??= 'discard-guard-ambiguous';
          await within(() => dialog.dismiss());
          return;
        }
        if (closing || problem || nativeCount !== 1 || proofCount !== 1) {
          problem ??= 'discard-guard-unexpected';
          await within(() => dialog.dismiss());
          return;
        }
        await within(() => dialog.accept('Discard'));
        legacyAccepted = true;
      } catch { problem ??= 'discard-guard-unexpected'; }
    })();
    pending.add(handle);
    void handle.then(() => pending.delete(handle));
  };

  page.on('dialog', onNative);
  try {
    // setInputFiles can run even when a stale HTML modal already blocks the UI.
    // A visible dialog must be a consequence of this action, not an old choice.
    if (await within(() => openHtmlDialog.count()) !== 0) throw new Error('discard-guard-preexisting');
    if (problem || nativeCount !== 0 || proofCount !== 0) throw new Error(problem ?? 'discard-guard-preexisting');
    armed = true;
    await within(() => action(remaining()));
    await within(() => expect.poll(async () => Boolean(problem) || legacyAccepted || await within(() => modal.count()) > 0,
      { timeout: remaining() }).toBe(true));
    if (problem) throw new Error(problem);
    const count = await within(() => modal.count());
    if (problem || nativeCount > 1) throw new Error(problem ?? 'discard-guard-unexpected');
    if (legacyAccepted) {
      if (count !== 0) throw new Error('discard-guard-ambiguous');
      return;
    }
    if (count !== 1 || nativeCount !== 0 || proofCount !== 0) throw new Error('discard-guard-ambiguous');
    domChosen = true;
    await within(() => modal.getByRole('button', { name: 'Discard and continue', exact: true }).click({ timeout: remaining() }));
    await within(() => expect(modal).toHaveCount(0, { timeout: remaining() }));
    if (problem || nativeCount !== 0 || proofCount !== 0) throw new Error(problem ?? 'discard-guard-unexpected');
  } finally {
    closing = true;
    observation.report = undefined;
    page.off('dialog', onNative);
    // Each already-running handler uses the same absolute deadline; none can
    // authorize another choice after cleanup begins.
    await Promise.all(pending);
  }
}
