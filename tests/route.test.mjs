import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeLength } from '../js/lib/route.js';

test('routeLength 加總各段距離', () => {
  assert.equal(routeLength([[23.9, 121.3]]), 0);
  const d = routeLength([[25.030825, 121.535465], [25.035265, 121.531720], [25.030825, 121.535465]]);
  assert.ok(d > 1200 && d < 1280, String(d));
});
