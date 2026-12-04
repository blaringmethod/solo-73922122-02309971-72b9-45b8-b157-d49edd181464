# 手语小窗校样台（Sign PiP Proof）

给短片加手语小窗前的**位置校样页**：用 Vite + TypeScript 实现。打开本地 MP4，录入各镜头的切点与必须保留的矩形（字幕、人物等），按**原片像素**设定小窗宽高的**两档**尺寸；每个镜头在 **4 个角 × 2 档**中选一种，整段不得压住该镜头保留区；相邻镜头角或档不同记 **1 次调整**，全片次数不得超过设定上限。剪辑师可锁定已审镜头的角/档；改保留区或锁定后立即重排。无解时**保留全部锁定、撤下旧排法**，并指出**最早排不下去的镜头**；有解时绿色小窗随播放与拖动进度在原片上实时预览。

所有视频文件只在本机浏览器内读取/解码，不上传任何服务器。

## 快速启动（Docker Compose，推荐交付方式）

```bash
docker compose up --build
# 浏览器打开 http://localhost:8080
```

- 镜像为多阶段构建：`node:22-alpine` 内执行 `npm ci → npm run test → npm run build`，再由 `nginx:1.27-alpine` 托管 `dist/`。
- 容器内 nginx 监听 80，宿主机映射 **8080**；带 healthcheck。
- 停止：`docker compose down`。

> 若 8080 被占用，可改 `docker-compose.yml` 左侧端口，例如 `"18080:80"`。

## 本地开发（不用 Docker）

```bash
npm install
npm run dev        # http://localhost:5173 （已绑定 0.0.0.0）
npm test           # Vitest：41 个用例 / 6 个文件（含 120 组 DP/穷举对拍、锁定无解、happy-dom 整页冒烟、手语单时间轴同步 16 例）
npm run typecheck  # tsc --noEmit
npm run build      # 类型检查 + 生产构建到 dist/
npm run preview    # 本地预览构建产物 http://localhost:4173
```

## 操作流程

1. **打开 MP4**：顶栏「打开本地 MP4」、中央空状态按钮，或把 `.mp4` 拖进窗口；也可点侧栏「载入内置示例短片」（仓库 `public/sample.mp4`，若随包提供）。
2. **录入切点**：播放/拖动进度到切点，点播放条「✂ 在播放头切分镜头」；也可在每张镜头卡片直接改入点/出点（秒，两位小数），或「＋ 新增镜头」、删除镜头（时间区间自动并入相邻镜头）。进度条上的琥珀色刻度是各镜头入点。仓库内置 `public/sample.mp4`（12s、1280×720、三段各 4s，画面含左/中/右人物框与底部字幕带），可直接点「载入内置示例短片」练习 4s/8s 切分；该素材可用 `FFMPEG_BIN=/path/to/ffmpeg bash scripts/generate-sample.sh` 重新生成。
3. **录入保留区**：选中镜头卡片（或点卡片头部跳到该镜头）后，在原片画面上：
   - 空白处按下拖出矩形 = 新建保留区；
   - 框内拖动 = 移动；
   - 拖四个红色手柄 = 缩放；
   - 卡片里的 X/Y/宽/高数值框可精确按原片像素填写。
