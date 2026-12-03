import { expect, type Locator, type Page } from '@playwright/test';

export async function expectSourceRevision(status: Locator, sha: string) {
  const link = status.getByRole('link', { name: `${sha.slice(0, 12)} (opens in a new tab)`, exact: true });
  const full = status.getByRole('textbox', { name: 'Full source commit', exact: true });
  await expect(status).toContainText('Source commit in this tab:');
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', `https://github.com/Xuaps/independent-circuit-editor/commit/${sha}`);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(full).toBeVisible();
  await expect(full).toHaveValue(sha);
  await expect(full).toHaveAttribute('readonly', '');
  return { link, full };
}

export async function expectSourceRevisionFits(page: Page, status: Locator, full: Locator) {
  const bounds = await status.locator(':scope > div').boundingBox();
  const field = await full.boundingBox();
  const viewport = page.viewportSize();
  if (!bounds || !field || !viewport) throw new Error('Expected measurable Files status and source commit field');
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
  expect(field.x).toBeGreaterThanOrEqual(bounds.x);
  expect(field.x + field.width).toBeLessThanOrEqual(bounds.x + bounds.width);
}
