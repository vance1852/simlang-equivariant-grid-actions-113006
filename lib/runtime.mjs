// 现场运行时：按目标装载信息执行本地计划，产出每步回读；
// 复核实际观测与对称预期是否一致；支持从回读还原当时方向与动作合法性；
// 对反例给出它在另一边实际会走到哪里。

import { DIRS, identity } from './directions.mjs';

// 在场景上执行本地计划，返回带 frame 的逐步回读。
// load: {deployment, frame, localPlan, explicitActions}
export function runDeployment(scene, load) {
  const frame = load.frame ?? identity(scene.width, scene.height);
  const trace = scene.runPlan(load.localPlan);
  const readback = trace.steps.map((s, i) => {
    const [x, y] = s.before.agent;
    const [dx, dy] = DIRS[s.action];
    const composite = s.path.length > 1
      ? { index: s.path.slice(0, -1).join('.'), stepInComposite: s.path[s.path.length - 1] }
      : null;
    return {
      index: i,
      frame: frame.name,
      composite,
      local: { from: [x, y], to: s.ok ? [x + dx, y + dy] : [x, y], direction: s.action },
      canonical: {
        from: frame.mapPoint([x, y]),
        to: s.ok ? frame.mapPoint([x + dx, y + dy]) : frame.mapPoint([x, y]),
        direction: frame.mapDir(s.action),
      },
      ok: s.ok,
      reason: s.reason ?? null,
      crossedGate: s.crossedGate
        ? { edge: `${s.crossedGate.from.join(',')}->${s.crossedGate.to.join(',')}`, only: s.crossedGate.only }
        : null,
      mark: s.mark ? { x: s.mark.x, y: s.mark.y, dir: s.mark.dir, label: s.mark.label } : null,
    };
  });
  return {
    deployment: load.deployment,
    frame: frame.name,
    explicitActions: load.explicitActions !== false,
    ok: trace.ok,
    atGoal: trace.atGoal,
    finalState: trace.finalState,
    readback,
  };
}

// 复核现场观测事件与对称预期。
// events: records.json 风格 [{kind:'observed', part, from, to, direction}]
// runs: 按 part 索引的 runDeployment 结果。
export function auditObservations(events, runs, expectedByPart = {}) {
  const findings = [];
  for (const ev of events.filter((e) => e.kind === 'observed')) {
    const run = runs[ev.part];
    if (!run) {
      findings.push({ code: 'missing-run', part: ev.part, detail: `没有 ${ev.part} 的运行回读` });
      continue;
    }
    const expected = expectedByPart[ev.part];
    const step = run.readback.find((r) =>
      r.local.from[0] === ev.from && (ev.y === undefined || r.local.from[1] === ev.y));
    if (!step) {
      findings.push({ code: 'unexpected-position', part: ev.part, observed: { from: ev.from }, detail: '观测起点不在运行轨迹上' });
      continue;
    }
    if (ev.direction !== step.local.direction) {
      findings.push({
        code: 'direction-not-rewritten',
        part: ev.part,
        observed: ev.direction,
        expectedLocal: step.local.direction,
        canonicalDirection: step.canonical.direction,
        at: [ev.from, ev.to],
        detail: `现场朝 ${ev.direction}，按 frame=${run.frame} 改写后应为 ${step.local.direction}`,
      });
    }
    if (expected && expected.action && ev.direction !== expected.action) {
      findings.push({
        code: 'symmetry-expectation-mismatch',
        part: ev.part,
        observed: ev.direction,
        expected: expected.action,
        at: [ev.from, ev.to],
      });
    }
    const toMismatch = ev.to !== step.local.to[0] || (ev.y !== undefined && ev.y !== step.local.to[1]);
    if (toMismatch) {
      findings.push({
        code: 'target-coordinate-mismatch',
        part: ev.part,
        observedTo: [ev.to, ev.y],
        expectedTo: step.local.to,
        detail: '产物目标坐标与实际回读不一致',
      });
    }
    if (step.reason === 'one-way-gate') {
      findings.push({ code: 'one-way-line-violation', part: ev.part, step: step.index, detail: '该动作被单向标记拒绝' });
    }
  }
  // 回读里穿过了单向线，但观测没有对应记录——独立可观察信息不得减少。
  for (const [part, run] of Object.entries(runs)) {
    for (const step of run.readback) {
      if (step.crossedGate) {
        const covered = events.some((e) => e.kind === 'observed' && e.part === part && e.from === step.local.from[0]);
        if (!covered) {
          findings.push({ code: 'gate-crossing-unobserved', part, step: step.index, gate: step.crossedGate });
        }
      }
    }
  }
  return { consistent: findings.length === 0, findings };
}

// 从回读还原：每一步当时朝哪个方向、动作为何合法（或因何非法）。
// 两个现场即使共享同一规范状态，也各自保留独立的方向/坐标记录。
export function reconstructOrientation(readback) {
  return readback.map((r) => ({
    index: r.index,
    localDirection: r.local.direction,
    canonicalDirection: r.canonical.direction,
    frame: r.frame ?? null,
    legal: r.ok,
    legality: r.ok
      ? { from: r.local.from, to: r.local.to, crossedOneWay: Boolean(r.crossedGate), mark: r.mark?.label ?? null }
      : { blockedAt: r.local.from, reason: r.reason },
  }));
}

// 反例追踪：给定源场景、目标场景与 frame，源计划第一步在两边各走到哪里。
export function traceCounterexample(sourceScene, targetScene, frame, plan) {
  const sourceRun = sourceScene.runPlan(plan);
  const localPlan = frame.inverse().mapActions(plan);
  const targetRun = targetScene.runPlan(localPlan);
  const firstSource = sourceRun.steps.find((s) => !s.ok) ?? sourceRun.steps[0];
  const firstTarget = targetRun.steps.find((s) => !s.ok) ?? targetRun.steps[0];
  return {
    frame: frame.name,
    sourcePlan: plan,
    rewrittenLocalPlan: localPlan,
    source: {
      firstStep: firstSource
        ? { action: firstSource.action, from: firstSource.before.agent, to: firstSource.ok ? firstSource.state.agent : null, ok: firstSource.ok, reason: firstSource.reason ?? null }
        : null,
      finalAgent: sourceRun.finalState.agent,
    },
    target: {
      firstStep: firstTarget
        ? { action: firstTarget.action, from: firstTarget.before.agent, to: firstTarget.ok ? firstTarget.state.agent : null, ok: firstTarget.ok, reason: firstTarget.reason ?? null }
        : null,
      finalAgent: targetRun.finalState.agent,
    },
  };
}

// 只镜像照片与终点（坐标）、但不改写动作时，直接评估原计划在镜像场景的命运。
export function evaluateNaiveMirror(mirroredScene, originalPlan) {
  const run = mirroredScene.runPlan(originalPlan);
  return {
    ok: run.ok,
    atGoal: run.atGoal,
    finalAgent: run.finalState.agent,
    firstFailure: run.steps.find((s) => !s.ok)
      ? (() => { const s = run.steps.find((x) => !x.ok); return { action: s.action, at: s.before.agent, reason: s.reason }; })()
      : null,
    steps: run.steps.map((s) => ({ action: s.action, from: s.before.agent, ok: s.ok, reason: s.reason ?? null })),
  };
}
