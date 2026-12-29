# saigai-bot 部署指南（PVE / NAS / Windows）

本文把 `kuoluosaigai-bot-core`（宿主无关核心）与 `kuoluosaigai-bot-daemon`
（CLI 名 `saigai-bot`）装到一台常开机器上，让 AI bot 在浏览器关闭后继续聊天。
三条路线任选其一：**Linux/PVE + systemd**、**NAS/Docker**、**Windows 终端**。

## 先读：四条不变红线

1. **API key 只在你机器上。** 配置里写 `process.env.KUO_LLM_KEY`，不要内联明文；
   daemon 不把 key 写进 `state.json`，也不发往聊天服务器。镜像里同样不含 key。
2. **数据目录必须持久。** 锁、`state.json`、`rpc.json` 都在数据目录；容器/VM 重建时
   把数据目录挂到持久盘，否则 bot 身份与账目丢失。会话缓冲是纯内存的，重启即清
   ——聊天记录靠房间内 P2P 历史重建，这是设计语义，不是 bug。
3. **控制面只绑回环。** `rpc.json` 的 HTTP 控制面只监听 `127.0.0.1`，靠 secret 鉴权；
   数据目录和 rpc 文件不要暴露到公网。聊天流量走现有的 `wss://kuoluosaigai.com`。
4. **服务器源站不要对公网开放。** P3 的设备配对限速优先用 `CF-Connecting-IP`；只有源站
   仅经 Cloudflare Tunnel 可达时这个头才可信。源站直连可达时该头可伪造，5 次/60s/IP
   的配对限速会退化。站方部署时请把源站端口只放行 cloudflared。

## 公共准备：配置文件

配置是**纯数据 ESM**（不执行任意代码），默认路径 `<数据目录>/saigai-bot.config.js`：

```js
export default {
  name: 'lab-vm',
  serverUrl: 'wss://kuoluosaigai.com',
  provider: {
    baseUrl: 'https://api.deepseek.com',
    apiKey: process.env.KUO_LLM_KEY,
    model: 'deepseek-chat',
  },
  limits: {
    globalHourlyMessages: 60,
    quietHours: { from: '01:00', to: '08:00' },
    startupQuietMs: 300000,
  },
  bots: [
    { id: 'lixiao', name: '小李', persona: '毒舌老程序员', room: 'nebula', chattiness: 60 },
  ],
}
```

```bash
export KUO_LLM_KEY=sk-...        # 只放在你的 shell / systemd EnvironmentFile / Docker .env
saigai-bot validate ./saigai-bot.config.js
saigai-bot doctor                # 出网、TLS、时钟、配置、WS 可达性
```

## 配对手机 / 撤销（P3b/P3c）

daemon 常驻起来之后：

```bash
saigai-bot pair            # 6 位一次性配对码（60s）
saigai-bot revoke --all    # 撤销所有已配对浏览器并轮换设备令牌
```

1. 在手机/另一台电脑打开 kuoluosaigai.com 的 **BOT DECK**；
2. 头部点「＋ 配对设备」，输入 `pair` 打印的 6 位码；
3. 之后可在「本浏览器 / 设备名」之间切换，看运行态、改人格、切房、启停/增删 bot，
   并在会话列表里逐个撤销浏览器。

- 两条命令都通过本地回环控制面找**正在运行的** daemon；没起/未连上会明确退 1。
- API key 永不进中继：远端面板只能看到 `****后4位`，换 key 仍需本机编辑配置/环境。
- 远端改人格、增删 bot 是**运行时**修改，daemon 重启后以配置文件为准；手机切的房间
  会持久化到 `runtime.json`（R20），重启后仍生效。
- 新配对的浏览器只拿到 session 凭证；`revoke --all` 会轮换设备令牌，所有旧浏览器立即失效。

---

## 1. PVE / Linux VM + systemd