4. **设定小窗两档**：侧栏「① 小窗规格」直接填档一/档二的宽、高（原片像素；载入视频后按分辨率给出 16:9 比例的默认值），并设贴边留白、与保留区的避让间隙、全片调整次数上限。
5. **看排法与预览**：成功时顶部绿色横幅给出镜头数与调整次数/上限及分界清单；画面上绿色小窗按当前播放时间所属镜头的排法定位，播放跨切点或拖动进度都会即时切换；小窗标签显示镜头号、角位、档位与像素尺寸。可选「载入手语画面」把真实手语 MP4 放进小窗：**两段 MP4 共用同一条时间轴**（参考片 `t` 时刻 = 原片 `t` 时刻）——暂停后拖进度，小窗立即停在原片所选时刻对应的手语帧；播放中两路时差超过 **0.35 秒**自动 seek 校正；参考片未就绪或跟不上时先显示占位（载入中/对齐中/缓冲），对齐后自动跟播；参考片读不出（网络/解码/编码不支持）会弹 toast 并在小窗内显示错误占位与「重新载入手语参考」按钮，原片照常播放、暂停和拖动。
6. **锁定已审镜头**：确认某镜头位置后点卡片「🔒 锁定当前排法」，其角/档成为硬约束，系统围绕锁定重新排其余镜头；锁定后卡片上的角/档分段按钮可直接改选（等同改锁定，立即重排），再点锁定按钮可解锁。
7. **无解处理**：红色横幅与对应镜头卡片标出「最早排不下去的镜头」（含时间码与原因），旧小窗预览立即撤下；所有锁定保留。横幅提供快捷动作：
   - 预算型失败：「预算提高到 N 次」（N 为忽略预算时的最少调整次数）；
   - 锁定几何冲突：「解锁该镜头」；
   - 任意失败：「定位最早失败镜头」（跳转并暂停到该镜头入点、高亮其保留框）。

侧栏「③ 算法自检」会在页面加载时运行 6 个确定性场景（含任务要求的**锁定后无解**），可点「重新运行」查看结果。

## 实现结构

```
index.html               Vite 入口（zh-CN）
src/
  main.ts                页面骨架、文件/拖放/示例/快捷键、横幅动作、mountApp() 组装
  solver.ts              纯函数求解器：几何避让 + 带预算 DP + 最早失败诊断（无 DOM 依赖）
  store.ts                应用状态仓库：镜头/保留区/锁定/排法；改动即 recompute；
                         无解时 plan=null（撤旧排法）而 locks 保留；shotAtTime()
  overlay.ts             Canvas 保留区编辑层：拖框/移动/四角缩放，源像素↔显示像素换算
  player.ts              播放器、进度条刻度、时间码、PiP 百分比定位；把双片同步委托给 SignSyncController
  signSync.ts            手语参考单时间轴同步状态机：idle/loading/stalled/ready/error；
                         暂停拖动即对位、播放 0.35s 漂移校正、未就绪/跟不上占位、错误占位+重试
  shotPanel.ts           右侧栏：规格/预算仪表/调整分界、镜头卡片、自检面板、说明
  selftest.ts            6 个确定性自检场景（页面面板与 Vitest 共用）
  dom.ts format.ts style.css
scripts/
  generate-sample.sh     用 ffmpeg 重新生成 public/sample.mp4（三段不同人物框/字幕带/镜头标注）
tests/
  solver.test.ts         几何规则、计数语义、预算/锁定、120 组随机 DP↔8^n 穷举对拍
  store.test.ts          状态语义：切分/删除/锁定捕获/锁定无解撤排/恢复
  selftest.test.ts       应用内自检场景必须全过
  ui-smoke.test.ts       happy-dom 整页挂载 + 真实按钮链路（锁定→无解→定位→解锁/提预算）
  sign-sync.test.ts      SignSyncController 假媒体单测 13 例：暂停拖动对位、中途载入自动跟播、
                         0.35s 边界与漂移校正、缓冲占位、错误/重试/清除/销毁
  sign-sync-ui.test.ts   happy-dom 真实 mountApp 接线 3 例：range input 拖到 8.5s 手语片同步、
                         播放到 6s 中途载入 + rAF 帧泵校正、读不出 toast/错误占位且原片可控
Dockerfile               多阶段：node:22-alpine 跑测试与构建 → nginx:1.27-alpine 托管
nginx.conf               SPA 回退、assets 长缓存、gzip、MP4 缓存
docker-compose.yml       8080:80 + healthcheck
```

### 算法要点

