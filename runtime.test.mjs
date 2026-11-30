import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Scene } from './lib/scene.mjs';
import { mirrorLR, identity } from './lib/directions.mjs';
import {
  runDeployment, auditObservations, reconstructOrientation, traceCounterexample, evaluateNaiveMirror,
} from './lib/runtime.mjs';
import {
  buildScenes, indexInputs, loadsFromEvents, frameByName, decodeWireSessions, collectObserved,
} from './lib/records.mjs';

const W = 5, H = 3, Y = 1;
const lr = mirrorLR(W, H);
const id = identity(W, H);
const mk = (name, x, gate = null) => new Scene({
  id: name, width: W, height: H, start: { x, y: Y }, gates: gate ? [gate] : [],
});

test('回读同时给出本地与规范坐标、方向，以及单向线穿越记录', () => {
  const scene = mk('gated', 0, { x: 2, only: 'east' });
  const run = runDeployment(scene, { deployment: 'd', frame: id, localPlan: ['east', 'east'], explicitActions: true });
  assert.ok(run.ok);
  assert.equal(run.readback[0].crossedGate, null);
  assert.deepEqual(run.readback[1].crossedGate, { edge: '1,1->2,1', only: 'east' });
  assert.equal(run.readback[1].canonical.direction, 'east');
});

test('LR 现场：本地 west 在规范坐标里还原为 east，两个运行各自保留方向', () => {
  const left = mk('left', 1);
  const right = mk('right', 3);
  const rl = runDeployment(left, { deployment: 'left', frame: id, localPlan: ['east'] });
  const rr = runDeployment(right, { deployment: 'right', frame: lr, localPlan: ['west'] });
  assert.deepEqual(rl.readback[0].canonical.to, [2, 1]);
  assert.deepEqual(rr.readback[0].local.to, [2, 1]);
  assert.deepEqual(rr.readback[0].canonical.to, [2, 1]);
  const rec = reconstructOrientation(rr.readback)[0];
  assert.equal(rec.localDirection, 'west');
  assert.equal(rec.canonicalDirection, 'east');
  assert.equal(rec.legal, true);
  assert.equal(rec.frame, 'LR');
});

test('合成动作回读带嵌套位置，非法即停并注明原因', () => {
  const scene = mk('wall', 0);
  const run = runDeployment(scene, {
    deployment: 'd', frame: id,
    localPlan: [['east', 'north'], 'east'], explicitActions: true,
  });
  const compositeStep = run.readback.find((s) => s.composite);
  assert.ok(compositeStep.composite);
  const blocked = runDeployment(mk('edge', 0), { deployment: 'd', frame: id, localPlan: ['west'] });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.readback[0].reason, 'blocked');
  assert.equal(reconstructOrientation(blocked.readback)[0].legality.reason, 'blocked');
});

test('复核：识别未转向、目标坐标不一致与对称预期冲突', () => {
  const left = mk('left', 1);
  const right = mk('right', 3);
  const rl = runDeployment(left, { deployment: 'left', frame: id, localPlan: ['east'] });
  const rr = runDeployment(right, { deployment: 'right', frame: lr, localPlan: ['west'] });
  const events = [
    { kind: 'observed', part: 'left', from: 1, to: 2, direction: 'east' },
    { kind: 'observed', part: 'right', from: 3, to: 4, direction: 'east' }, // 实际没有改写
  ];
  const audit = auditObservations(events, { left: rl, right: rr }, { right: { action: 'west' } });
  const codes = audit.findings.map((f) => f.code).sort();
  assert.deepEqual(codes, ['direction-not-rewritten', 'symmetry-expectation-mismatch', 'target-coordinate-mismatch']);
});

test('过单向线的回读若缺观测，报 gate-crossing-unobserved，独立可观察信息不减少', () => {
  const scene = mk('gated', 0, { x: 2, only: 'east' });
  const run = runDeployment(scene, { deployment: 'd', frame: id, localPlan: ['east', 'east'] });
  const audit = auditObservations([], { d: run });
  assert.ok(audit.findings.some((f) => f.code === 'gate-crossing-unobserved'));
  const covered = auditObservations(
    [{ kind: 'observed', part: 'd', from: 1, to: 2, direction: 'east' }], { d: run },
  );
  assert.equal(covered.consistent, true);
});

test('朴素镜像反例：不改写动作会把车推向反面，且到不了终点', () => {
  const right = mk('right', 3);
  const naive = evaluateNaiveMirror(right, ['east']);
  assert.deepEqual(naive.finalAgent, [4, 1]);
  assert.equal(naive.atGoal, false);
  const trace = traceCounterexample(mk('left', 1), right, lr, ['east']);
  assert.deepEqual(trace.rewrittenLocalPlan, ['west']);
  assert.deepEqual(trace.target.firstStep.to, [2, 1]);
  assert.deepEqual(trace.source.firstStep.to, [2, 1]);
});

test('records 适配：场景、输入索引、frame 与 wire 解码', async () => {
  const records = JSON.parse(await readFile('fixtures/records.json', 'utf8'));
  const scenes = buildScenes(records, W, H);
  assert.equal(scenes.plain.gates.length, 0);
  assert.deepEqual(scenes.marked.gates[0].from, [1, 1]);
  assert.equal(scenes.marked.gates[0].only, 'east');
  assert.equal(indexInputs(records).get('right').action, 'west');
  const loads = loadsFromEvents(records);
  assert.equal(loads.get('right').frameName, 'LR');
  assert.equal(frameByName('LR', W, H).name, 'LR');
  assert.throws(() => frameByName('XX', W, H), /未知 frame/);

  const sessions = JSON.parse(await readFile('fixtures/wire.json', 'utf8'));
  const decoded = decodeWireSessions(sessions);
  assert.equal(decoded.length, 2);
  assert.equal(decoded[0][0].channel, 'events');
  assert.equal(collectObserved(decoded).length, 2);
});
