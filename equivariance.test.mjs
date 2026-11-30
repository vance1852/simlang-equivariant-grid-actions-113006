import test from 'node:test';
import assert from 'node:assert/strict';
import { Scene } from './lib/scene.mjs';
import { mirrorLR, rotate90, identity, symmetryGroup } from './lib/directions.mjs';
import {
  transformScene, checkTransitionEquivariance, checkPlanEquivariance, checkPolicyEquivariance, sceneKey,
} from './lib/equivariance.mjs';
import { compileProduct, packTarget, findReusableLayouts } from './lib/compiler.mjs';

test('无标记地面的 LR 镜像：转移关系与计划都等变', () => {
  const left = new Scene({ id: 'L', width: 5, height: 3, start: { x: 1, y: 1 } });
  const right = new Scene({ id: 'R', width: 5, height: 3, start: { x: 3, y: 1 } });
  const lr = mirrorLR(5, 3);
  const mapped = transformScene(left, lr);
  assert.deepEqual(mapped.start.agent, [3, 1]);
  const te = checkTransitionEquivariance(left, right, lr);
  assert.ok(te.equivariant);
  const pe = checkPlanEquivariance(left, right, lr, ['east', 'east']);
  assert.ok(pe.equivariant);
  assert.deepEqual(pe.mappedPlan, ['west', 'west']);
});

test('单向门破坏 LR 对称：检查返回具体破坏步与原因', () => {
  const left = new Scene({ id: 'L', width: 5, height: 3, gates: [{ x: 2, only: 'east' }], start: { x: 1, y: 1 } });
  const right = new Scene({ id: 'R', width: 5, height: 3, gates: [{ x: 2, only: 'east' }], start: { x: 3, y: 1 } });
  const lr = mirrorLR(5, 3);
  const te = checkTransitionEquivariance(left, right, lr);
  assert.equal(te.equivariant, false);
  assert.equal(te.failures[0].targetResult.reason, 'one-way-gate');
  const pe = checkPlanEquivariance(left, right, lr, ['east', 'east']);
  assert.equal(pe.equivariant, false);
  assert.ok(pe.firstBad);
  // 把门改成镜像对应的 west-only，对称性恢复。
  const fixed = new Scene({ id: 'Rf', width: 5, height: 3, gates: [{ x: 2, only: 'west' }], start: { x: 3, y: 1 } });
  assert.ok(checkTransitionEquivariance(left, fixed, lr).equivariant);
});

test('正方形网格 90° 旋转：尺寸交换，east 计划被改写为 south', () => {
  const s = new Scene({ id: 'sq', width: 4, height: 4, start: { x: 0, y: 0 }, goals: [[2, 0]] });
  const r90 = rotate90(4, 4);
  const rotated = transformScene(s, r90);
  assert.equal(rotated.width, 4);
  assert.deepEqual(rotated.start.agent, [3, 0]);
  assert.deepEqual(rotated.goals, [[3, 2]]);
  const pe = checkPlanEquivariance(s, rotated, r90, ['east', 'east']);
  assert.ok(pe.equivariant);
  assert.deepEqual(pe.mappedPlan, ['south', 'south']);
});

test('滑块任务同样等变：块与代理坐标一起变换', () => {
  const s = new Scene({
    id: 'push', width: 5, height: 3,
    start: { x: 0, y: 1, blocks: [[1, 1]] }, goals: [[3, 1]],
  });
  const lr = mirrorLR(5, 3);
  const mapped = transformScene(s, lr);
  assert.deepEqual(mapped.start.blocks, [[3, 1]]);
  const pe = checkPlanEquivariance(s, mapped, lr, ['east', 'east', 'east']);
  assert.ok(pe.equivariant);
  // 块从 1 被推到 4，镜像后本地从 3 推到 0；两者映回规范坐标一致。
  assert.deepEqual(mapped.runPlan(pe.mappedPlan).finalState.blocks, [[0, 1]]);
  assert.deepEqual(lr.mapPoint(mapped.runPlan(pe.mappedPlan).finalState.blocks[0]), [4, 1]);
});

