import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * What the stores' reviewers read has length limits that each store enforces only when a version is
 * submitted, after the release has already tagged the mirror. Held here instead, so an edit that is
 * too long fails on push. Lengths are counted in characters (code points), as the stores count them.
 */

const STORE = join(import.meta.dirname, '..', '..', 'store');
const read = (name: string) => readFileSync(join(STORE, name), 'utf8');
const length = (text: string) => [...text].length;

describe("the reviewers' notes", () => {
  it("fit Edge's notes for certification, fewer than 2,000 characters, with the test account first", () => {
    // release-browser.yml puts the STORE_REVIEW_ACCOUNT secret first, like this, and sends the same
    // notes to Firefox, whose limit is 3,000. 120 characters is generous for one labelled line with
    // an email and a password ("Email: ...  Password: ...").
    const sent = `Test account:\n${'x'.repeat(120)}\n\n${read('review-notes.txt')}`;
    expect(length(sent)).toBeLessThan(2000);
  });

  it("fit the Chrome Web Store's Test instructions box, 500 characters at most, as listing.md counts them", () => {
    const listing = read('listing.md');
    const box = /## Test instructions \(Chrome\)[\s\S]*?```\n([\s\S]*?)\n```/.exec(listing)?.[1] ?? '';
    const stated = /500 characters at most; this is (\d+)/.exec(listing)?.[1];
    expect(box).not.toBe('');
    expect(length(box)).toBeLessThanOrEqual(500);
    expect(Number(stated)).toBe(length(box));
  });
});
