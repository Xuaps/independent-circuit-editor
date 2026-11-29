import { test, expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { inspectProject, place } from './helpers/authoring';

test('blank local authoring workspace renders without browser errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const external: string[] = [];
  page.on('request', request => { if (new URL(request.url()).hostname !== '127.0.0.1') external.push(request.url()); });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Independent Circuit Editor' })).toBeVisible();
  await expect(page.getByRole('status')).toContainText('Blank project.');
  await expect(page.getByRole('img', { name: 'Circuit drawing canvas' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Objects (0 symbols)' })).toBeVisible();
  expect(errors).toEqual([]);
  expect(external).toEqual([]);
});

test.describe('editor issue reporting', () => {
  test.use({ serviceWorkers: 'block' });
  const issuesUrl = 'https://github.com/Xuaps/independent-circuit-editor/issues';
  const reportLabel = 'Report an issue on GitHub';
  const publicNote = 'Posts are public. A GitHub account is needed to post or comment. Your drawing isn’t attached.';
  const historyFooter = (page: Page) => page.locator('footer.history-bar');
  const reportLink = (footer: Locator) => footer.getByRole('link', { name: reportLabel, exact: true });
  const noteText = (footer: Locator) => footer.getByText(publicNote, { exact: true });

  async function blockOffOrigin(context: BrowserContext, editorOrigin: string) {
    const offOrigin: string[] = [];
    await context.route(url => url.origin !== editorOrigin, async route => {
      offOrigin.push(route.request().url());
      await route.abort();
    });
    return offOrigin;
  }

  async function expectReportFocus(page: Page, from: Locator) {
    await from.focus();
    await expect(from).toBeFocused();
    await page.keyboard.press('Tab');
    const report = reportLink(historyFooter(page));
    await expect(report).toBeFocused();
    await expect(report).toBeInViewport({ ratio: 1 });
    await expect(report).toHaveCSS('outline-style', 'solid');
    expect(await report.evaluate(element => element.matches(':focus-visible') && parseFloat(getComputedStyle(element).outlineWidth) > 0)).toBe(true);
  }

  test('compact editor exposes a safe issue-report link without contacting the tracker', async ({ page, context, baseURL }) => {
    const offOrigin = await blockOffOrigin(context, new URL(baseURL!).origin);
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Independent Circuit Editor', exact: true })).toBeVisible();
    await expect(page.getByRole('status')).toContainText('Blank project.');
    const canvas = page.getByRole('img', { name: 'Circuit drawing canvas', exact: true });
    await expect(canvas).toBeVisible();
    await page.getByRole('button', { name: 'Lamp', exact: true }).click();
    await canvas.click();
    await expect(page.getByRole('heading', { name: 'Objects (1 symbols)', exact: true })).toBeVisible();
    await expect(page.getByTestId('design-status')).toContainText('Unsaved changes');
    const readDraft = () => page.evaluate(() => localStorage.getItem('independent-circuit:recovery:v1') ?? '');
    await expect.poll(readDraft).toContain('"core.lamp"');
    const draft = await readDraft();
    expect(offOrigin, 'No off-origin requests during load and ordinary editing').toEqual([]);

    const footer = historyFooter(page);
    const report = reportLink(footer);
    const note = noteText(footer);
    await expect(report, 'Report an issue on GitHub should be visible after local editing').toBeVisible();
    await expect(report).toBeInViewport({ ratio: 1 });
    await expect(note).toBeVisible();
    await expect(note).toBeInViewport({ ratio: 1 });
    await expect(note).toHaveAttribute('id', /^\S+$/);
    await expect(report).toHaveAttribute('aria-describedby', (await note.getAttribute('id'))!);
    await expect(report).toHaveAccessibleDescription(publicNote);
    await expect(report).toHaveJSProperty('tagName', 'A');
    await expect(report).toHaveAttribute('href', issuesUrl);
    await expect(report).toHaveAttribute('target', '_blank');
    await expect(report).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(footer.getByRole('button', { name: 'Undo (1)', exact: true })).toBeEnabled();
    await expect(footer.getByRole('button', { name: 'Redo (0)', exact: true })).toBeDisabled();
    await expectReportFocus(page, footer.getByRole('button', { name: 'Undo (1)', exact: true }));

    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.print-design')).toBeVisible();
    await expect(page.locator(`a[href="${issuesUrl}"]`)).toBeHidden();
    await expect(note).toBeHidden();
    await page.emulateMedia({ media: 'screen' });
    await expect(canvas).toBeVisible();
    expect(await readDraft()).toBe(draft);
    expect(offOrigin).toEqual([]);
  });

  async function expectCompactFooter(page: Page, mode: 'Editing' | 'Running' | 'Paused', stableNoteId?: string) {
    const footer = historyFooter(page);
    const report = reportLink(footer);
    const note = noteText(footer);
    const history = footer.getByRole('navigation', { name: 'History', exact: true });
    const cue = footer.getByText(`${mode === 'Editing' ? 'DESIGN · applied changes only' : 'LIVE · acknowledged worker state'} · Potential is not current`, { exact: true });
    const modelLimit = footer.getByText('Educational simulation · ideal 24 V DC · Not for real electrical installations.', { exact: true });
    await footer.scrollIntoViewIfNeeded();
    for (const item of [report, note, history, cue, modelLimit]) {
      await expect(item).toBeVisible();
      await expect(item).toBeInViewport({ ratio: 1 });
    }
    await expect(history.getByRole('button', { name: `Undo (${mode === 'Editing' ? 0 : 1})`, exact: true })).toBeDisabled();
    await expect(history.getByRole('button', { name: 'Redo (0)', exact: true })).toBeDisabled();
    await expect(note).toHaveAttribute('id', stableNoteId ?? /^\S+$/);
    const noteId = (await note.getAttribute('id'))!;
    await expect(report).toHaveAttribute('aria-describedby', noteId);

    const geometry = await footer.evaluate((element, { href, noteId }) => {
      const report = element.querySelector(`a[href="${href}"]`)!;
      const note = document.getElementById(noteId)!;
      const edges = ({ left, right, top, bottom }: DOMRect) => ({ left, right, top, bottom });
      const textRects = (item: Element) => {
        const range = document.createRange();
        range.selectNodeContents(item);
        return Array.from(range.getClientRects(), edges);
      };
      const siblings = Array.from(element.children).filter(child => !child.contains(report) && !child.contains(note));
      return {
        footer: edges(element.getBoundingClientRect()),
        viewport: { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight },
        pageWidth: document.documentElement.scrollWidth,
        footerOverflow: element.scrollWidth - element.clientWidth,
        report: textRects(report), note: textRects(note),
        siblings: siblings.flatMap(textRects),
      };
    }, { href: issuesUrl, noteId });
    expect(geometry.pageWidth, 'page has no horizontal overflow').toBeLessThanOrEqual(geometry.viewport.width);
    expect(geometry.footerOverflow, 'footer does not clip overflowing content').toBeLessThanOrEqual(0);
    const lines = [...geometry.report, ...geometry.note, ...geometry.siblings];
    expect(geometry.report.length).toBeGreaterThan(0);
    expect(geometry.note.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line.left, 'footer text starts inside the viewport and footer').toBeGreaterThanOrEqual(Math.max(0, geometry.footer.left));
      expect(line.right, 'footer text ends inside the viewport and footer').toBeLessThanOrEqual(Math.min(geometry.viewport.width, geometry.footer.right));
      expect(line.top).toBeGreaterThanOrEqual(Math.max(0, geometry.footer.top));
      expect(line.bottom).toBeLessThanOrEqual(Math.min(geometry.viewport.height, geometry.footer.bottom));
    }
    type Edges = typeof geometry.footer;
    const gap = (a: Edges, b: Edges) => Math.hypot(
      Math.max(0, a.left - b.right, b.left - a.right), Math.max(0, a.top - b.bottom, b.top - a.bottom),
    );
    const intersects = (a: Edges, b: Edges) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    for (const line of geometry.report) {
      expect([...geometry.note, ...geometry.siblings].some(other => intersects(line, other)), 'report text does not overlap note or other footer content').toBe(false);
    }
    for (const line of geometry.note) {
      expect(geometry.siblings.some(other => intersects(line, other)), 'note text does not overlap other footer content').toBe(false);
    }
    expect(Math.min(...geometry.report.flatMap(line => geometry.note.map(other => gap(line, other)))), 'note is visibly grouped with the report link').toBeLessThanOrEqual(24);

    if (geometry.viewport.width === 1024) {
      const canvas = page.getByRole('img', { name: 'Circuit drawing canvas', exact: true });
      await expect(canvas).toBeInViewport({ ratio: 1 });
      const canvasBox = (await canvas.boundingBox())!;
      expect(canvasBox.height, 'compact desktop keeps a usable drawing stage').toBeGreaterThanOrEqual(360);
      expect(canvasBox.y + canvasBox.height, 'footer stays below the canvas').toBeLessThanOrEqual(geometry.footer.top);
    }
    return noteId;
  }

  test('issue-report footer fits compact phones and desktop in Editing, Running and Paused', async ({ page, context, baseURL }) => {
    const offOrigin = await blockOffOrigin(context, new URL(baseURL!).origin);
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/');
    await expect(page.getByRole('status')).toContainText('Blank project.');
    let stableNoteId: string | undefined;
    for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 1024, height: 768 }]) {
      await test.step(`${viewport.width}px blank Editing`, async () => {
        await page.setViewportSize(viewport);
        stableNoteId = await expectCompactFooter(page, 'Editing', stableNoteId);
        await expectReportFocus(page, page.locator('.diagnostics > summary'));
      });
    }

    await inspectProject(page);
    await place(page, 'DC source', 100, 100);
    const run = page.getByRole('button', { name: 'Run', exact: true });
    const pause = page.getByRole('button', { name: 'Pause', exact: true });
    for (const [control, mode] of [[run, 'Running'], [pause, 'Paused']] as const) {
      await test.step(`1024px populated ${mode}`, async () => {
        await control.click();
        await expect(page.getByRole('heading', { name: `Simulation — ${mode}`, exact: true })).toBeVisible();
        await expectCompactFooter(page, mode, stableNoteId);
      });
    }
    expect(offOrigin).toEqual([]);
  });
});
