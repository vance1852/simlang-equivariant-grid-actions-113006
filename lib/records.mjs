// 业务记录适配层：把 records.json 的 maps/targets/inputs/events 接到抽象网格与运行时，
// 并提供从 wire.json 分片字节重建换行分隔 JSON 的读取器（与回环测试同一约定）。

import { Scene } from './scene.mjs';
import { mirrorLR, identity } from './directions.mjs';

// records 的 y 缺省取网格中值，与列门归一口径一致。
export function buildScenes(records, width = 5, height = 3) {
  const y = Math.floor(height / 2);
  const scenes = {};
  for (const [mapId, map] of Object.entries(records.maps)) {
    scenes[mapId] = new Scene({
      id: mapId,
      width,
      height,
      gates: map.gate ? [{ x: map.gate.x, y: map.gate.y ?? y, only: map.gate.only }] : [],
      start: { x: 0, y },
    });
  }
  return scenes;
}

// inputs 按 part(id) 索引；left/right 对应规约里的两个镜像布置。
export function indexInputs(records) {
  const byPart = new Map();
  for (const input of records.inputs) byPart.set(input.id, input);
  return byPart;
}

// loaded 事件给出每个现场装载的 frame（id / LR）与共享 program。
export function loadsFromEvents(records) {
  const loads = new Map();
  for (const ev of records.events.filter((e) => e.kind === 'loaded')) {
    loads.set(ev.part, { program: ev.program, frameName: ev.frame });
  }
  return loads;
}

export function frameByName(name, width, height) {
  if (name === 'id') return identity(width, height);
  if (name === 'LR') return mirrorLR(width, height);
  throw new Error('未知 frame: ' + name);
}

// 把 wire.json 的十六进制分片还原为换行分隔的 JSON 记录数组。
export function decodeWireSessions(sessions) {
  return sessions.map((chunks) => {
    const text = Buffer.concat(chunks.map((c) => Buffer.from(c, 'hex'))).toString('utf8');
    return text
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line));
  });
}

// 从解码后的报文流聚合 observed 事件（按 session/channel 原样保留）。
export function collectObserved(decodedSessions) {
  const events = [];
  for (const records of decodedSessions) {
    for (const envelope of records) {
      if (envelope.record?.kind === 'observed') events.push(envelope.record);
    }
  }
  return events;
}
