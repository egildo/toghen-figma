/** What the published package says of itself: its licence, and links that work in a copy read from npm. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('package.json')) as { license: string; files: string[] };

describe('the package', () => {
  it('names the licence of its code and of the fonts its screen embeds', () => {
    assert.equal(manifest.license, 'MIT AND OFL-1.1');
    assert.match(read('README.md').split('## License')[1], /OFL/);
  });

  it('links from its documents to nothing a copy does not hold', () => {
    const relative = manifest.files
      .filter((path) => path.endsWith('.md'))
      .flatMap((path) => [...read(path).matchAll(/\]\(([^)\s]+)/g)].map(([, to]) => `${path}: ${to}`))
      .filter((link) => !/: (https?:|#)/.test(link));
    assert.deepEqual(relative, []);
  });
});
