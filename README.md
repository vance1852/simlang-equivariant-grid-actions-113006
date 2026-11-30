# 镜像场景的动作等变编译与复用验证

桌面移动演示把同一滑块任务布置成镜像：照片和终点镜像后，原脚本的“朝左/朝右推”若不随之改写，会把车推向反面；印有单向标记的地面还可能直接拒绝镜像后的动作。本仓库用 Node.js 标准库实现一套本地场景规约、等变编译器与执行复核，在抽象网格上回答“同一程序什么时候能用于多个布置”。

fixtures/program.txt 保存源声明或示例规程。fixtures/records.json 保存与之对应的合成工位或业务记录。

## 模块

- `lib/directions.mjs`：四方向与 D4 对称群（恒等、LR/TB 镜像、90/180/270 旋转、对角翻转）。统一的整数仿射 `Transform`，支持点映射、方向改写、求逆、复合、网格自双射判定与矩形网格的群元素裁剪。
- `lib/scene.mjs`：抽象网格 `Scene`。声明初态（代理+滑块）、墙、单向门（有向边，只允许按 `only` 方向穿过）、随格附着的方向标记、目标；BFS 枚举有限可达状态；`step/runPlan` 给出每步合法性、过线记录与可观察结果，计划支持嵌套合成动作。
- `lib/plan.mjs`：program.txt 风格规约解析器（括号感知分句），并把声明的对称实例化为 `Transform`，用几何推导反查声明的动作表是否一致。
- `lib/equivariance.mjs`：三层等变检查。
  - 结构层：门、图案、墙随变换后是否与目标场景对应；
  - 转移关系层：对每个可达状态与每个方向，`t(step(s,a)) = step'(t(s), t(a))`，合法性也要一致，失败返回首个破坏步；
  - 计划/策略层：改写后的计划轨迹步步对应；策略要求 `policy'(t(s)) = t(policy(s))`。
- `lib/compiler.mjs`：等变编译器。产物分三档：`reuse`（同轨道直接复用）、`degraded`（带 frame 的降级复用，现场用本地坐标解释）、`rejected`（物理布置破坏对称，带反例）。`packTarget` 按 cap 装填，同轨道只存一份规范计划；`findReusableLayouts` 查询候选布置能否共享。
- `lib/runtime.mjs`：现场运行与复核。回读同时保留本地与规范两套坐标/方向、合成动作位置、是否过单向线；`auditObservations` 识别未转向、目标坐标不一致、对称预期冲突、漏报过线；`reconstructOrientation` 从每次运行独立还原当时方向与动作合法性；`traceCounterexample`/`evaluateNaiveMirror` 给出反例在另一边实际走到哪里。
- `lib/records.mjs`：records.json 适配（场景、输入索引、loaded 事件的 frame）与 wire.json 分片字节的换行分隔 JSON 解码。

## 交换约定

mirror 还要变换 gate 的方向和位置。gate 约束进入该列的方向，内部统一表示为有向边；records 里的 `{x, only}` 列门按网格中值行归一边。target 可识别显式改写动作（`explicit`），也可用每次运行的 frame 映射解释本地坐标。cap 是可储计划数量，同轨道产物只占一个 cap。observed 属对应 part，过单向线的独立可观察信息不得缺失。

## 判定口径

- 无标记地面的 LR 镜像：转移与计划均等变，两布置共享一个规范产物，right 的本地动作由 `east` 改写为 `west`。
- 带 east-only 单向门的地面：几何镜像期望门变成另一侧的 west-only；现场若仍保留 east-only，结构层即判 `one-way-gate-breaks-symmetry`，转移检查在试图逆行的状态上返回 `one-way-gate` 破坏步。
- 只镜像照片与终点、不改写动作：动作本身可能仍合法，但车被推向反面、到不了规范终点——`evaluateNaiveMirror` 用最终坐标与 `atGoal` 同时指出。
- 两个现场即使抽象上共享规范状态，各自的回读仍独立记录本地方向、坐标与合法性，可分别还原。

## 读取资料

fixtures/wire.json 含两次 TCP 连接的分片，十六进制内容拼接后为 UTF-8 的换行分隔 JSON。测试只用回环地址重新传送字节。channel 标明记录种类，session 是来源局部键，record 为原记录。分片边界没有消息含义。

使用 Node.js 24.22.2 和标准库。运行 `node --test` 核对全部模块（29 个测试），运行 `node demo.mjs` 查看端到端七段报告（规约解析、plain 复用、marked 破坏、回读复核、方向还原、朴素镜像反例、布置查询与 90° 旋转），运行 `node input.mjs` 查看输入摘要。读取入口也接受同结构资料目录。manifest.json 保存规程和记录原件的 SHA-256。
