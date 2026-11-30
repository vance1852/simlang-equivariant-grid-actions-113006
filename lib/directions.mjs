// 方向与网格对称变换群（D4 的矩形子集）。
// 所有变换统一表示为整数仿射映射：
//   x' = a*x + b*y + c
//   y' = d*x + e*y + f
// 方向只受线性部分作用（平移不改变方向）。

export const DIRS = Object.freeze({
  north: [0, -1],
  east: [1, 0],
  south: [0, 1],
  west: [-1, 0],
});

// 规约里允许的短名。
const ALIASES = Object.freeze({
  n: 'north', e: 'east', s: 'south', w: 'west',
  up: 'north', right: 'east', down: 'south', left: 'west',
  N: 'north', E: 'east', S: 'south', W: 'west',
});

export function normalizeDir(name) {
  if (typeof name !== 'string') throw new Error('方向必须是字符串: ' + String(name));
  const key = ALIASES[name] ?? name;
  if (!DIRS[key]) throw new Error('未知方向: ' + name);
  return key;
}

export class Transform {
  // m: {a,b,c,d,e,f,name?}
  constructor(m) {
    this.a = m.a; this.b = m.b; this.c = m.c;
    this.d = m.d; this.e = m.e; this.f = m.f;
    this.name = m.name ?? 'affine';
  }

  mapPoint([x, y]) {
    return [this.a * x + this.b * y + this.c, this.d * x + this.e * y + this.f];
  }

  mapDir(name) {
    const [dx, dy] = DIRS[normalizeDir(name)];
    const vx = this.a * dx + this.b * dy;
    const vy = this.d * dx + this.e * dy;
    for (const [dir, [ux, uy]] of Object.entries(DIRS)) {
      if (vx === ux && vy === uy) return dir;
    }
    throw new Error(`${this.name} 未把方向 ${name} 映到主轴方向`);
  }

  // 对方向序列做改写：镜像/旋转后的“本地动作表”。
  mapActions(actions) {
    return actions.map((a) => (Array.isArray(a) ? this.mapActions(a) : this.mapDir(a)));
  }

  inverse() {
    const det = this.a * this.e - this.b * this.d;
    if (det !== 1 && det !== -1) throw new Error('变换非正交，无法在网格上求逆');
    const inv = (v) => det * v;
    const a = inv(this.e), b = inv(-this.b), d = inv(-this.d), e = inv(this.a);
    const c = -(a * this.c + b * this.f);
    const f = -(d * this.c + e * this.f);
    return new Transform({ a, b, c, d, e, f, name: this.name + '⁻¹' });
  }

  compose(other) {
    // 先做 other，再做 this：r = this ∘ other
    const t = this, o = other;
    return new Transform({
      a: t.a * o.a + t.b * o.d,
      b: t.a * o.b + t.b * o.e,
      c: t.a * o.c + t.b * o.f + t.c,
      d: t.d * o.a + t.e * o.d,
      e: t.d * o.b + t.e * o.e,
      f: t.d * o.c + t.e * o.f + t.f,
      name: `${t.name}∘${o.name}`,
    });
  }

  // 是否把 W×H 网格（坐标 0..W-1, 0..H-1）双射到自身。
  isAutomorphism(width, height) {
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        const [px, py] = this.mapPoint([x, y]);
        if (px < 0 || px >= width || py < 0 || py >= height) return false;
      }
    }
    return true;
  }

  // 目标网格尺寸（90 度旋转会交换宽高）。
  mapsDims(width, height) {
    const corners = [[0, 0], [width - 1, 0], [width - 1, height - 1], [0, height - 1]];
    const xs = corners.map((p) => this.mapPoint(p)[0]);
    const ys = corners.map((p) => this.mapPoint(p)[1]);
    return { width: Math.max(...xs) + 1, height: Math.max(...ys) + 1 };
  }

  toJSON() {
    return { name: this.name, a: this.a, b: this.b, c: this.c, d: this.d, e: this.e, f: this.f };
  }
}

export const identity = (w, h) =>
  new Transform({ a: 1, b: 0, c: 0, d: 0, e: 1, f: 0, name: 'id' });

export const mirrorLR = (w, h) =>
  new Transform({ a: -1, b: 0, c: w - 1, d: 0, e: 1, f: 0, name: 'LR' });

export const mirrorTB = (w, h) =>
  new Transform({ a: 1, b: 0, c: 0, d: 0, e: -1, f: h - 1, name: 'TB' });

export const rotate180 = (w, h) =>
  new Transform({ a: -1, b: 0, c: w - 1, d: 0, e: -1, f: h - 1, name: 'R180' });

// 顺时针 90 度：(x,y) -> (H-1-y, x)，目标网格 H×W。
export const rotate90 = (w, h) =>
  new Transform({ a: 0, b: -1, c: h - 1, d: 1, e: 0, f: 0, name: 'R90' });

export const rotate270 = (w, h) =>
  new Transform({ a: 0, b: 1, c: 0, d: -1, e: 0, f: w - 1, name: 'R270' });

export const transpose = (w, h) =>
  new Transform({ a: 0, b: 1, c: 0, d: 1, e: 0, f: 0, name: 'D' });

export const antiTranspose = (w, h) =>
  new Transform({ a: 0, b: -1, c: h - 1, d: -1, e: 0, f: w - 1, name: 'AD' });

// 矩形网格上真正自映射的 D4 元素；非正方形时旋转 90/270 与对角翻转被剔除。
export function symmetryGroup(width, height) {
  const all = [
    identity(width, height),
    mirrorLR(width, height),
    mirrorTB(width, height),
    rotate180(width, height),
    rotate90(width, height),
    rotate270(width, height),
    transpose(width, height),
    antiTranspose(width, height),
  ];
  return all.filter((t) => t.isAutomorphism(width, height));
}

// 稳定字符串化，用于场景的规范键（轨道判定）。
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}