test('策略等变：共享规范状态的策略在镜像侧必须给改写动作', () => {
  const left = new Scene({ id: 'L', width: 3, height: 1, start: { x: 0, y: 0 } });
  const right = transformScene(left, mirrorLR(3, 1));
  const lr = mirrorLR(3, 1);
  // 镜像不动点 (1,0) 上没有水平方向在 LR 下保持不变，故等变策略必须跳过该格。
  const policy = {
    '0,0#': 'east',
    '2,0#': 'west',
  };
  const ok = checkPolicyEquivariance(left, right, lr, policy);
  assert.ok(ok.equivariant);
  const broken = { ...policy, '2,0#': 'east' };
  const bad = checkPolicyEquivariance(left, right, lr, broken);
  assert.equal(bad.equivariant, false);
  assert.equal(bad.failures[0].expected, 'west');
});

test('编译器：plain 得 degraded 产物，marked 被 rejected 并带反例', () => {
  const lr = mirrorLR(5, 3);
  const plain = new Scene({ id: 'plain', width: 5, height: 3, start: { x: 3, y: 1 } });
  const good = compileProduct(plain, ['east'], lr);
  assert.equal(good.tier, 'degraded');
  assert.ok(good.reusable);
  assert.deepEqual(good.localPlan, ['west']);

  const marked = new Scene({ id: 'marked', width: 5, height: 3, gates: [{ x: 2, only: 'east' }], start: { x: 1, y: 1 } });
  const bad = compileProduct(marked, ['east'], lr);
  assert.equal(bad.tier, 'rejected');
  assert.equal(bad.reason, 'one-way-gate-breaks-symmetry');
  assert.ok(bad.counterexample);
  // 对照“现场实际场景”（门未翻转）时，加长计划的轨迹在试图逆行单向线处分歧。
  const field = new Scene({ id: 'field', width: 5, height: 3, gates: [{ x: 2, only: 'east' }], start: { x: 3, y: 1 } });
  const diverging = checkPlanEquivariance(marked, field, lr, ['east', 'east']);
  assert.equal(diverging.equivariant, false);
  assert.ok(diverging.firstBad);
  assert.equal(diverging.firstBad.target.reason, 'one-way-gate');
});

test('目标装填：同轨道只存一份计划，cap 不足时报错', () => {
  const lr = mirrorLR(5, 3);
  const id = identity(5, 3);
  const mk = (name, x) => new Scene({ id: name, width: 5, height: 3, start: { x, y: 1 } });
  const packed = packTarget(
    { name: 'desk', cap: 2, explicit: true },
    [
      { id: 'left', scene: mk('L', 1), plan: ['east'], frame: id },
      { id: 'right', scene: mk('R', 3), plan: ['east'], frame: lr },
    ],
  );
  assert.equal(packed.storedPlans, 1);
  assert.equal(packed.savedPlans, 1);
  assert.equal(packed.loads.length, 2);
  const tight = () => packTarget(
    { name: 'small', cap: 0 },
    [{ id: 'left', scene: mk('L', 1), plan: ['east'], frame: id }],
  );
  assert.throws(tight, /cap/);
});

test('布置查询：plain 可共享，marked 不在轨道内', () => {
  const lr = mirrorLR(5, 3);
  const anchor = new Scene({ id: 'anchor', width: 5, height: 3, start: { x: 1, y: 1 } });
  const product = compileProduct(anchor, ['east'], identity(5, 3));
  const right = new Scene({ id: 'right/plain', width: 5, height: 3, start: { x: 3, y: 1 } });
  const marked = new Scene({ id: 'right/marked', width: 5, height: 3, gates: [{ x: 2, only: 'east' }], start: { x: 3, y: 1 } });
  const answer = findReusableLayouts(product, [right, marked], symmetryGroup(5, 3));
  assert.equal(answer[0].tier, 'degraded');
  assert.equal(answer[0].frame.name, 'LR');
  assert.equal(answer[1].tier, 'no-orbit-match');
  assert.equal(sceneKey(anchor), sceneKey(new Scene({ id: 'copy', width: 5, height: 3, start: { x: 1, y: 1 } })));
});
