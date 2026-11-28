import { expect, test, type Page } from '@playwright/test';
import { discardThroughGuard } from '../hosted/discard-guard';

const prompt = 'Unsaved or unconfirmed work. Type Save, Discard, or Cancel.';
const htmlDialog = (id: string, button = 'Discard and continue') =>
  `<dialog id="${id}" aria-labelledby="${id}-title"><h2 id="${id}-title">Replace the current design?</h2>
    <button type="button" onclick="record('DOM discard'); this.closest('dialog').close()">${button}</button>
  </dialog>`;

async function trigger(page: Page, event: string, html = '', timeout = 5_000) {
  await page.setContent(`<button id="start" type="button">Start replacement</button><output id="result"></output>${html}
    <script>
      function record(value) { document.querySelector('#result').textContent += String(value) + ';'; }
      document.querySelector('#start').onclick = () => { ${event} };
    </script>`);
  return discardThroughGuard(page, budget => page.getByRole('button', { name: 'Start replacement' }).click({ timeout: budget }), timeout);
}

test('hosted discard bridge accepts only the legacy typed prompt', async ({ page }) => {
  await trigger(page, `record(window.prompt(${JSON.stringify(prompt)}, 'Cancel'))`);
  await expect(page.locator('#result')).toHaveText('Discard;');
});

test('hosted discard bridge clicks the explicit named HTML dialog action', async ({ page }) => {
  await trigger(page, "document.querySelector('#modern').showModal()", htmlDialog('modern'));
  await expect(page.locator('#result')).toHaveText('DOM discard;');
  await expect(page.getByRole('dialog', { name: 'Replace the current design?' })).toHaveCount(0);
});

test('hosted discard bridge fails when a file action has no guard', async ({ page }) => {
  await expect(trigger(page, "record('unguarded')", '', 1_200)).rejects.toThrow();
  await expect(page.locator('#result')).toHaveText('unguarded;');
});

test('hosted discard bridge dismisses an unrelated browser dialog and fails', async ({ page }) => {
  await expect(trigger(page, "record(window.confirm('Unrelated'))")).rejects.toThrow('discard-guard-unexpected');
  await expect(page.locator('#result')).toHaveText('false;');
});

test('hosted discard bridge rejects mixed guards before it authorizes legacy discard', async ({ page }) => {
  await expect(trigger(page, `
    const modern = document.querySelector('#modern'); modern.showModal();
    const choice = window.prompt(${JSON.stringify(prompt)}); record(choice);
    if (choice === 'Discard') modern.close();`, htmlDialog('modern'))).rejects.toThrow('discard-guard-ambiguous');
  await expect(page.locator('#result')).toHaveText('null;');
  await expect(page.getByRole('dialog', { name: 'Replace the current design?' })).toBeVisible();
});

test('hosted discard bridge rejects duplicate legacy prompts', async ({ page }) => {
  await expect(trigger(page, `record(window.prompt(${JSON.stringify(prompt)})); record(window.prompt(${JSON.stringify(prompt)}));`))
    .rejects.toThrow('discard-guard-unexpected');
  await expect(page.locator('#result')).toHaveText('Discard;null;');
});

test('hosted discard bridge rejects a stale dialog before a programmatic upload', async ({ page }) => {
  await page.setContent(`<input type="file" aria-label="Upload disposable design" onchange="record('upload')">
    <output id="result"></output>${htmlDialog('stale')}
    <script>
      function record(value) { document.querySelector('#result').textContent += String(value) + ';'; }
      document.querySelector('#stale').showModal();
    </script>`);
  const outcome = await discardThroughGuard(page, budget => page.getByLabel('Upload disposable design', { exact: true })
    .setInputFiles({ name: 'disposable.circuit.json', mimeType: 'application/json', buffer: Buffer.from('{}') },
      { timeout: budget }), 5_000).then(() => 'passed', (error: Error) => error.message);
  await expect(page.locator('#result')).toHaveText('', { timeout: 500 });
  expect(outcome).toBe('discard-guard-preexisting');
  await expect(page.getByRole('dialog', { name: 'Replace the current design?' })).toBeVisible();
});

test('hosted discard bridge bounds a trigger that never responds', async ({ page }) => {
  let release!: () => void;
  const outcome = discardThroughGuard(page, () => new Promise<void>(done => { release = done; }), 400)
    .then(() => 'passed', () => 'failed');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const watchdog = new Promise<string>(resolve => { timer = setTimeout(() => resolve('still pending'), 1_600); });
    expect(await Promise.race([outcome, watchdog])).toBe('failed');
    expect(release).toBeDefined();
  } finally {
    clearTimeout(timer);
    release?.();
    await outcome;
  }
});

test('hosted discard bridge never substitutes a different HTML button', async ({ page }) => {
  await expect(trigger(page, "document.querySelector('#modern').showModal()", htmlDialog('modern', 'Cancel'), 1_200))
    .rejects.toThrow();
  await expect(page.locator('#result')).toHaveText('');
});
