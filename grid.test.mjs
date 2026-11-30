import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Transform, identity, mirrorLR, mirrorTB, rotate180, rotate90, symmetryGroup, normalizeDir,
} from './lib/directions.mjs';
import { Scene } from './lib/scene.mjs';
import { parseProgram, toTransform, sceneFromProgram } from './lib/plan.mjs';

test('D4 基础：镜像自逆，旋转复合，方向改写', () => {
  const lr = mirrorLR(5, 3);
  assert.deepEqual(lr.mapPoint([0, 0]), [4, 0]);
  assert.deepEqual(lr.mapPoint([1, 2]), [3, 2]);
  assert.equal(lr.mapDir('east'), 'west');
  assert.equal(lr.mapDir('north'), 'north');
  const inv = lr.inverse();
  assert.deepEqual(inv.mapPoint(lr.mapPoint([2, 1])), [2, 1]);

  const r = rotate90(4, 2);
  assert.deepEqual(r.mapPoint([0, 0]), [1, 0]);
  assert.deepEqual(r.mapsDims(4, 2), { width: 2, height: 4 });
  assert.equal(r.mapDir('east'), 'south');
  assert.equal(r.compose(r).name, 'R90∘R90');
  assert.deepEqual(rotate180(5, 3).mapPoint([0, 0]), [4, 2]);
});

test('矩形网格只保留自双射的对称元素', () => {
  const rect = symmetryGroup(5, 3).map((t) => t.name).sort();
  assert.deepEqual(rect, ['LR', 'R180', 'TB', 'id']);
  const square = symmetryGroup(4, 4).map((t) => t.name).sort();
  assert.equal(square.length, 8);
  const shift = { name: 'shift', map: { x: { a: 1, b: 0, c: 1 }, y: { a: 0, b: 1, c: 0 } }, actionTable: {} };
  assert.throws(() => toTransform(shift, 5, 3), /自双射/);
});

test('非正交变换拒绝求逆，未知方向报错', () => {
  const bad = new Transform({ a: 2, b: 0, c: 0, d: 0, e: 1, f: 0 });
  assert.throws(() => bad.inverse(), /非正交/);
  assert.throws(() => normalizeDir('sideways'), /未知方向/);
});

test('网格场景：墙与边界阻止移动，状态有限可枚举', () => {
  const scene = new Scene({
    width: 3, height: 2,
    walls: [[1, 0]],
    start: { x: 0, y: 0 },
  });
  assert.equal(scene.step(scene.start, 'east').ok, false);
  assert.equal(scene.step(scene.start, 'north').reason, 'blocked');
  const south = scene.step(scene.start, 'south');
  assert.ok(south.ok);
  assert.deepEqual(south.state.agent, [0, 1]);
  const states = scene.reachable();
  assert.ok(states.length >= 3 && states.length <= 6);
});

test('单向门：只允许声明方向穿过，逆向被拒', () => {
  const scene = new Scene({
    width: 4, height: 1,
    gates: [{ x: 2, only: 'east' }],
    start: { x: 0, y: 0 },
  });
  assert.equal(scene.gates[0].only, 'east');
  const through = scene.runPlan(['east', 'east', 'east']);
  assert.ok(through.ok);
  const back = new Scene({ width: 4, height: 1, gates: [{ x: 2, only: 'east' }], start: { x: 3, y: 0 } });
  const blocked = back.runPlan(['west', 'west']);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.steps.at(-1).reason, 'one-way-gate');
});

test('滑块推动：可推、被另一块顶住、到达目标', () => {
  const scene = new Scene({
    width: 4, height: 2,
    start: { x: 0, y: 0, blocks: [[1, 0]] },
    goals: [[2, 0]],
  });
  const first = scene.step(scene.start, 'east');
  assert.ok(first.ok);
  assert.deepEqual(first.state.blocks, [[2, 0]]);
  assert.ok(scene.atGoal(first.state));
  // 代理+三块占满一行：最前块背后越界，且相邻块顶住链尾，返回 block-push-blocked。
  const jammedScene = new Scene({
    width: 4, height: 2,
    start: { x: 0, y: 1, blocks: [[1, 1], [2, 1], [3, 1]] },
  });
  const jammed = jammedScene.step(jammedScene.start, 'east');
  assert.equal(jammed.ok, false);
  assert.equal(jammed.reason, 'block-push-blocked');
});

test('program.txt 可解析并实例化 LR 变换，动作表与几何互校', () => {
  const text = `grid W 0..4 by 0..2;
reflect LR (x,y)->(4-x,y) actions { east=west; west=east; };
move east from x to x+1;
observe side and gate-cross;`;
  const p = parseProgram(text);
  assert.deepEqual(p.grid, { width: 5, height: 3 });
  const t = toTransform(p.transforms[0], 5, 3);
  assert.equal(t.mapDir('east'), 'west');
  const scene = sceneFromProgram(p, { start: { x: 1, y: 1 } });
  assert.equal(scene.width, 5);
});

test('动作表与几何推导不一致时报错', () => {
  const text = `grid W 0..4 by 0..2;
reflect LR (x,y)->(4-x,y) actions { east=east; };`;
  const p = parseProgram(text);
  assert.throws(() => toTransform(p.transforms[0], 5, 3), /不一致/);
});

test('非法规约语句与花括号内分号都能正确处理', () => {
  assert.throws(() => parseProgram('grid W 0..2 by 0..2; float here;'), /无法识别/);
  const p = parseProgram('grid W 0..2 by 0..2; composite zig = [ east, north ];');
  assert.deepEqual(p.composites[0].actions, ['east', 'north']);
  assert.equal(mirrorTB(3, 3).mapDir('north'), 'south');
  assert.equal(identity(3, 3).name, 'id');
});
