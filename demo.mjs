// 端到端演示：program.txt 规约 + records.json 现场记录的等变编译与执行复核。
// 运行：node demo.mjs

import { readFile } from 'node:fs/promises';
import { readInput } from './input.mjs';
import { parseProgram, toTransform, sceneFromProgram } from './lib/plan.mjs';
import { Scene } from './lib/scene.mjs';
import { mirrorLR, identity, symmetryGroup, rotate90 } from './lib/directions.mjs';
import { transformScene, checkTransitionEquivariance, checkPlanEquivariance } from './lib/equivariance.mjs';
import { compileProduct, packTarget, findReusableLayouts } from './lib/compiler.mjs';
import { runDeployment, auditObservations, reconstructOrientation, traceCounterexample, evaluateNaiveMirror } from './lib/runtime.mjs';
import { buildScenes, indexInputs, loadsFromEvents, frameByName, decodeWireSessions, collectObserved } from './lib/records.mjs';

const line = (title) => console.log(`\n=== ${title} ===`);

const { source, records } = await readInput();
const program = parseProgram(source.toString('utf8'));
const { width, height } = program.grid;
const yMid = Math.floor(height / 2);
const tDecl = program.transforms[0];
const LR = toTransform(tDecl, width, height);

line('1. 规约解析');
console.log({ grid: program.grid, 对称: tDecl.name, 动作表: tDecl.actionTable, 观察项: program.observes });

// 两个布置的起点对应 records 的 inputs；plain 地面无单向门。
const mkScene = (id, x, gate) => new Scene({
  id, width, height,
  start: { x, y: yMid },
  gates: gate ? [{ x: gate.x, y: gate.y ?? yMid, only: gate.only }] : [],
});
const leftPlain = mkScene('left/plain', records.inputs[0].x, null);
const rightPlain = mkScene('right/plain', records.inputs[1].x, null);
const plan = ['east']; // 共享程序 p1：规范坐标下“朝右推”

line('2. 无标记地面：镜像等变成立，两布置共享一个产物');
const leftLoad = { deployment: 'left', frame: identity(width, height), localPlan: plan, explicitActions: true };
const rightLoad = { deployment: 'right', frame: LR, localPlan: LR.inverse().mapActions(plan), explicitActions: true };
const packed = packTarget(records.targets.desk, [
  { id: 'left', scene: leftPlain, plan, frame: identity(width, height) },
  { id: 'right', scene: rightPlain, plan, frame: LR },
]);
console.log('目标存储计划数:', packed.storedPlans, '/ cap', packed.cap, '；削减:', packed.savedPlans, '份');
console.log('right 的本地动作表（显式改写）:', packed.loads.find((l) => l.deployment === 'right').localPlan);

line('3. 带单向标记地面：物理破坏对称（门的允许方向没有随镜像翻转）');
const markedScenes = buildScenes(records, width, height);
const markedLeft = new Scene({ ...markedScenes.marked, id: 'left/marked', start: { x: 1, y: yMid } });
const markedRight = new Scene({ ...markedScenes.marked, id: 'right/marked', start: { x: 3, y: yMid } });
const markedProduct = compileProduct(markedLeft, plan, LR);
console.log('层级:', markedProduct.tier, '；原因:', markedProduct.reason);
const mirrorBroken = transformScene(markedLeft, LR, 'marked→LR');
console.log('原门:', markedLeft.gates[0], '；镜像后几何期望的门:', mirrorBroken.gates[0], '；现场实际门:', markedRight.gates[0]);
const transition = checkTransitionEquivariance(markedLeft, markedRight, LR);
console.log('转移等变:', transition.equivariant, '；首个破坏步:', transition.failures[0] ? {
  状态: transition.failures[0].state.agent,
  源动作: transition.failures[0].action,
  改写动作: transition.failures[0].mappedAction,
  源结果: transition.failures[0].sourceResult,
  目标结果: transition.failures[0].targetResult,
} : null);

line('4. 执行回读与复核：现场实际没有转向');
const runLeft = runDeployment(leftPlain, leftLoad);
const runRight = runDeployment(rightPlain, rightLoad);
const observedFromWire = collectObserved(decodeWireSessions(JSON.parse(await readFile('fixtures/wire.json', 'utf8'))));
console.log('从 TCP 报文重建的 observed 事件数:', observedFromWire.length);
const audit = auditObservations(records.events, { left: runLeft, right: runRight }, {
  left: { action: 'east' },
  right: { action: 'west' },
});
for (const f of audit.findings) console.log('不一致:', f.code, '—', f.detail ?? '', f);

line('5. 每次运行独立还原方向与动作合法性（共享状态不丢现场信息）');
console.log('left :', reconstructOrientation(runLeft.readback));
console.log('right:', reconstructOrientation(runRight.readback));

line('6. 反例：只镜像照片与终点、不改写动作时实际走向哪里');
const naive = evaluateNaiveMirror(rightPlain, plan);
console.log('朴素镜像（仍执行 east）:', { 合法: naive.ok, 最终坐标: naive.finalAgent, 到达期望终点: naive.atGoal });
const trace = traceCounterexample(leftPlain, rightPlain, LR, plan);
console.log('正确改写时的两边轨迹对照:', trace);

line('7. 布置查询：哪些候选可共享降级产物；旋转 90° 的轨道差异');
const candidates = [rightPlain, markedRight];
const reusable = findReusableLayouts(packed.products[0], candidates, symmetryGroup(width, height));
console.log(reusable);
const square = sceneFromProgram(program, { id: 'square', start: { x: 0, y: 0 } });
const r90 = rotate90(width, height);
const rotated = transformScene(square, r90, 'square→R90');
console.log('R90 后尺寸:', rotated.width, '×', rotated.height, '；east 被映为:', r90.mapDir('east'));