- 候选集 = 4 角 × 2 档 = 8；`pipRectFor()` 用原片像素与 `edgeMargin` 锚定四角；`isPlacementFeasible()` 校验尺寸有效、含边距不越界、与保留区（外扩 `clearance`）严格不相交（共边不算遮挡）。
- DP 层 = 镜头；状态 key = `角:档`，节点保存到达该状态的**最少调整次数**与父指针。转移代价 = 相邻选择角不同或档不同时 1（同时变化仍为 1）。只保留 `cost ≤ maxAdjustments` 的状态；同一 key 仅留最小代价（低代价路径支配高代价路径）。
- 某一层第一次没有可达状态时，该层下标即**最早排不下去的镜头**——它是从片首起在同一预算下第一个不存在任何合法前缀排法的镜头，定义可被穷举预言机逐前缀验证。
- 失败时另跑一次不限预算 DP，给出「排到该镜头最少需要几次」与「全片最少需要几次」，用于横幅量化提示和一键提预算；并区分 `geometry`（该镜头 8 种候选全灭，或锁定值本身与保留区冲突）与 `budget`（候选存在但调整预算/锁定链不可行）。
- 成功解取末层代价最小状态并沿父指针还原，因此给出的就是满足预算的**调整次数最少**排法；成功后 `changedBoundaries` 驱动横幅与卡片「↔ 调整点」标记。

## 实测记录（本仓库交付前）

- `npm run typecheck`：通过（strict + noUnusedLocals/Parameters）。
- `npm test`：**4 个测试文件 / 25 个用例全部通过，退出码 0**。其中：
  - `solver.test.ts` 11 个：几何坐标/共边/字幕带封角/尺寸越界/间隙、计数语义、预算 0 冲突最早镜头、锁定几何死路、约束满足，以及 **120 个确定性随机小实例与 8^n 暴力穷举在可行性与最早失败镜头上完全一致**；
  - `store.test.ts` 8 个：媒体初始化默认值、切分/删除合并、锁定捕获、**锁定冲突无解时 `plan=null`、diagnosis 指向镜头 3、两个 lock 保留、解锁即恢复**、改保留区触发 geometry；
  - `selftest.test.ts`：页面自检 6 场景全过，关键输出：
    - `[selfcheck] PASS 锁定后无解：保留锁定 / 撤下旧排法 / 指出最早镜头 / 解锁恢复 — 无锁定基线可排=true；锁定保留=true；旧排法已撤下=true；最早排不下去=镜头 3；解锁后恢复=true`
    - `[selfcheck] PASS 预算诊断：冲突链最少 2 次调整，上限 1 时指出镜头 4 并给出量化结论`
  - `ui-smoke.test.ts` 5 个（happy-dom 挂载真实 `main.ts`）：骨架与自检面板渲染、经「示例按钮 + loadedmetadata」链路载入后卡片/规格/横幅/PiP 百分比位置正确、卡片锁定按钮接线、冲突后红横幅/`data-earliest` 卡片/错误文案/PiP 撤下、「定位」跳转 8s 并暂停、卡片解锁恢复、横幅「提高预算」把上限改为 1 并恢复。
- `npm run build`：通过；产物 `dist/index.html` + `assets/index-*.css (≈19.5KB)` + `assets/index-*.js (≈49KB，gzip ≈17.5KB)`。
- `vite preview` 后 `curl` 核对：`/` 200、JS/CSS 资源 200 且 `content-type` 正确、标题正确。
- `docker-compose.yml` 结构按 Compose 规范编写（build/ports/healthcheck/restart），`Dockerfile` 内的测试与构建命令与本地一致。

## 手语双片同步修复记录（本次交付）

任务：修好两处同步问题——①原片暂停后拖进度，手语小窗停在旧动作；②原片播到一半才载入手语参考，小窗有画面却跟不动。约束：两段 MP4 用同一条时间轴；暂停拖动后小窗停在所选时刻对应的手语帧；播放中两路时差 ≤ 0.35s；手语未就绪/跟不上先显示占位、对齐后自动跟播；参考片读不出要提示并显示占位，原片照常播放/暂停/拖动；用 Docker Compose 启动校样页。

### 根因与改动

