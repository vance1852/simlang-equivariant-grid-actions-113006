// 本地场景规约解析器（program.txt 风格的分号声明）。
// 支持：grid / reflect | rotate / move / start / gate / mark / goal / composite / observe。

import { Transform, normalizeDir } from './directions.mjs';
import { Scene } from './scene.mjs';

function parseExpr(expr) {
  // 只接受 x、y、整数常量与 + - 的线性表达式，返回 {a,b,c}。
  const tokens = expr
    .replace(/\s+/g, '')
    .match(/(-?\d+\.?\d*)|[xy]|[+-]/g);
  if (!tokens || tokens.join('') !== expr.replace(/\s+/g, '')) {
    throw new Error('无法解析坐标表达式: ' + expr);
  }
  const term = { a: 0, b: 0, c: 0 };
  let sign = 1;
  for (const tk of tokens) {
    if (tk === '+') { sign = 1; continue; }
    if (tk === '-') { sign = -1; continue; }
    if (tk === 'x' || tk === 'y') {
      if (tk === 'x') term.a += sign; else term.b += sign;
    } else if (/^-?\d+$/.test(tk)) {
      term.c += sign * Number(tk);
    } else {
      throw new Error('坐标表达式只支持整数线性式: ' + expr);
    }
    sign = 1;
  }
  return term;
}

function parseActionTable(body) {
  const table = {};
  for (const part of body.split(';').map((s) => s.trim()).filter(Boolean)) {
    const m = part.match(/^([A-Za-z]+)\s*=\s*([A-Za-z]+)$/);
    if (!m) throw new Error('动作改写应为 old=new: ' + part);
    table[normalizeDir(m[1])] = normalizeDir(m[2]);
  }
  return table;
}

export function parseProgram(text) {
  const out = {
    grid: null,
    transforms: [],
    moveRules: [],
    start: null,
    gates: [],
    marks: [],
    goals: [],
    composites: [],
    observes: [],
  };
  // 分句必须对花括号感知：actions { a=b; c=d; } 内的分号不是语句边界。
  const statements = [];
  let depth = 0, buf = '';
  for (const ch of text) {
    if (ch === '{') depth++;
    if (ch === '}') depth--;
    if (ch === ';' && depth === 0) {
      if (buf.trim()) statements.push(buf.trim());
      buf = '';
    } else {
      buf += ch;
    }
  }
  if (buf.trim()) statements.push(buf.trim());
  for (const raw of statements) {
    const stmt = raw.replace(/\s+/g, ' ');
    let m;
    if ((m = stmt.match(/^grid\s+W\s+(\d+)\.\.(\d+)\s+by\s+(\d+)\.\.(\d+)$/))) {
      const [, x0, x1, y0, y1] = m.map(Number);
      if (x0 !== 0 || y0 !== 0) throw new Error('grid 暂要求从 0 起算: ' + raw);
      out.grid = { width: x1 + 1, height: y1 + 1 };
    } else if ((m = stmt.match(/^(reflect|rotate)\s+(\w+)\s+\(x,y\)->\(([^)]+)\)\s+actions\s*\{([^}]*)\}$/))) {
      const [, kind, name, pointBody, actionBody] = m;
      const [xExpr, yExpr] = pointBody.split(',').map((s) => s.trim());
      const pt = { x: parseExpr(xExpr), y: parseExpr(yExpr) };
      const table = parseActionTable(actionBody);
      out.transforms.push({ kind, name, map: pt, actionTable: table, raw });
    } else if ((m = stmt.match(/^move\s+(\w+)\s+from\s+(\w+)\s+to\s+(.+)$/))) {
      out.moveRules.push({ action: normalizeDir(m[1]), axis: m[2], delta: m[3].trim() });
    } else if ((m = stmt.match(/^start\s+\((\d+),(\d+)\)(?:\s+blocks\s+([\d(),\s]+))?$/))) {
      const blocks = m[3]
        ? m[3].trim().split(/\s+/).map((p) => p.replace(/[()]/g, '').split(',').map(Number))
        : [];
      out.start = { x: Number(m[1]), y: Number(m[2]), blocks };
    } else if ((m = stmt.match(/^gate\s+at\s+\((\d+),(\d+)\)\s+only\s+(\w+)$/))) {
      out.gates.push({ x: Number(m[1]), y: Number(m[2]), only: normalizeDir(m[3]) });
    } else if ((m = stmt.match(/^mark\s+at\s+\((\d+),(\d+)\)(?:\s+dir\s+(\w+))?(?:\s+label\s+(\w+))?$/))) {
      out.marks.push({ x: Number(m[1]), y: Number(m[2]), dir: m[3] ? normalizeDir(m[3]) : null, label: m[4] ?? null });
    } else if ((m = stmt.match(/^goal\s+\((\d+),(\d+)\)$/))) {
      out.goals.push([Number(m[1]), Number(m[2])]);
    } else if ((m = stmt.match(/^composite\s+(\w+)\s*=\s*\[([^\]]+)\]$/))) {
      out.composites.push({ name: m[1], actions: m[2].split(',').map((s) => normalizeDir(s.trim())) });
    } else if (stmt.startsWith('observe ')) {
      out.observes.push(stmt.slice('observe '.length).trim());
    } else {
      throw new Error('无法识别的规约语句: ' + raw);
    }
  }
  if (!out.grid) throw new Error('规约缺少 grid 声明');
  return out;
}

// 把声明里的对称条目实例化为 Transform，并核对声明的动作表与几何推导一致。
export function toTransform(decl, width, height) {
  const t = new Transform({
    a: decl.map.x.a, b: decl.map.x.b, c: decl.map.x.c,
    d: decl.map.y.a, e: decl.map.y.b, f: decl.map.y.c,
    name: decl.name,
  });
  for (const [from, to] of Object.entries(decl.actionTable)) {
    const derived = t.mapDir(from);
    if (derived !== to) {
      throw new Error(`${decl.name} 的动作表 ${from}=${to} 与几何推导 ${from}=${derived} 不一致`);
    }
  }
  if (!t.isAutomorphism(width, height)) {
    throw new Error(`${decl.name} 不是 ${width}×${height} 网格的自双射`);
  }
  return t;
}

// 由规约直接构造场景（start/gate/mark/goal 可选）。
export function sceneFromProgram(program, spec = {}) {
  const p = typeof program === 'string' ? parseProgram(program) : program;
  return new Scene({
    width: p.grid.width,
    height: p.grid.height,
    start: spec.start ?? p.start ?? { x: 0, y: 0 },
    gates: spec.gates ?? p.gates,
    marks: spec.marks ?? p.marks,
    goals: spec.goals ?? p.goals,
    walls: spec.walls ?? [],
    id: spec.id ?? 'program',
  });
}
