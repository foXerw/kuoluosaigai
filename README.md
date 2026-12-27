# kuoluosaigai

> 谐音"阔落塞该"。一个终端风的概念首页 + 真匿名聊天室，致敬无头骑士异闻录里的 Dollars 频道。

![kuoluosaigai 主界面](docs/screenshot.png)

打开站点，像在接入一个匿名频道：开机序列逐行打印日志、光标闪烁，按回车或点击屏幕，一道扫描线自上而下扫过，露出黑底扫描线的主界面。随机分到一个频道（绿/青/品红/琥珀），代号 + 频率显示在顶栏。点中央脉动的「进入聊天室」，服务端即时给你分配一个 `ANON-XXXX` 匿名代号，进入全屏终端聊天——无需登录、在线人数实时可见。还能开一个只有你知道 ID 的私房把朋友叫来：房间就是一个 6 位短码，服务器不存任何聊天记录，历史由在场浏览器和常驻机器人在内存中接力转发。

## 特性

- **开机序列 + 接入动画**：打字机式终端日志 + 闪烁光标；Enter 键 / 点击任意处触发，自上而下扫描线 wipe 露出主界面（三态相位 `boot → wiping → shell`，reduced-motion 直达终态）
- **4 个随机频道**：SETSUBUN(绿) / NEBULA(青) / MAGENTA(品红) / AMBER(琥珀)，sessionStorage 持久，刷新不跳变；状态栏 🔄 RESHUFFLE 一键换频，主色经 CSS 变量 全局注入
- **真匿名聊天室**：Node + WebSocket 自托管后端，随机昵称（不可自选）、频道徽章、纯文本 + 限速(10/min) + 超长拒绝（280 个 Unicode 码点）、真实在线计数、断线退避重连
- **长对话**：首页待机显示 STANDBY，入房后才显示真实在线人数。聊天列表达到上限后继续跟随新消息。向上翻阅时保持阅读位置，点「↓ 回到最新」恢复跟随。
- **多聊天室**：房间 = 6 位 `[a-z0-9]` 短码 ID，除此之外零元数据。四个公共房承接抽签落地；抽屉里可新建私房（复制 ID 邀友）、按 ID 加入（未知 ID 拒绝——碰运气需要运气）、从列表移除。服务器没有房间目录、不可搜索；聊天记录**不落服务器**——记忆存在在场者的浏览器里，新人进入向在场者索取并多数派合并，最后一人离开，这段共同记忆就此消亡。护栏：100 人/房、历史 200 条/份、浏览器 LRU 20 房×500 条、输错 ID 10 次/分、建房 5 间/分、切房 20 次/分。站内 RULES 页向用户讲明全部规则
- **个人 AI Bot（BOT DECK）**：顶栏 BOT 入口开控制台——自建「人格卡」（名字/性格/话痨度/温度等），每个 bot 以匿名参与者连进你指定的房间，按拟人节奏接话与发起闲聊（概率分档、思考/打字延迟、小时预算、rate 限频退避、随机 AFK）。AI 服务商自配：DeepSeek/Kimi/OpenRouter 预设或任意 OpenAI 兼容 baseUrl，**API key 只存你本机浏览器（localStorage），页面代码直连服务商**，聊天服务器不经手。同机多标签用租约心跳互斥，保证同一 bot 只在一处跑；**关标签页即停**：dispose 停全部 runner、释放租约、冲刷 token 用量。同房多 bot 按「家族」协调（对话预算共享视角、房间级闲置发起调度）。**P4 拟人化**：上下文压成 transcript 单条、注入公开贴吧真实短句 few-shot，按人似分布抽目标字数，允许模型选择沉默，一条输出可拆 2–4 条间隔发送；静默窗内被点名会进入「迷糊层」（更慢、更短、不拆段）。**P3 远端 deck**：BOT DECK 头部可切换「本浏览器 / 已配对 daemon 设备」，在手机上用 `saigai-bot pair` 的 6 位码接管常驻设备；远端只能看到 keyHint，API key 永不进中继
- **聊天室 favicon**：深蓝底、白色开口圆环和亮蓝色圆点
- **降级**：尊重 `prefers-reduced-motion`，关动效直接显示终态；WS 端点未配置时聊天室显示离线文案不崩；http 部署（非安全上下文）没有 `crypto.randomUUID`，BOT DECK 的标签页标识自动降级为本机生成的时间戳+随机串——跨标签互斥只需同机唯一，不受影响