- 新增 `src/signSync.ts` 的 `SignSyncController`（与 DOM 布局解耦的同步状态机，阶段 `idle / loading / stalled / ready / error`），集中管理手语 `<video>` 的 seek、play/pause、漂移校正与占位显隐/文案。
- 缺陷①根因：旧 `PlayerController.onRangeInput`/`seek` 只写主片 `currentTime`，且 rAF 里的手语同步块被 `!v.paused` 门控——暂停态完全不驱动手语片。现在进度 `input`、`seek()`（微调/定位/重启）都调用 `signSync.seekToMain(t)` 立即对位；rAF 每帧 `tick(t, playing)` 在暂停态以 0.05s 阈值兜底重对齐，保证拖动结束后停在所选帧。
- 缺陷②根因：旧 `loadSign()` 只设 `src/load()`，`loadeddata` 监听仅切换显隐——既不把参考片 seek 到主片当前时刻，也从不调用 `play()`（新载入的媒体默认暂停），而 rAF 校正块同样要求主片在播放且只 seek 不拉起播放。现在载入即显示「载入中」占位；`loadeddata/canplay/playing/seeked/waiting/stalled/error` 事件与每帧 tick 共同收敛：出帧后先 seek 到主片时刻，播放态自动 `play()`；播放中 `|sign.t − main.t| > 0.35s` 硬 seek 校正，校正/缓冲期间显示「对齐中/跟不上」占位，对齐后自动撤占位跟播；参考片意外暂停或 `readyState<2` 同样进入占位并自愈。
- 读不出：手语片 `error` 事件映射为错误占位（简短原因 + 「重新载入手语参考」按钮，可原地重试），并通过 `PlayerHooks.onSignError` 接 `main.ts` 的 toast 给出完整提示；错误态不触碰主片任何控制。
- 配套：`main.ts` 占位结构新增 `#pipSignStatus`/`#pipSignRetry` 与状态文案；`style.css` 增加状态配色、状态行、重试按钮（恢复 `pointer-events`）与占位顶部避让标签条；每次载入新原片时 `player.clearSign()` 并由 `store.loadMedia()` 回收旧手语 blob URL，避免两条时间轴串片；侧栏操作说明补充同步契约。
- 新增自动化回归：`tests/sign-sync.test.ts`（13 例，手写假媒体做确定性状态机/边界/错误/销毁测试）与 `tests/sign-sync-ui.test.ts`（3 例，happy-dom 挂载真实 `main.ts`，走真实 range input、play 按钮与手动 rAF 帧泵）。

### 实际验证（本沙箱执行）

- `npm run typecheck`：通过（strict + noUnusedLocals/Parameters）。
- `npm test`：**6 个测试文件 / 41 个用例全部通过**（基线 25 + 新增 16）；`npm run build`：通过，产物 `dist/assets/index-*.css ≈ 20.4KB`、`index-*.js ≈ 55.5KB`。
- 真实浏览器解码级 E2E（Playwright 驱动 Chromium 131 headless，脚本在沙箱临时目录、未入仓），经页面真实文件链路（`#mp4Input` / `#signInput` 的 change 事件 + blob URL）：
  - **暂停拖动**：同一 12s 示例片分别拖到 7.5s 与 2.35s，主片与手语片 `currentTime` 差均为 **0.000s**；对两路视频同尺度抽帧做像素比对，平均绝对差 **0.00**；截图肉眼确认小窗分别呈现 SHOT 2（4–8s、中部人物框，7.5s）与 SHOT 1（0–4s、左侧人物框，2.35s）的对应手语/参考帧。
  - **播放中载入**：主片播放到约 6.2s 时才载入手语参考；对齐时刻两路时差 **0.125s**，参考片自动播放；对齐后连续 257 个 rAF 帧的稳定窗口内最大时差 **0.177s（≤ 0.35）**，stalled 占位帧 **0**；片尾两路同时到达 12s 并一起停。
  - **读不出**：损坏的 `.mp4` 触发 `MEDIA_ERR_SRC_NOT_SUPPORTED(code 4)`，错误占位标题/原因文案/重试按钮/toast 均出现；随后主片播放时间持续前进（0.77s→1.47s）、可暂停、可拖到 2.00s；改选有效参考后自动恢复 ready、占位撤下且两路对齐到 2s。全程无未捕获 page error。
