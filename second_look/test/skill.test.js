import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const folder = new URL('../', import.meta.url);

test('this folder is a skill that Claude can load, and its instructions name only what is there', () => {
  const [, head, body] = /^---\n([\s\S]+?)\n---\n([\s\S]+)$/.exec(readFileSync(new URL('SKILL.md', folder), 'utf8'));
  const { name, description, compatibility, ...rest } = Object.fromEntries(head.split('\n').map((line) => /^(\w+): (.+)$/.exec(line).slice(1)));
  assert.deepEqual(rest, {});
  assert.match(name, /^[a-z\d]+(-[a-z\d]+)*$/);
  for (const [text, most] of [[description, 1024], [compatibility, 500]]) {
    assert.ok(text.length <= most, `${text.length} characters`);
    assert.doesNotMatch(text, /[<>]|: | #|^\W/, 'something that has a meaning of its own there');
  }
  const files = [...body.matchAll(/^node ([\w./-]+)/gm)].map(([, file]) => file);
  assert.deepEqual(files, ['scripts/check-page.mjs', 'server.js']);
  for (const file of files) assert.ok(existsSync(new URL(file, folder)), file);
});