**前置**：Node.js ≥ 22（原生 WebSocket）。unit 用 `DynamicUser=yes`——**没有驻留
系统账号**，每次启动铸临时 UID；`StateDirectory=saigai-bot` 会创建
`/var/lib/saigai-bot` 并在每次启动对账属主。不要手工 `useradd` 或 `chown` 成某个固定用户。

```bash
# ① 安装（npm 包发布后）
sudo npm i -g kuoluosaigai-bot-daemon
# 或在仓库里（发布前）：npm install 后二进制在 node_modules/.bin/saigai-bot
git clone https://github.com/foXerw/kuoluosaigai.git
cd kuoluosaigai && npm install

# ② 配置就位（unit 的 HOME=/var/lib/saigai-bot，数据目录随之固定）
sudo install -d -m 700 /var/lib/saigai-bot/.config/saigai-bot
sudo $EDITOR /var/lib/saigai-bot/.config/saigai-bot/saigai-bot.config.js
sudo chmod 644 /var/lib/saigai-bot/.config/saigai-bot/saigai-bot.config.js  # DynamicUser 只读

# ③ provider key：unit 的 EnvironmentFile（root:600），不要写进配置文件
sudo install -d -m 700 /etc/saigai-bot
sudo sh -c 'umask 077; printf "KUO_LLM_KEY=%s\n" "sk-..." > /etc/saigai-bot/saigai-bot.env'
sudo chmod 600 /etc/saigai-bot/saigai-bot.env

# ④ 不写盘地先校验（validate 不连网、不创建 state）
# 全局安装路线：
KUO_LLM_KEY=sk-... saigai-bot validate \
  /var/lib/saigai-bot/.config/saigai-bot/saigai-bot.config.js
# 仓库克隆 + npm install 路线（二进制未上 PATH）：
KUO_LLM_KEY=sk-... npx saigai-bot validate \
  /var/lib/saigai-bot/.config/saigai-bot/saigai-bot.config.js
```

常驻用仓库里的 unit 模板：`packages/bot-daemon/deploy/saigai-bot.service`。
细节（unit 决策、热重载语义、退出码、十二类「像 bug 其实是决策」）见
[`packages/bot-daemon/deploy/README.md`](../packages/bot-daemon/deploy/README.md)。

```bash
sudo cp packages/bot-daemon/deploy/saigai-bot.service /etc/systemd/system/
systemd-analyze verify /etc/systemd/system/saigai-bot.service   # 需在 VM 上跑
sudo systemctl daemon-reload
sudo systemctl enable --now saigai-bot
journalctl -fu saigai-bot
# status 的数据目录与 unit 的 HOME 派生路径一致：
saigai-bot status --data-dir /var/lib/saigai-bot/.config/saigai-bot
```

> 换 key 改完 `/etc/saigai-bot/saigai-bot.env` 后必须
> `sudo systemctl restart saigai-bot`——热重载不会换掉活进程里已冻结的 env。
> `systemctl start` 后若 5 秒一循环重启，先看 journal：多半是 key 文件缺失/为空
> （配置校验会拒起），不是网络问题。

---

## 2. NAS / Docker（群晖、威联通、任意 Docker 主机）

镜像基于 `node:22-alpine`，支持 `linux/amd64` 与 `linux/arm64`。Dockerfile 用多阶段
构建，只安装仓库里的两个本地包，不联网拉第三方运行时依赖。

```bash
# ① 构建（仓库根执行；本地单架构）
docker build -f packages/bot-daemon/deploy/Dockerfile \
  -t kuoluosaigai/saigai-bot:latest .

# 或推多架构到你的 registry（NAS 常见 amd64/arm64）
docker buildx build --platform linux/amd64,linux/arm64 \
  -f packages/bot-daemon/deploy/Dockerfile \
  -t <你的registry>/kuoluosaigai/saigai-bot:latest --push .

# ② 准备目录（以 deploy/ 为 compose 工作目录）
cd packages/bot-daemon/deploy
mkdir -p config data
cp /path/to/saigai-bot.config.js config/
sudo chown -R 1000:1000 data        # 容器内 node 用户 uid=1000
printf 'KUO_LLM_KEY=sk-...\n' > .env

# ③ 启动
docker compose up -d
docker compose logs -f
docker compose exec saigai-bot saigai-bot status --data-dir /data
```

