import { expect, type Page, type Response, type TestInfo } from '@playwright/test';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, cp, mkdir, mkdtemp, readdir, readFile, rm, symlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const marker = 'scratch-a-executed';
// A fixture identity, not a claim that scratch A was built from a historical commit.
export const scratchSourceRevision = 'a13579bda13579bda13579bda13579bda13579bd';
const workerPath = '/service-worker.js';
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function productionBuild(dir: string, label: 'A' | 'B') {
  const files = new Map<string, Buffer>();
  for (const file of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (file.isFile()) {
      const path = join(file.parentPath, file.name);
      files.set(path.slice(dir.length), await readFile(path));
    }
  }
  const html = files.get('/index.html')!, worker = files.get(workerPath)!;
  files.set('/', html);
  const entryPath = html.toString().match(/<script\b[^>]*\btype="module"[^>]*\bsrc="(\/assets\/[^"/]+\.js)"/)?.[1];
  const cacheVersion = worker.toString().match(/\bcacheName = prefix \+ "([a-f0-9]{20})"/)?.[1];
  if (!entryPath || !cacheVersion || !files.has(entryPath)) throw new Error(`Missing production entry or cache version in build ${label}`);
  const shellDigest = sha256(html), entryDigest = sha256(files.get(entryPath)!), workerDigest = sha256(worker);
  expect(worker.toString()).toContain(JSON.stringify(shellDigest));
  expect(files.get(entryPath)!.includes(marker)).toBe(label === 'A');
  return { label, files, entryPath, shellDigest, entryDigest, workerDigest, cacheName: `independent-circuit-static-${cacheVersion}` };
}

type Build = Awaited<ReturnType<typeof productionBuild>>;
type Builds = { a: Build; b: Build };

export async function editorUpdateBuilds(): Promise<Builds> {
  const root = process.cwd();
  const b = await productionBuild(resolve(root, 'dist/ui'), 'B');
  const scratch = await mkdtemp(join(tmpdir(), 'editor-update-a-'));
  try {
    await mkdir(join(scratch, 'design'));
    for (const name of ['package.json', 'package-lock.json', 'index.html', 'tsconfig.json', 'vite.config.ts', 'design/contracts', 'public', 'src']) {
      await cp(join(root, name), join(scratch, name), { recursive: true });
    }
    await appendFile(join(scratch, 'src/ui/main.tsx'), `\ndocument.documentElement.dataset.editorUpdateFixture = '${marker}';\n`);
    const localModules = join(root, 'node_modules');
    const scratchModules = join(scratch, 'node_modules');
    await mkdir(scratchModules);
    for (const entry of await readdir(localModules, { withFileTypes: true })) {
      if (!entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink())) {
        await symlink(join(localModules, entry.name), join(scratchModules, entry.name), 'dir');
      }
    }
    // Use the same Vite pipeline, with the fixture revision scoped to scratch A's build.
    await promisify(execFile)(process.execPath, [join(scratchModules, 'vite/bin/vite.js'), 'build'], {
      cwd: scratch, timeout: 25_000, killSignal: 'SIGKILL',
      env: { ...process.env, VITE_EDITOR_SOURCE_REVISION: scratchSourceRevision },
    });
    const a = await productionBuild(join(scratch, 'dist/ui'), 'A');
    for (const key of ['shellDigest', 'entryPath', 'entryDigest', 'workerDigest', 'cacheName'] as const) {
      expect(a[key], `independent production ${key}`).not.toBe(b[key]);
    }
    expect(a.files.has(b.entryPath)).toBe(false);
    console.log('editor-update production pins', JSON.stringify([a, b].map(({ files, ...pins }) => pins)));
    return { a, b };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

type RequestReceipt = { build: 'A' | 'B'; path: string; status: number };

export async function withEditorUpdateServer<T>(
  builds: Builds, info: TestInfo, scenario: (server: {
    origin: string;
    hold(path: string): () => void;
    publishB(options?: { missingEntry: boolean }): void;
    sent: RequestReceipt[];
  }) => Promise<T>,
): Promise<T> {
  let build = builds.a, missingEntry = false;
  let gate: { path: string; open: Promise<void>; release(): void } | undefined;
  const sent: RequestReceipt[] = [];
  const server = createServer(async (request, response) => {
    const current = build, path = request.url ?? '';
    const body = missingEntry && path === current.entryPath ? undefined : current.files.get(path);
    const status = body ? 200 : 404;
    if (gate?.path === path) await gate.open;
    const type = path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css'
      : path.endsWith('.json') ? 'application/json' : path === '/' || path.endsWith('.html') ? 'text/html' : 'application/octet-stream';
    sent.push({ build: current.label, path, status });
    response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    response.end(body);
  });
  await new Promise<void>((ready, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); ready(); });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a loopback TCP server');
  const origin = `http://127.0.0.1:${address.port}`;
  console.log(`editor-update opened ${origin}`);
  try {
    return await scenario({
      origin, sent,
      hold(path) {
        if (gate) throw new Error('A fixture response is already held');
        let release!: () => void;
        const open = new Promise<void>(resolveGate => { release = resolveGate; });
        gate = { path, open, release };
        return () => { gate = undefined; release(); };
      },
      publishB(options) { build = builds.b; missingEntry = options?.missingEntry ?? false; },
    });
  } finally {
    gate?.release();
    await new Promise<void>((closed, reject) => {
      server.close(error => error ? reject(error) : closed());
      server.closeAllConnections();
    });
    console.log(`editor-update closed ${origin}`);
    await info.attach(`editor-update HTTP ${address.port}`, { body: JSON.stringify(sent), contentType: 'application/json' });
  }
}

export async function openEditorBuild(page: Page, origin: string, build: Build) {
  const entryResponse = page.waitForResponse(r => r.url() === origin + build.entryPath && r.request().resourceType() === 'script', { timeout: 6_000 });
  const [entry, shell] = await Promise.all([entryResponse, page.goto(origin + '/', { timeout: 6_000 })]);
  async function digest(response: Response | null) {
    if (!response?.ok()) throw new Error('Expected an actual production navigation/module response');
    return sha256(await response.body());
  }
  expect(await digest(shell)).toBe(build.shellDigest);
  expect(await digest(entry)).toBe(build.entryDigest);
  await expect(page.getByRole('heading', { name: 'Independent Circuit Editor', exact: true })).toBeVisible();
  // Byte-check the entry loaded by the document, then witness the A sentinel or B's rendered app without it.
  expect(await page.locator('html').getAttribute('data-editor-update-fixture')).toBe(build.label === 'A' ? marker : null);
}

export async function expectBuildCache(page: Page, build: Build) {
  const observed = await page.evaluate(async ({ name, entry }) => {
    if (!await caches.has(name)) return null;
    const cache = await caches.open(name);
    const digest = async (path: string) => {
      const response = await cache.match(path);
      if (!response?.ok) return null;
      const hash = await crypto.subtle.digest('SHA-256', await response.arrayBuffer());
      return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    };
    return { shell: await digest('/'), entry: await digest(entry) };
  }, { name: build.cacheName, entry: build.entryPath });
  expect(observed).toEqual({ shell: build.shellDigest, entry: build.entryDigest });
}
