import { expect, test } from '@playwright/test';

test('Files status reports the unstamped source commit as unavailable', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Independent Circuit Editor', exact: true })).toBeVisible();

  const status = page.locator('details.file-feedback');
  const summary = status.locator('summary');
  await expect(summary).toBeVisible();
  await expect(summary).toHaveText('Not confirmed saved');
  await expect(status).not.toHaveAttribute('open', /.*/);
  await summary.click();
  await expect(status).toHaveAttribute('open', /.*/);

  await expect(status.getByText('Source commit in this tab: unavailable.', { exact: true })).toBeVisible();
  await expect(status.locator('a[href^="https://github.com/Xuaps/independent-circuit-editor/commit/"]')).toHaveCount(0);
  await expect(status.getByRole('textbox', { name: 'Full source commit', exact: true })).toHaveCount(0);
});