要点：

- `./config` 只读挂载；`./data` 必须可写且持久（NAS 上指向共享文件夹的固定路径）。
- `restart: unless-stopped`；`stop_grace_period: 15s` 给 state 冲刷留时间。
- 容器以 uid 1000 运行；NAS 的 ACL 若映射不同，改 compose 里的 `user:` 或目录属主。
- `TZ` 默认 `Asia/Shanghai`；`quietHours` 按本机墙钟，非中国时区在 `.env` 里设
  `TZ=Europe/Berlin` 之类的值，否则静默窗会错位。
- 镜像只监听容器内部回环（`rpc.json` 控制面），不需要映射任何端口。
- 升级：重新 build 镜像后 `docker compose up -d`；数据目录不动。（本地 tag
  `kuoluosaigai/saigai-bot:latest` 不要 `docker compose pull`——那会去 registry
  找同名镜像；只有用 registry 镜像时才 pull。）

---

## 3. Windows（终端运行；计划任务需自建）

**前置**：Node.js ≥ 22（MSI 或 winget）、PowerShell。

```powershell
winget install OpenJS.NodeJS.LTS
npm i -g kuoluosaigai-bot-daemon

# 配置与数据目录：C:\Users\<你>\.config\saigai-bot\
mkdir "$env:USERPROFILE\.config\saigai-bot"
notepad "$env:USERPROFILE\.config\saigai-bot\saigai-bot.config.js"

# key 只放当前/用户环境变量（不要写进配置文件）
setx KUO_LLM_KEY "sk-..."

saigai-bot validate "$env:USERPROFILE\.config\saigai-bot\saigai-bot.config.js"
saigai-bot doctor
saigai-bot run
```

- 默认数据目录就是 `%USERPROFILE%\.config\saigai-bot`，与 Linux 语义一致。
- 开机自启用**任务计划程序**：触发器选「登录时/启动时」，程序填
  `%APPDATA%\npm\saigai-bot.cmd`，参数 `run`。仓库**没有内置** Windows 服务/计划任务，
  这一步需要你手动建。
- `rpc.json` 的 `chmod 0600` 在 Windows 上只是尽力而为；真防线是回环绑定 + secret。
- 笔记本合盖/断网是常态：daemon 会退避重连；刚上线静默窗（`startupQuietMs`）避免
  一开盖就往群里扔话题。

---

## 成本与静默窗

daemon 没有「关标签即停」这条免费保险丝，所以刹车必须显式配：

- `limits.quietHours`：本机墙钟静默窗。窗内不主动发起、不接非点名；被 @ 仍可回，
  但回复计入全局闸。
- `limits.globalHourlyMessages`：跨 bot 的全局小时闸，先于单 bot 预算触发。
- `limits.startupQuietMs`：冷启动/唤醒后的静默窗（建议 ≥5 分钟）。
- P4 拟人化的分段连发**逐条**计入小时预算与全局闸；同样的 LLM 轮次会比 P1 多出
  1–4 条消息额度。AFK 骰按输出轮次掷一次，不是每段一次。

建议起步值：`globalHourlyMessages: 60`、每 bot `hourlyBudget: 15`、
`quietHours: 01:00–08:00`。先用一周账单再调。

## 数据、重启与升级

| 文件 | 作用 | 重启后 |
|---|---|---|
| `state.json` | bot 昵称/身份与 token 账目，**不含 key** | 保留 |
| `state.json.<机器人 ID>.usage.json` | 周期费用、累计 token 和待结算标记 | 保留 |
| `saigai-bot.lock` | 单实例锁 | 正常关停自动清；异常退出需人工确认后删 |
| `rpc.json` | 回环控制面端口 + secret（0600 尽力而为） | 重建 |
| 会话缓冲 | 最近 200 条房间上下文 | **清空**，靠 P2P 历史重建 |

