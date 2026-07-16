import { test } from 'node:test';
import assert from 'node:assert/strict';
import { themeFromOsc11, timestampGray } from '../src/ui/theme.js';

test('themeFromOsc11 classifies light and dark backgrounds', () => {
  assert.equal(themeFromOsc11('\x1b]11;rgb:ffff/ffff/ffff\x1b\\'), 'light');
  assert.equal(themeFromOsc11('\x1b]11;rgb:0000/0000/0000\x07'), 'dark');
  assert.equal(themeFromOsc11('\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\'), 'dark'); // VS Code dark
});

test('themeFromOsc11 handles short hex components', () => {
  assert.equal(themeFromOsc11(']11;rgb:f/f/f'), 'light');
  assert.equal(themeFromOsc11(']11;rgb:0/0/0'), 'dark');
});

test('themeFromOsc11 returns null for garbage or no reply', () => {
  assert.equal(themeFromOsc11(''), null);
  assert.equal(themeFromOsc11('j'), null);
  assert.equal(themeFromOsc11('\x1b[<0;5;4M'), null);
});

test('timestampGray picks a shade per theme with a mid fallback', () => {
  assert.equal(timestampGray('light'), '#b2b2b2');
  assert.equal(timestampGray('dark'), '#6e6e6e');
  assert.equal(timestampGray(null), '#8a8a8a');
});
