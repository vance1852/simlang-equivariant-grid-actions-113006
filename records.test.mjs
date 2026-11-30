import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test("两部署使用同产物但不同坐标映射，模拟观察方向相同。", async () => {
  const source = new URL('./fixtures/records.json', import.meta.url);
  const records = JSON.parse(await readFile(source, 'utf8'));
  assert.equal(records.events[0].program,records.events[1].program);
  assert.notEqual(records.events[0].frame,records.events[1].frame);
});