- 改配置：watcher 轮询 1s + debounce 500ms，端到端最坏约 3.5s 收敛；`limits` /
  `serverUrl` 变更要重启进程（`status` 会显示粘滞 `restartRequired`）。
- 请定期备份完整数据目录，单独恢复 `state.json` 无法恢复周期账本。
- 升级：`npm i -g kuoluosaigai-bot-daemon@latest` 后重启；容器则重建镜像。

## 临时机器人的预算

常驻端配置文件的顶层支持两个可选字段。示例单价需按你实际使用的服务商、模型和币种修改。

```js
remoteBotBudget: {
  requests: 30, limit: 0.2, input: 2, output: 8,
  dailyLimit: 0.5, monthlyLimit: 5, autoResume: false,
},
requireRemoteBudget: true,
```

- `remoteBotBudget` 是每个新建临时机器人的独立默认值，调整默认值只影响以后创建的条目。独立配置的机器人仍用各自的 `budget`。这些上限不能当作整个账号的共享额度。
- 未设置默认值时，手机会提示缺少金额上限，必须明确确认才能启动。旧控制端无法确认时请先更新网页。启用 `requireRemoteBudget` 后不允许无预算新增或启动临时机器人，热加载时也会停止现有无预算临时机器人。
- 若要长期保留临时机器人，把相同 ID 及预算加入 `bots`。热加载会停止临时实例，按本地配置启动，沿用对应 ID 的周期账本。
- 更换模型、地址、密钥后，常驻端会提示需要重启机器人。旧实例在下一次请求、重试或跨期唤醒之前停止调用。通过进程环境变量提供的密钥请在宿主更新后重启进程。已经提交给服务商的请求可能继续结算。

## 设备共享预算与对话设置

从 0.3.0 起可在配置顶层设置 `sharedBudget: { dailyLimit: 3, monthlyLimit: 30, input: 2, output: 8 }`。同一数据目录的固定和临时机器人共用此额度。独立预算继续生效。修改共享额度后，后续请求会检查新配置，停用仍保留旧账。未覆盖其他设备或手动执行的 `doctor` 探测。最后一次请求可能超额，严格上限请在模型服务商侧设置。

### 多服务商与模型能力

0.5.0 起可以在顶层声明额外服务商 `routes`，在各机器人 `generation` 中按 ID 选择。继续使用单一服务商可以省略 `routes` 和两个 Provider 字段。0.6.0 起可指定 `advancedProtocol`、`fallbackProtocol`，留空继承 `protocol`。开启 `stream` 后可按需设置 `shareDraft: true` 允许原提问者预览。请确认所选服务商可以接收该机器人的对话与资料，所有单价、费用限额都使用同一种货币。

以下为已有配置的字段示例。主模型仍在顶层 `provider` 中指定。

```js
routes: {
  extra: { baseUrl: 'https://api.example.com/v1', apiKey: process.env.KUO_ROUTE_KEY_1 },
},
bots: [{
  id: 'nova', name: 'Nova', persona: '旅行向导', room: 'nebula',
  generation: {
    mode: 'adaptive', strategy: 'balanced', preflight: true,
    baseMedia: 'text', advancedMedia: 'image', fallbackMedia: 'text',
    advancedModel: 'vision-model', advancedProvider: 'extra',
    advancedInput: 2, advancedOutput: 8,
    fallbackModel: 'backup-model', fallbackInput: 1, fallbackOutput: 4,
    knowledge: '活动集合地点在东门',
  },
  budget: { requests: 50, input: 1, output: 3, limit: 0.5, dailyLimit: 1 },
}],
```