- 环境限制与替代手段：本沙箱自带的 Playwright Chromium 未编入 H.264 解码器（`canPlayType('video/mp4; codecs="avc1..."')` 为空，H.264 样片报 `DEMUXER_ERROR_NO_SUPPORTED_STREAMS`），故 E2E 用仓库 `public/sample.mp4` 经 ffmpeg 转码的**同时间轴** VP9-in-MP4（12s/1280×720/30fps，画面内容与时间标注一致）验证真实解码与同步；交付的 `public/sample.mp4` 未改动，仍是 H.264/yuv420p，常规 Chrome/Edge/Firefox/Safari 可直接播放；「编码不支持→错误占位+toast、原片不受影响」路径也由上述损坏文件用例及早先 H.264 主片在该 Chromium 中的 error 探测覆盖。

### 尚未完成 / 受限项

- **本沙箱没有 docker CLI、dockerd、`/var/run/docker.sock`，也无 root，无法实际执行 `docker compose up --build`**（与基线记录的限制相同）。已用与 `Dockerfile` 相同的 Node 22 工具链在工作区实际跑通 `npm ci` → `npm run test`（41 例）→ `npm run build`；`docker-compose.yml` 与 `Dockerfile` 本次未修改，新增测试会在镜像构建的 `RUN npm run test` 阶段一并执行。请在有 Docker 的环境执行 `docker compose up --build`，浏览器打开 http://localhost:8080 做最终验收。
- 未在带 H.264 硬件解码的常规桌面浏览器中做人工全流程走查（拖框编辑/锁定/无解等既有功能仍由原 25 个用例与 happy-dom 冒烟覆盖，且全部通过）；同步机制本身已有真实 Chromium + 真实解码的 E2E 证据。
- 浏览器 E2E 脚本与转码素材位于沙箱 `/tmp/e2e`（含本地解压的 Chromium 依赖库），不属于仓库交付物；仓库内可重复的回归入口是 `npm test` 中的 16 个新增用例。

## 已知限制与余项

- 仓库自带 `public/sample.mp4`（12s、1280×720、H.264/yuv420p/30fps、约 5.5MB；三段各 4s，含 SHOT 1/2/3 标注、左/中/右黄色人物框与底部字幕带），已用 ffprobe 校验流信息、抽取 2/6/10 秒三帧肉眼确认、并经 dev/preview 服务器 `HEAD /sample.mp4` 返回 200 与正确 `video/mp4` 长度。可用 `scripts/generate-sample.sh` 重新生成（需要带 libx264 + drawtext/freetype 的 ffmpeg）。
- **本沙箱没有 Docker daemon（也无 docker CLI / 无 root / 无 `/var/run/docker.sock`），因此未能在本机实际 `docker compose up --build`**；已用与镜像内相同的 Node 22 工具链完成依赖安装、`npm test`（6 文件 41 用例）、`npm run build` 与静态服务 HTTP 核对，Dockerfile 内的测试/构建命令与本地一致。请在有 Docker 的环境执行一次 `docker compose up --build` 做最终验收（镜像构建会再跑一遍全部测试）。
- 同步层已在沙箱内用 Playwright Chromium 131 + 真实解码做过 E2E（详见上方「手语双片同步修复记录」，含暂停拖动帧级对齐与播放 0.35s 时差实测）；但该 Chromium 无 H.264 解码器，E2E 素材用同时间轴 VP9 转码片替代。拖框手感、H.264 示例片在常规桌面浏览器（Chrome/Edge/Firefox/Safari）的肉眼走查仍建议人工过一遍；DOM 接线由 happy-dom 冒烟覆盖，几何与排法由单测/穷举覆盖，示例片已抽帧确认。
- 时间录入以秒为单位（0.01s 步进），未做帧号/帧率换算；切点区间允许手工编辑出重叠/空隙，预览按时间最近镜头兜底，求解只依赖镜头顺序与各自保留区。
- 小窗位置与排法由本页校样；可选载入与原片同时间轴的手语 MP4 做帧级同步参考（暂停拖动对位、播放 0.35s 漂移校正、占位自愈、错误提示与重试均已实现并测试）；最终合成（ffmpeg/剪辑软件）不在本页范围内，本页交付的是**位置与排法校样结论 + 双片同步预览**。
- 求解目标是「满足约束的最少调整解」；角/档之间暂无剪辑偏好权重（例如偏好右上），如需要可在 DP 代价中加入偏好或在锁定之外增加「建议但不锁定」的软偏好。
