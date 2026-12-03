const commitURL = 'https://github.com/Xuaps/independent-circuit-editor/commit/';

export function parseSourceRevision(value: unknown) {
  if (typeof value !== 'string' || value.length !== 40 || /[^0-9a-f]/.test(value)) return null;
  return { full: value, short: value.slice(0, 12), href: commitURL + value };
}