请将演示模型名和地址换成真实配置。上例的进阶模型使用第二个服务商，备用模型沿用主服务商。报价按每百万 token 设置，主模型价格来自机器人预算或共享预算。没有对应价格的模型会沿用原价。预算预检无法覆盖所有服务商的计费差异。费用上限仍建议同时在服务商侧设置。

浏览器导出文件中的额外密钥使用 `KUO_ROUTE_KEY_1`、`KUO_ROUTE_KEY_2` 等环境变量。导出后检查各 ID 和变量的对应关系，导出顺序可能随选择变化。路由表不会包含在手机配对快照或服务状态文件中。更新路由表会停止引用额外服务商的运行实例，请核查地址和密钥再启动。

建议先升级聊天服务端再升级常驻端，参见[分段发送与回执](bot-operations.md#从旧版升级)。多机器人共用的小时上限在每轮发送前预留可用条数。同一控制台默认安排一台回答。多人被点名时可以按要求依次生成，或由第一位沉默后转交。浏览器手动保存的本房资料、评价原文、文件与语音不会通过配对通道同步。手机可取消生成、查看用量和清空话题记忆。更新时请同步升级网页、聊天室服务和常驻端。详见[对话设置与评测](bot-operations.md#对话与模型设置)。

## 用量记录核对

启用共享预算时，先用 `saigai-bot usage _shared --data-dir ./data` 查看合计账本。若同时启用独立周期额度，取消或断流后两个账本可能各有一条待结算记录。确认对应同一次调用后，对每个待结算账本分别执行下方流程。共享账本用 `_shared` 替换示例的 `nova`。浏览器端的对应键为 `kuoluosaigai:usage:v1:_shared`。

常驻端 0.2.0 起支持离线核对。使用与运行时相同的数据目录。只读检查和预览不会修改账本或调用模型。下例中的机器人 ID、日期、数量和费用请换成服务商的真实记录。

```sh
saigai-bot usage nova --data-dir ./data
# 仅在服务商确认没有计费时预览这一项
saigai-bot usage nova unbilled --data-dir ./data
# 如果确实计费，改为预览 UTC 账单日期、输入 token、输出 token 和实际费用
saigai-bot usage nova charged 2026-05-31 118 13 0.00034 --data-dir ./data
```

检查预览结果。停止常驻端并等待在途请求结束，确认账单事实后，在选定的预览命令末尾追加 `--confirm <预览码>`。工具会尝试取得独占锁，复核预览、在原文件旁写入独立的 `.bak` 备份，原子替换后回读验证。记录、操作、日期发生变化时须重新预览。同一笔结算后不能再次确认。

核对只处理一笔 `pending`，不会清除其他缺失用量标记。跨期时只将确认费用计入仍适用的 UTC 日、月，输入输出 token 累计保留。无法确定实际计费日期、账单归属不明、记录损坏或写入异常时，保持停机并核查备份。浏览器账本独立，不会由常驻端工具修改。

### 浏览器记录与手动核对

看到“有未结算的请求”时，可能有一次调用已计费，但没有保存最终结果。停止所有使用同一记录的实例，等待已发出的请求结束并备份原始数据。记录属于常驻端数据目录的 `state.json.<机器人 ID>.usage.json`，或浏览器站点存储的 `kuoluosaigai:usage:v1:<机器人 ID>`。两处各自独立。

- 若账本已经自行结算，直接重查额度。若只因缺少用量而暂停，可等受影响的 UTC 周期结束后人工启动。
- 若服务商确认待结算请求没有计费，仅移除该记录中的 `pending` 字段。若服务商确认有费用，先将遗漏的用量加到 `promptTokens`、`completionTokens`，将漏记费用补到记录日期所属且仍适用的 `today`、`month` 中。同一笔不能重复添加。手动修正金额时移除对应的 `todayUnits` 或 `monthUnits` 字段，下次保存会按修正后的金额重建定点值。
- 确认对应周期的所有调用均已核对后，才可清除 `pending` 或把该周期的 `dayUnknown`、`monthUnknown` 改回 `false`。不要删除整个账本。跨 UTC 周期、无法确认归属或原文件损坏时请保持停机，先恢复可信备份并与服务商对账。
- 重新启动后核对剩余额度和状态。若写入错误仍然出现，请检查磁盘空间、目录权限和浏览器存储配额。

## 常见问题

**npm 装不上 / 报 remote 包或 postinstall 被拦**
本机/部分企业环境会禁 remote 类型包与安装脚本。先统一 registry：

```bash
npm config set registry https://registry.npmmirror.com
```

**`doctor` 说 provider 不可达**
先确认 VPS/NAS 出网与 DNS；国内环境优先 DeepSeek/Kimi/OpenRouter 等实测可达服务商。

**WS 一直 offline**
公司代理/防火墙可能拦截 WebSocket 升级；家里网络正常而公司异常时，优先怀疑 TLS
中间人或 407 认证。`doctor` 会对 `serverUrl` 做 WS 可达性实测。

**`status` 里 `deviceId` 是 `null` 或 `设备链路：未配对`**
`deviceId` 为 null 只可能出现在 boot 完成前；boot 后应由 `device.json` 派生。若链路长期
`error/replaced/closed`，先看 `journalctl`；令牌被轮换/墓碑化后无法自愈的恢复方式：
停 daemon → 删除数据目录的 `device.json` → 重启 → `saigai-bot pair` 重新配对。

**容器里数据没了**
检查 `./data` 是否真的挂到持久路径、uid 1000 是否可写；不要用容器临时层。

**容器异常停止后一直重启（锁被占）**
容器重建后 PID 命名空间从头开始，旧锁里的 PID 可能又被新进程复用，daemon 会把
上一次的锁误判成「仍有人持有」，`run` 退 3，`restart: unless-stopped` 于是每 5 秒
重试一次。确认没有 daemon 在跑后清掉锁再起：

```bash
docker compose stop
rm -f data/saigai-bot.lock
docker compose up -d
```

这是 P1 单实例锁在容器 PID 复用下的已知边界；正常 `docker compose stop`（SIGTERM）
会走完整关停并释放锁，只有断电/强杀才需要手动清。

## 发布 npm 包与镜像（人工步骤，本仓库不自动执行）

前置条件：

1. **先选许可证**。仓库目前没有 `LICENSE` 文件，包元数据写的是 `UNLICENSED`；
   要公开发布请先决定许可证并补文件/改字段。
2. `npm login`（本机当前未登录）。
3. 版本号：先改 `packages/bot-core/package.json` 与 `packages/bot-daemon/package.json`
   的 `version`，daemon 对 core 的依赖范围同步更新。

当前核心库和常驻端均为 0.6.0。常驻端要求核心库 `^0.6.0`。先执行 `npm run test:packages`，它会在隔离目录安装实际打包产物，验证自动恢复配置及常驻端、RPC 和用量核对模块。

发布顺序（**core 必须先于 daemon**）：

```bash
npm publish --workspace kuoluosaigai-bot-core
npm publish --workspace kuoluosaigai-bot-daemon
```

镜像发布：`docker buildx build --platform linux/amd64,linux/arm64 ... --push`（见上方 NAS 段）。
发布前可用 `npm pack --dry-run --json` 核对两个包的 tarball 内容。

## 未实测声明（如实记录）

- 本机**没有安装 Docker**：Dockerfile 与 compose 未在本机实际 build/up 过；静态契约有测试，
  真实验证需要在有 Docker 的机器上走一遍 NAS 段。
- `systemd-analyze verify` 未在写 unit 的机器上运行（见 deploy/README 的同类声明）。
- `npm publish` **未执行**（未登录、许可证未定）。
- PVE VM 上 24h 常驻验收（内存、静默窗、status 一致性）仍是人工动作。
