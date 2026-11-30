// 抽象网格场景：声明初态、单向标记、图案附着、方向动作，枚举有限可达状态，
// 执行计划并给出每一步的可观察结果。

import { DIRS, normalizeDir } from './directions.mjs';

// 统一把 gate 描述归一成有向边 {from:[x,y], to:[x,y], only}。
// 兼容 records.json 的列门写法 {x, only}（门在 x-1 -> x 的入列边上，y 取场景中值）。
function normalizeGate(gate, width, height) {
  if (gate == null) return null;
  const only = normalizeDir(gate.only);
  if (gate.from && gate.to) {
    return { from: gate.from.slice(), to: gate.to.slice(), only };
  }
  if (Number.isInteger(gate.x)) {
    const y = gate.y ?? Math.floor(height / 2);
    if (only === 'east') return { from: [gate.x - 1, y], to: [gate.x, y], only };
    if (only === 'west') return { from: [gate.x + 1, y], to: [gate.x, y], only };
    if (only === 'south') return { from: [gate.x, y - 1], to: [gate.x, y], only };
    return { from: [gate.x, y + 1], to: [gate.x, y], only };
  }
  throw new Error('无法识别的 gate 描述: ' + JSON.stringify(gate));
}

// spec:
// {
//   id?, width, height,
//   walls?: [[x,y], ...],
//   gates?: [ {from,to,only} | {x,only,y?} ],   // 有向边：只允许按 only 方向穿过
//   marks?: [ {x,y,dir?,label?} ],              // 地面图案/方向标记，随格子附着
//   start: {x,y, blocks?: [[x,y], ...]},
//   goals?: [[x,y], ...],
// }
export class Scene {
  constructor(spec) {
    if (!Number.isInteger(spec.width) || !Number.isInteger(spec.height) || spec.width <= 0 || spec.height <= 0) {
      throw new Error('场景 width/height 必须为正整数');
    }
    this.id = spec.id ?? 'scene';
    this.width = spec.width;
    this.height = spec.height;
    this.walls = (spec.walls ?? []).map((p) => p.slice());
    this.gates = (spec.gates ?? []).map((g) => normalizeGate(g, this.width, this.height)).filter(Boolean);
    this.marks = (spec.marks ?? []).map((m) => ({
      x: m.x, y: m.y, dir: m.dir ? normalizeDir(m.dir) : null, label: m.label ?? null,
    }));
    this.goals = (spec.goals ?? []).map((p) => p.slice());
    this.start = {
      agent: [spec.start.x, spec.start.y],
      blocks: (spec.start.blocks ?? []).map((p) => p.slice()),
    };
    this._wall = new Set(this.walls.map(([x, y]) => `${x},${y}`));
    this.validate();
  }

  validate() {
    const inside = ([x, y]) => x >= 0 && x < this.width && y >= 0 && y < this.height;
    if (!inside(this.start.agent)) throw new Error(`${this.id}: 起点越界`);
    for (const p of this.walls) if (!inside(p)) throw new Error(`${this.id}: 墙越界`);
    for (const p of this.start.blocks) if (!inside(p) || this._wall.has(`${p[0]},${p[1]}`)) {
      throw new Error(`${this.id}: 滑块初态越界或落在墙上`);
    }
    for (const g of this.gates) {
      if (!inside(g.from) || !inside(g.to)) throw new Error(`${this.id}: 单向门端点越界`);
      const [dx, dy] = DIRS[g.only];
      if (g.to[0] !== g.from[0] + dx || g.to[1] !== g.from[1] + dy) {
        throw new Error(`${this.id}: 门的 only 方向与边端点不一致`);
      }
    }
  }

  key(state) {
    const blocks = state.blocks.map(([x, y]) => `${x},${y}`).sort().join('|');
    return `${state.agent[0]},${state.agent[1]}#${blocks}`;
  }

  sameState(a, b) {
    return this.key(a) === this.key(b);
  }