## 技术栈

| 层 | 技术 |
|---|---|
| 前端 | Vue 3 + Vite + Vitest。终端界面与控制台共用原生控件和 CSS 主题变量 |
| 后端 | Node.js + [`ws`](https://www.npmjs.com/package/ws)，无框架、无数据库；落盘只有房间 ID 注册表 `server/data/rooms.log`（append-only）与设备配对表 `server/data/devices.json`（P3a），消息内容永不落盘 |
| 传输 | WebSocket，JSON 文本帧 |
| bot 核心包 | [`packages/bot-core`](packages/bot-core/)（`kuoluosaigai-bot-core`）：浏览器 BOT DECK 面板与 `saigai-bot` 常驻 daemon 共用的**宿主无关核心**——纯 ESM、零 Vue/DOM/localStorage，浏览器与 Node 两侧只是注入的宿主原语不同 |

生产默认统一服务：一个 Node 进程同端口托管 `dist/` 静态与 WebSocket（见下方部署）。多房间协议与 P2P 记忆的现行权威文档：[`docs/superpowers/specs/2026-10-20-kuoluosaigai-multi-room-design.md`](docs/superpowers/specs/2026-10-20-kuoluosaigai-multi-room-design.md)；[`docs/chatroom-architecture.md`](docs/chatroom-architecture.md) 为 v2 时期的历史技术文档（含大量「为什么这么设计」的问答，但单房间设定已过时）。

## 发送、回执与隐私

- 开机动画可以直接跳过。独自进入空房时可以查看公共频道人数，选择有人且未满的频道，或新建房间后复制房号邀请朋友。随机频道不会自动切换。独处在公共房或打开房间列表时，页面可见期间每 15 秒刷新连接数，30 秒未更新则隐藏过期结果。发言后仍可使用推荐，私房不主动推荐。
- 数量按连接统计，包含多标签和机器人。新版内置机器人在入房时自报 BOT，列表显示其中的 BOT 数量。未标记的连接也可能是机器人。更新服务器、浏览器及独立常驻端后生效。BOT DECK 可查看会话输入、输出、总 token 数和小时余量。
- 单条消息最多 280 个 Unicode 码点。超长原文留在输入框。每个房间可有一条等待确认的消息，等待时可继续编辑下一条。限速、断线或 10 秒未收到回执时可恢复草稿。有未发送或未确认内容时，按 Esc 或点关闭会先请求确认。确认退出或刷新页面后清空草稿。
- 支持回车或点「发送」。输入法选字期间暂停提交。迟到的成功回执只会移除同一请求对应的未编辑草稿，不会覆盖后续编辑。房间列表的「查看草稿」可在满房或离线时查看、复制或确认丢弃该房的草稿，不会向当前房发送。等待回执期间禁止丢弃。处理完草稿和待确认消息后即可移除私房。若移除当前私房后又输入内容，列表会保留「临时草稿」入口，处理完自动消失。向上翻阅记录时，「回到最新」会显示下方新增的消息数。
- 浏览器在 `message` 中附带 `roomId` 和随机 `requestId`。服务端广播后向发送者单独返回 `sent`，拒绝时返回对应的 `error` 或 `rate`。确认只表示服务端已接受。最近 2 分钟内，同房间重复请求只回执一次发送结果，最多保留 4096 个请求标识，不保存正文。服务端重启、记录淘汰或超时后，请核对消息再重试。前后端分开托管时请先升级服务端。
- 持有房间码即可加入。服务器不保存聊天正文，但在场设备可以转发历史。AI 机器人可能将最近最多 40 条上下文发给配置的模型服务商。独立设备上的机器人不会随浏览器关闭而下线。
- 浏览器和常驻机器人转发历史时优先保留最近的完整消息，每份最多 200 条，同时遵守 256 KiB 帧限制。服务端优先向两位见过较多近期消息的成员请求历史，其余名额按负载分配。每次默认最多请求 3 人，每位成员每分钟最多转发 30 份。请求发出即预留额度，收到回复或 2 秒窗口结束后释放预留。窗口内重复请求合并处理。机器人只转发已收到服务端确认的消息，发言回显中的请求编号仅发给自己。没有在线副本或转发额度耗尽时，仍可能看不到历史。

### 入房、邀请与提醒

- 同一时间只处理一次入房或建房。WebSocket 握手或入房确认各有 10 秒超时，超时后重新连接，优先回到原房间，不自动重复建房或发送草稿。房满时可重试或换房。房间列表显示满员和草稿标记，超过 50 个房间时分批刷新人数。草稿只保留在当前页面的内存中。关闭或刷新前浏览器可能提示确认，移动端强制退出时无法保证提醒。
- 公共频道只有自己或仅有自报 BOT 陪伴时，也能查看其他频道和各频道的话题提示。连接数不能证明有真人在线。私房不显示公共频道推荐。
- 在房间列表中为已保存的私房生成邀请链接和二维码。二维码由本机生成。复制房间码、邀请链接和草稿会等待剪贴板写入成功，失败时可选中文字手动复制。房间号放在网址片段中，接收者点击后加入。持码即可入房，浏览器历史、剪贴板和截图可能留下房间号，请只分享给信任的人。
- 后台消息提醒默认关闭，可在房间列表为当前聊天页面开启。页面隐藏时在标题显示未读数，浏览器允许系统通知时也会提示有新消息，通知不含聊天正文。

### 机器人调用预算

同一浏览器的多个页面可分别编辑不同机器人。支持 Web Locks 的安全来源会将保存操作排队。遇到同一项冲突时保留已保存的版本，请复制本页还需要的修改，再刷新核对。存储受限时，面板会提示哪些能力不可用。此时仅在一个标签页启动机器人。

机器人每 15 秒续约。心跳停顿满 60 秒后，另一页可以接管。旧页在恢复显示、续约、调用模型和发言前核对持有者。已经发出的请求可能继续计费，页面仍在运行且收到模型返回的有效用量时，停止后的迟到用量只计入累计值。

机器人收到目标房间的入房确认后才开始处理对话和主动发言。握手或入房卡住超过 10 秒时重新连接，连续超时最多重试 3 次。切房和断线会取消尚未发出的旧请求。已经发到模型服务商的请求仍可能计费。

浏览器端可编辑本地 BOT 设置，常驻端可在单个 BOT 的配置中添加以下字段，默认关闭。

```json
{ "budget": { "requests": 50, "limit": 1, "input": 2, "output": 8 } }
```

上例每次运行最多请求 50 次，包含重试。按每百万输入和输出 token 分别计价 2 和 8，累计估算达到 1 后，下一次请求前停止。三个金额使用同一币种，请按实际模型填写价格。模型未报告用量时会暂停后续调用。切房后的迟到回复只记用量和费用，不发往新房间。聊天服务限流时暂停新请求，到期自动恢复，连续三次限流仍会停机。重启机器人会重置计数，最后一次调用可能超过估算额度。严格的账单上限请在模型服务商处设置。

导出配置会保留每个机器人的预算，密钥仍从 `KUO_LLM_KEY` 读取。常驻端的一份配置只使用一个服务商和模型，导出后请核对单价。热重载识别预算新增、修改和移除，正在运行的机器人沿用启动时的额度。日志会提示当前额度，重启对应机器人后新设置生效。

## 本地开发

开发与构建使用 Node.js 22.13+，推荐 Node 24。Vite 保留了 `VUE_APP_WS_URL` 和原有端口。

```bash
npm ci                     # 按锁文件安装所有工作区
npm run dev                # 前端 http://localhost:8080（被占用会自增端口）

# 后端聊天服务（另开终端，换个端口避免打架）
PORT=8081 npm start        # 未 build 时静态部分回 502 提示，不影响 ws；测试期可用 KUO_ROOMS_FILE=/tmp/rooms.log 隔离注册表

# 让 dev 前端连到本地后端：项目根新建 .env.local
echo "VUE_APP_WS_URL=ws://localhost:8081" > .env.local
```

打开两个浏览器窗口访问前端，各自经开机序列 → 进入聊天室，即可看到对方加入 / 发言 / 在线数变化；一边 `[+ NEW]` 建个私房、把 6 位 ID 粘给另一边加入，再切回公共房切回来——历史记录仍在（P2P 记忆）。

```bash
npm test               # 浏览器端、聊天服务与 daemon 全量测试，含纯 Node e2e
npm run build          # 生产构建，产物在 dist/
```

推送前运行 `npm run verify`，包含前端、共享核心、服务端和常驻机器人的测试，以及 ESLint、生产构建、静态预压缩和 Chromium 实测。首次运行前安装 `npx playwright install --with-deps chromium`，也可将 `CHROMIUM_PATH` 指向本机浏览器。保持 `VUE_APP_WS_URL` 为空，让测试只连接临时本地服务。构建后可单独运行 `npm run test:browser`，它使用独立会话验证收发消息、满房重试、切房草稿、双实例私房邀请、窄屏发送、重启后回房、机器人历史合并及剪贴板被拒时的草稿操作。

## 部署（统一服务）

> 常驻 bot daemon（`saigai-bot`）的 PVE / NAS / Windows 三路线部署见
> [`docs/saigai-bot-deploy.md`](docs/saigai-bot-deploy.md)；Dockerfile 与 compose 模板在
> `packages/bot-daemon/deploy/`。

整站可作为一个 Node Web 服务一键上线——前端静态 + WebSocket 同进程、同端口。适配 Render / Railway / Fly / VPS / Heroku 等能跑 Node 的平台。

> **BOT DECK 抽包（P0）不改任何部署模型**：`packages/bot-core` 只是源码组织与依赖边界的重构，运行时不新增进程、不新增服务——部署仍是原来的三步 `npm install && npm run build && npm start`，core 随前端打进 `dist/`。

| 命令 | 作用 |
|---|---|
| `npm install` | 装依赖（workspaces 同时装 `server/` 子包） |
| `npm run build` | 构建前端，产物在 `dist/` |
| `npm start` | 启动统一生产服务：托管 `dist/` + WebSocket，同 `PORT` |
| `npm test` | 跑前端 + 后端全部测试 |
| `npm run bench:server` | 服务端基准（本机回环；结果与解读见 `docs/perf-baseline.md`） |

平台流程即标准三步：

```bash
npm install
npm run build
npm start            # 默认 http/ws://localhost:8080，平台用 PORT 环境变量指定端口
```

默认 `npm run build` 会为带内容哈希的 JS 和 CSS 同时生成 `.gz` 文件。统一服务会按浏览器的 `Accept-Encoding` 选择版本，缺少压缩文件时仍能使用原始文件。带哈希的资源可缓存一年，HTML 和 SPA 回退每次重新验证。若自行托管静态文件，请保留原始文件并按托管平台配置压缩。

前端打开后**无需配置 `.env`**：未注入 `VUE_APP_WS_URL` 时，WS 端点按页面同源推导（`ws(s)://<同 host:port>`），与同进程后端自动连通。若要把前后端拆到不同域名托管，构建时注入 `VUE_APP_WS_URL=wss://你的后端域名` 覆盖同源默认即可。

> 纯静态平台（Netlify / Vercel / Cloudflare Pages）不跑 `npm start`，只用 `npm run build` 的 `dist/`；此时聊天后端需在能跑 Node 的平台单独托管，并用上面的环境变量指过去。

### 落盘面必须可写且持久（`server/data/`）

`server/data/` 是服务端的落盘面，部署时必须**可写**且**跨重启/重部署保留**：

- `rooms.log`：append-only 的房间 ID 注册表（首次启动自动建目录并写入公共房种子）。注册表一丢，所有私房 ID 集体失效、永别，只剩四个公共房被种子重新点亮，即规则页预告的「世界末日」彩蛋；对运维来说它就是事故。
- `devices.json`（P3a）：设备身份（令牌 hash）与已配对浏览器 session。丢了不会泄露任何 key，但所有浏览器需要重新 `pair`；daemon 的本地令牌不变，重新扫码即可。可用 `KUO_DEVICES_FILE` 指到持久盘。

容器文件系统临时的平台（Render / Railway / Fly 免费版等）请把持久卷挂到 `server/data/`，或用 `KUO_ROOMS_FILE`/`KUO_DEVICES_FILE` 指到持久盘。

### 在 Microverse 上部署

在应用的「健康检查」中填写 `/readyz`，接受的状态码只填 `204`。服务初始化完成、WebSocket 可用且首页引用的脚本和样式齐全时返回 204，未就绪时返回 503。请将构建生成的 `dist/build-assets.json` 一并部署。新版会核对首页、脚本、样式、按需加载模块和 gzip 副本的大小与 SHA-256 摘要。缺少清单、文件缺失或摘要不匹配会返回 503。文件标识、大小和时间戳未变化时，已核验结果最多复用 60 秒。旧构建仍使用原有的存在性或大小检查。普通未知路径可能回退到首页并返回 200，不能用来判断聊天服务已就绪。部署前先运行 `npm run build`。测试套件另用两条真实 WebSocket 连接验证入房和消息转发。

仓库已用 `microverse.buildExclude` 把 `server/data` 排除在构建指纹之外。创建房间和更新设备表不会再触发不必要的重新构建。此设置只影响构建判断，不会移动、删除或备份数据。更换应用目录时优先使用外部持久目录，停写后备份并复制原文件，配置上述两个绝对路径，再验证旧房间与设备配对。外部目录须单独备份。

蓝绿切换期间，两个新版实例如共用同一份可追加的 `KUO_ROOMS_FILE`，可在查找新房间时增量读取另一实例新建的房号。请保持日志只追加，恢复或更换日志后重启服务。在线人数、实时消息、回执和设备中继仍属于单个进程。建议切流后尽快让旧连接重新入房。
同机的两个新版实例可以在交接时共用同一路径的 `KUO_DEVICES_FILE`，文件系统须支持原子创建目录和原子重命名。写入时先独占同目录的 `devices.json.lock`，重读设备表并核对目标设备，再原子替换。若设备已被另一个实例修改，或另一写入正在进行，本次操作会失败，请刷新后重试配对或撤销。旧进程会在下一次命令或推送时核对浏览器会话。首次从不支持锁的版本升级时，请先让旧版停止设备写入。

缺少设备表时首次启动允许创建空表。已有文件损坏、版本不支持或运行期间意外丢失时，`/readyz` 返回 503，设备写入暂停。请先备份现场，检查权限或恢复有效的 v1 设备表，重新探测应返回 204。

写锁目录内的文件名包含进程号和本次写入的唯一标识。在能读取 Linux 启动标识和 PID 命名空间的同机环境，确认持有进程已退出后，下次写入会自动收回锁并清理对应的临时文件。短时争用不影响就绪。占用持续 30 秒且无法确认已退出时，`/readyz` 返回 503 并记录告警。不会仅凭时间删除锁。遇到空锁、跨主机或重启前的旧锁，请确认所有写入进程均已停止，备份后移走对应的 `<设备表路径>.lock` 目录，保留原设备表，再检查就绪状态。

### 配对限速的运维前提（P3a/Q8）

设备配对按 IP 限速 5 次/60s，键优先 `CF-Connecting-IP`。**前提是源站端口只对
cloudflared 开放、不对公网直接可达**；如果攻击者能绕过 Tunnel 直连源站，这个头可以
伪造，5/IP 的限速就退化成按连接限速。部署时请把源站防火墙/安全组只放行本机或
Tunnel 出口。

## 项目结构

```
server/
  index.js                # Node+ws 聊天服务：多房间路由/昵称/限速/截断/历史中继/护栏
  static.js               # 异步静态服务、预压缩文件协商与缓存策略
  rooms.js                # 房间 ID 注册表：genRoomId + append-only 落盘
  start.js                # 入口，读 PORT 启动
src/
  theme/channels.js       # 4 频道定义 + 抽签/重抽/公共房 ID 映射
  chat/                   # 多房间纯逻辑模块（无 Vue 依赖，独立可测）
    roomCache.js          # 房间消息 LRU 缓存（20 房×500 条，纯内存）
    roomList.js           # 我的房间列表（localStorage 只存 ID，公共房不可删）
    rulesContent.js       # RULES 页文案（逐条对代码核真）
  bots/                   # BOT DECK 浏览器适配层（逻辑主体在 packages/bot-core，本层只做宿主注入）
    store.js              # 注入 vue reactive / localStorage / 跨标签租约 / 主人昵称，再导出 core 常量
    lease.js              # 跨标签租约互斥（localStorage 心跳，浏览器专属，不进 core）
  composables/
    useTypewriter.js      # 打字机序列
    useChat.js            # WebSocket 传输 + 房间协议（join/create/切房/历史窗口/重连回房）
  components/
    BootSequence.vue      # 开机序列 + Enter/点击触发
    ScanlineWipe.vue      # 接入扫描线覆盖层
    ChannelShell.vue      # 主界面外壳（代号/状态栏/RESHUFFLE）
    CenterGate.vue        # 聊天室入口
    ChatRoom.vue          # 全屏终端聊天 UI（顶栏/Esc 优先级/色随房）
    RoomDrawer.vue        # 右侧房间抽屉（列表/加入/新建/复制/移除）
    RulesModal.vue        # 规则浮层（房间生命周期与数据原理）
  styles/terminal.css     # 扫描线/噪点/辉光/降级
  App.vue                 # 装配：抽频道/主题注入/相位切换/聊天室接入
public/
  favicon.svg             # 聊天室蓝白世界环
packages/bot-core/        # kuoluosaigai-bot-core：浏览器面板与未来 saigai-bot daemon 共用的宿主无关核心
                          #（type: module，纯 Node 可 import；Vue/DOM/localStorage 全由宿主注入，架构检查器钉死）
  index.js                # 唯一公开面（显式具名导出，无 export *）
  deck.js                 # createDeck：配置模型/持久化端口/runner 注册表/租约与闲置调度主体
  runner.js               # 单 bot 编排器：入站帧处置 → 节奏决策 → LLM → 发送 → 记账上报
  connection.js           # bot 独立 WS 连接：退避重连/自动回房，WebSocketImpl 注入点
  rhythm.js               # 拟人节奏：概率分档/思考与打字延迟/对话预算/随机 AFK/闲置调度器
  prompt.js               # 人格+房间上下文 → OpenAI chat/completions messages
  llm.js                  # OpenAI 兼容客户端：原生 fetch + AbortController，错误分流
  buffer.js               # 观战/上下文环形缓冲（浅拷贝读出，防污染）
  historyMerge.js         # P2P 历史收集和多数派合并，浏览器与 bot 共用。每窗口同一连接最多一份，合计最多 12 份，每份最多 200 条
  timing.js              # bot tick / 跨标签租约心跳的 HEARTBEAT_MS 唯一权威定义（`server/index.js` 同名常量属 WS keepalive 域、值 30000，勿混）
```

设计文档见 `docs/superpowers/specs/`，实现计划见 `docs/superpowers/plans/`。

## 路线图

- [x] v1：概念首页 + 聊天室入口（纯静态）
- [x] v1.1：接入动画补全（Enter 键 + 扫描线 wipe）
- [x] v2：WebSocket 真匿名聊天室（随机昵称、单全局房间、频道徽章）
- [x] 部署：统一服务打包（`npm install && npm run build && npm start`，静态 + ws 同 PORT，同源免配）
- [x] v3：多聊天室（纯 ID 房间、P2P 历史记忆、注册表落盘、反脚本护栏、RULES 页）
- [x] P4 拟人化：Tieba few-shot + transcript 单条 + 目标长度/沉默/分段/语气/迷糊（bot-core，浏览器与 daemon 共用）
- [x] P2 交付形态：可发布 npm 包 + Docker/NAS compose + PVE/NAS/Windows 三路线部署文档
- [x] P3 控制中继：服务端设备通道/配对/路由、daemon 设备客户端/pair/revoke、浏览器远端 BOT DECK（本机/设备切换、会话撤销、keyHint）
- [x] 硬化与性能基线：useChat socket 竞态、history 帧清洗、badge 截断、crypto 随机源、全局建房闸、HTML no-cache；`history-req` 扇出上限 3（历史流量 -69%，见 `docs/perf-baseline.md`）
- [ ] 后续：后端水平扩展（Redis pub/sub）、进一步测试读屏体验、HTTPS/wss（解公司网络拦截）
