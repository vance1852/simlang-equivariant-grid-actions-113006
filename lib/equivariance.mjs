// 等变检查：把对称变换作用到整个场景（墙、单向门、图案、初态、目标），
// 验证输入/动作/结果的对应在每一个可达状态上成立，并给出首个破坏点。

import { Transform, stableStringify } from './directions.mjs';
import { Scene, sameGates } from './scene.mjs';

// 按变换 t 重编整个场景；返回新 Scene 与点/方向映射句柄。
export function transformScene(scene, t, id) {
  if (!(t instanceof Transform)) throw new Error('需要 Transform 实例');
  const dims = t.mapsDims(scene.width, scene.height);
  const mapped = new Scene({
    id: id ?? `${scene.id}:${t.name}`,
    width: dims.width,
    height: dims.height,
    walls: scene.walls.map((p) => t.mapPoint(p)),
    gates: scene.gates.map((g) => ({
      from: t.mapPoint(g.from),
      to: t.mapPoint(g.to),
      only: t.mapDir(g.only),
    })),
    marks: scene.marks.map((m) => {
      const [x, y] = t.mapPoint([m.x, m.y]);
      return { x, y, dir: m.dir ? t.mapDir(m.dir) : null, label: m.label };
    }),
    start: {
      x: t.mapPoint(scene.start.agent)[0],
      y: t.mapPoint(scene.start.agent)[1],
      blocks: scene.start.blocks.map((p) => t.mapPoint(p)),
    },
    goals: scene.goals.map((p) => t.mapPoint(p)),
  });
  return mapped;
}

// 场景的规范键：同一轨道（除位置外结构相同）的场景共享键。
export function sceneKey(scene) {
  return stableStringify({
    width: scene.width,
    height: scene.height,
    walls: scene.walls.map((p) => p.join(',')).sort(),
    gates: scene.gates
      .map((g) => `${g.from.join(',')}->${g.to.join(',')}/${g.only}`)
      .sort(),
    marks: scene.marks
      .map((m) => `${m.x},${m.y}/${m.dir ?? '-'}/${m.label ?? '-'}`)
      .sort(),
    goals: scene.goals.map((p) => p.join(',')).sort(),
    start: {
      agent: scene.start.agent.join(','),
      blocks: scene.start.blocks.map((p) => p.join(',')).sort(),
    },
  });
}

// 1) 转移关系等变：对每个可达状态与每个方向，
//    t(step(s,a)) 必须等于 step'(t(s), t(a))，合法性也要一致。
export function checkTransitionEquivariance(source, target, t) {
  const failures = [];
  for (const state of source.reachable()) {
    const mappedState = {
      agent: t.mapPoint(state.agent),
      blocks: state.blocks.map((p) => t.mapPoint(p)),
    };
    for (const action of ['north', 'east', 'south', 'west']) {
      const lhs = source.step(state, action);
      const rhs = target.step(mappedState, t.mapDir(action));
      if (lhs.ok !== rhs.ok || (lhs.ok && !target.sameState(
        { agent: t.mapPoint(lhs.state.agent), blocks: lhs.state.blocks.map((p) => t.mapPoint(p)) },
        rhs.state,
      ))) {
        failures.push({
          state, mappedState, action, mappedAction: t.mapDir(action),
          sourceResult: { ok: lhs.ok, reason: lhs.reason ?? null, agent: lhs.state.agent },
          targetResult: { ok: rhs.ok, reason: rhs.reason ?? null, agent: rhs.state.agent },
          expectedTargetAgent: lhs.ok ? t.mapPoint(lhs.state.agent) : null,
        });
        return { equivariant: false, failures, reason: failures[0].targetResult.reason };
      }
    }
  }
  return { equivariant: true, failures: [], statesChecked: source.reachable().length };
}

// 2) 计划等变：原计划与经动作改写后的计划，轨迹的映射必须步步对应。
export function checkPlanEquivariance(source, target, t, plan) {
  const mappedPlan = t.mapActions(plan);
  const a = source.runPlan(plan);
  const b = target.runPlan(mappedPlan);
  const trace = [];
  const count = Math.min(a.steps.length, b.steps.length);
  for (let i = 0; i < count; i++) {
    const sa = a.steps[i], sb = b.steps[i];
    const expectedAgent = t.mapPoint(sa.before.agent);
    trace.push({
      step: i,
      source: { action: sa.action, agent: sa.before.agent, ok: sa.ok, reason: sa.reason ?? null },
      target: { action: sb.action, agent: sb.before.agent, ok: sb.ok, reason: sb.reason ?? null },
      expectedTarget: { action: t.mapDir(sa.action), agent: expectedAgent },
      consistent:
        sb.action === t.mapDir(sa.action) &&
        sb.before.agent[0] === expectedAgent[0] &&
        sb.before.agent[1] === expectedAgent[1] &&
        sa.ok === sb.ok,
    });
  }
  const firstBad = trace.find((x) => !x.consistent);
  const lengthMismatch = a.steps.length !== b.steps.length;
  return {
    equivariant: !firstBad && !lengthMismatch && a.ok === b.ok,
    mappedPlan,
    trace,
    firstBad: firstBad ?? null,
    lengthMismatch,
    sourceTrace: a,
    targetTrace: b,
  };
}

// 3) 策略等变：policy(stateKey) -> action；要求 policy'(t(s)) = t(policy(s))。
export function checkPolicyEquivariance(source, target, t, policy) {
  const failures = [];
  for (const state of source.reachable()) {
    const key = source.key(state);
    if (!(key in policy)) continue;
    const mapped = {
      agent: t.mapPoint(state.agent),
      blocks: state.blocks.map((p) => t.mapPoint(p)),
    };
    const mappedKey = target.key(mapped);
    const expected = t.mapDir(policy[key]);
    if (!(mappedKey in policy)) {
      failures.push({ state, mappedState: mapped, key, mappedKey, expected, actual: null });
      continue;
    }
    if (policy[mappedKey] !== expected) {
      failures.push({ state, mappedState: mapped, key, mappedKey, expected, actual: policy[mappedKey] });
    }
  }
  return { equivariant: failures.length === 0, failures };
}

// 场景是否在结构上允许该对称（门、图案随变换对应）。
export function checkSceneSymmetry(source, target, t) {
  const mapped = transformScene(source, t);
  const gatesOk = sameGates(mapped.gates, target.gates);
  const marksOk =
    mapped.marks.length === target.marks.length &&
    mapped.marks.every((m) => target.marks.some((n) => n.x === m.x && n.y === m.y && n.dir === m.dir && n.label === m.label));
  const wallsOk =
    mapped.walls.length === target.walls.length &&
    mapped.walls.every(([x, y]) => target.walls.some(([wx, wy]) => wx === x && wy === y));
  return {
    symmetric: gatesOk && marksOk && wallsOk,
    gatesOk,
    marksOk,
    wallsOk,
    mapped,
  };
}
