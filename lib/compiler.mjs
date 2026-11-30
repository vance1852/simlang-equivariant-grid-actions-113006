// 等变编译器：把 (场景, 计划, 对称) 编译为可复用产物，装填到目标（cap 限计划数），
// 并支持按轨道查询哪些布置可以共享同一降级产物。

import { identity } from './directions.mjs';
import { transformScene, sceneKey, checkTransitionEquivariance, checkPlanEquivariance } from './equivariance.mjs';

const mappedScene = (scene, t) => transformScene(scene, t, `${scene.id}#mapped`);

// 结构破坏（门/图案/墙）时，给出期望与实际的附着差异作为反例。
function structureBreach(structure, mapped) {
  return {
    kind: 'structure',
    gatesOk: structure.gatesOk,
    marksOk: structure.marksOk,
    wallsOk: structure.wallsOk,
    expectedGates: mapped.gates,
  };
}

// 编译单一 (场景, 计划, 变换)。
// frame: 本地坐标 -> 规范坐标；现场坐标由 frame 解释，显式改写动作由 mapActions 得到。
// 返回产物层级：reuse（全复用）/ degraded（需带 frame 的降级复用）/ rejected（物理破坏对称）。
export function compileProduct(scene, plan, frame, options = {}) {
  const width = scene.width, height = scene.height;
  const id = identity(width, height);
  const t = frame ?? id;
  const inverse = t.inverse();
  const canonical = t.name === 'id' ? scene : transformScene(scene, t, `${scene.id}#canonical`);
  const localPlan = inverse.mapActions(plan);

  // 结构层：门、图案等附着标记是否随变换对应。
  const structure = t.name === 'id'
    ? { symmetric: true, gatesOk: true, marksOk: true, wallsOk: true, mapped: scene }
    : checkSceneSymmetryLocal(scene, t);

  // 转移关系层：物理在每个可达状态上是否等变。
  const transition = t.name === 'id'
    ? { equivariant: true, failures: [], statesChecked: scene.reachable().length }
    : checkTransitionEquivariance(scene, structure.mapped, t);

  // 计划层：同一程序经动作改写后轨迹是否步步对应。
  const planCheck = t.name === 'id'
    ? checkPlanEquivariance(scene, scene, id, plan)
    : checkPlanEquivariance(scene, structure.mapped, t, plan);

  const product = {
    key: sceneKey(canonical),
    canonicalScene: canonical,
    canonicalPlan: plan,
    frame: t,
    localPlan,
    checks: { structure, transition, plan: planCheck },
  };

  if (structure.symmetric && transition.equivariant && planCheck.equivariant) {
    product.tier = t.name === 'id' ? 'reuse' : 'degraded';
    product.reusable = true;
    product.reason = null;
  } else {
    product.tier = 'rejected';
    product.reusable = false;
    product.reason = firstBreach(structure, transition, planCheck);
    product.counterexample = planCheck.firstBad
      ?? transition.failures[0]
      ?? structureBreach(structure, mappedScene(scene, t));
  }
  return product;
}

function checkSceneSymmetryLocal(scene, t) {
  const mapped = transformScene(scene, t);
  const gatesOk = mapped.gates.length === scene.gates.length &&
    mapped.gates.every((g) => scene.gates.some((h) =>
      h.from[0] === g.from[0] && h.from[1] === g.from[1] && h.only === g.only));
  const marksOk = mapped.marks.length === scene.marks.length &&
    mapped.marks.every((m) => scene.marks.some((n) => n.x === m.x && n.y === m.y && n.dir === m.dir && n.label === m.label));
  const wallsOk = mapped.walls.length === scene.walls.length &&
    mapped.walls.every(([x, y]) => scene.walls.some(([wx, wy]) => wx === x && wy === y));
  return { symmetric: gatesOk && marksOk && wallsOk, gatesOk, marksOk, wallsOk, mapped };
}

function firstBreach(structure, transition, planCheck) {
  if (!structure.gatesOk) return 'one-way-gate-breaks-symmetry';
  if (!structure.marksOk) return 'mark-attachment-breaks-symmetry';
  if (!structure.wallsOk) return 'wall-layout-breaks-symmetry';
  if (!transition.equivariant) return `transition-not-equivariant:${transition.reason ?? 'mismatch'}`;
  if (!planCheck.equivariant) return 'plan-trace-diverges';
  return 'unknown';
}

// 把多个布置编译后装填进目标。cap 是可储计划数；同轨道产物只存一份。
// target: {cap, frame?}；deployments: [{id, scene, plan, frame}]
export function packTarget(target, deployments) {
  const products = new Map();
  const loads = [];
  let rejected = [];
  for (const dep of deployments) {
    const product = compileProduct(dep.scene, dep.plan, dep.frame);
    if (!product.reusable) {
      rejected.push({ deployment: dep.id, product, reason: product.reason });
      continue;
    }
    if (!products.has(product.key)) {
      if (products.size >= target.cap) {
        throw new Error(`目标 ${target.name ?? 'target'} 的 cap=${target.cap} 不足以容纳新轨道的计划`);
      }
      products.set(product.key, product);
    }
    const stored = products.get(product.key);
    loads.push({
      deployment: dep.id,
      productKey: stored.key,
      frame: dep.frame ?? identity(dep.scene.width, dep.scene.height),
      localPlan: stored.frame === dep.frame ? stored.localPlan : dep.frame.inverse().mapActions(dep.plan),
      explicitActions: target.explicit !== false,
    });
  }
  return {
    target,
    products: [...products.values()],
    loads,
    rejected,
    storedPlans: products.size,
    cap: target.cap,
    savedPlans: deployments.length - products.size - rejected.length,
  };
}

// 查询：给定已编译产物与一组候选布置，哪些布置可以共享（同轨道且存在 frame 使等变成立）。
export function findReusableLayouts(product, candidateScenes, group) {
  const matches = [];
  for (const scene of candidateScenes) {
    let found = null;
    for (const t of group) {
      if (!t.isAutomorphism(scene.width, scene.height)) continue;
      const mapped = transformScene(scene, t);
      if (sceneKey(mapped) !== product.key) continue;
      const probe = compileProduct(scene, product.canonicalPlan, t);
      if (probe.reusable) {
        found = { scene: scene.id, frame: t, tier: probe.tier };
        break;
      }
      found = { scene: scene.id, frame: t, tier: 'rejected', reason: probe.reason };
    }
    matches.push(found ?? { scene: scene.id, frame: null, tier: 'no-orbit-match' });
  }
  return matches;
}
