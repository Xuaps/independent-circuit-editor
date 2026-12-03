import { describe, expect, it } from 'vitest';
import { parseSourceRevision } from '../../src/ui/files/source-revision';

const sha = '0123456789abcdef0123456789abcdef01234567';

describe('the built-in source revision', () => {
  it('keeps the exact source SHA and forms the short label and exact commit URL', () => {
    expect(parseSourceRevision(sha)).toEqual({
      full: sha, short: '0123456789ab',
      href: `https://github.com/Xuaps/independent-circuit-editor/commit/${sha}`,
    });
  });

  it.each([undefined, null, 0, '', sha.slice(1), sha + 'a', sha.toUpperCase(), ' ' + sha,
    sha + '\n', sha.slice(1) + '\n', sha.replace('f', 'g')])('rejects invalid input %j', value => {
    expect(parseSourceRevision(value)).toBeNull();
  });
});