  atGoal(state) {
    if (this.goals.length === 0) return false;
    return this.goals.every(([gx, gy]) => state.blocks.some(([bx, by]) => bx === gx && by === gy));
  }

  // 单步推进。非法动作返回 {ok:false, reason, state}，状态不变。
  step(state, action) {
    const dir = normalizeDir(action);
    const [dx, dy] = DIRS[dir];
    const [ax, ay] = state.agent;
    const nx = ax + dx, ny = ay + dy;
    const blocked = (x, y) => x < 0 || x >= this.width || y < 0 || y >= this.height || this._wall.has(`${x},${y}`);

    if (blocked(nx, ny)) {
      return { ok: false, reason: 'blocked', state, crossedGate: null, mark: null };
    }
    const blockIndex = state.blocks.findIndex(([bx, by]) => bx === nx && by === ny);
    let blocks = state.blocks;
    if (blockIndex >= 0) {
      const px = nx + dx, py = ny + dy;
      if (blocked(px, py) || state.blocks.some(([bx, by]) => bx === px && by === py)) {
        return { ok: false, reason: 'block-push-blocked', state, crossedGate: null, mark: null };
      }
      blocks = state.blocks.map((b, i) => (i === blockIndex ? [px, py] : b));
    }

    // 单向门：有向边只允许沿 only 方向穿过，逆向或侧向（门存在时）一律拒绝。
    const gate = this.gates.find(
      (g) =>
        (g.from[0] === ax && g.from[1] === ay && g.to[0] === nx && g.to[1] === ny) ||
        (g.from[0] === nx && g.from[1] === ny && g.to[0] === ax && g.to[1] === ay),
    );
    if (gate) {
      const forward = gate.from[0] === ax && gate.from[1] === ay && gate.to[0] === nx && gate.to[1] === ny;
      if (!forward || gate.only !== dir) {
        return { ok: false, reason: 'one-way-gate', state, gate, crossedGate: null, mark: null };
      }
    }

    const next = { agent: [nx, ny], blocks };
    const mark = this.marks.find((m) => m.x === nx && m.y === ny) ?? null;
    return { ok: true, state: next, crossedGate: gate ?? null, mark, direction: dir };
  }

  // BFS 枚举有限可达状态；cap 防止意外的爆炸输入。
  reachable(cap = 50_000) {
    const seen = new Map();
    const queue = [this.start];
    seen.set(this.key(this.start), this.start);
    while (queue.length) {
      if (seen.size > cap) throw new Error(`可达状态超过 ${cap}，请检查场景声明`);
      const state = queue.shift();
      for (const dir of Object.keys(DIRS)) {
        const out = this.step(state, dir);
        if (!out.ok) continue;
        const k = this.key(out.state);
        if (!seen.has(k)) {
          seen.set(k, out.state);
          queue.push(out.state);
        }
      }
    }
    return [...seen.values()];
  }

  // 执行计划（支持嵌套的合成动作），逐步回读；非法即停。
  runPlan(plan) {
    const flatten = (items, path = []) =>
      items.flatMap((item, i) =>
        Array.isArray(item) ? flatten(item, path.concat(i)) : { action: normalizeDir(item), path: path.concat(i) },
      );
    const steps = [];
    let state = this.start;
    let ok = true;
    for (const { action, path } of flatten(plan)) {
      const out = this.step(state, action);
      steps.push({ action, path, before: state, ...out });
      if (!out.ok) { ok = false; break; }
      state = out.state;
    }
    return {
      ok,
      finalState: state,
      atGoal: this.atGoal(state),
      steps,
      gateCrossings: steps.filter((s) => s.crossedGate).map((s) => ({ step: s.path.join('.'), only: s.crossedGate.only })),
    };
  }
}

// 判定两套 gate 集合是否描述同一组有向边。
export function sameGates(a, b) {
  const norm = (gates) => gates.map((g) => `${g.from.join(',')}->${g.to.join(',')}/${g.only}`).sort();
  const left = norm(a), right = norm(b);
  return left.length === right.length && left.every((v, i) => v === right[i]);
}
