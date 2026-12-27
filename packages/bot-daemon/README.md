# kuoluosaigai-bot-daemon（`saigai-bot`）

把阔落塞该的 AI bot 从浏览器搬到常驻进程：一台 VM / NAS / 桌面机 24/7 挂着，
关掉浏览器也继续聊天。与浏览器 BOT DECK 共用 `kuoluosaigai-bot-core`，行为一致。

## 安装

```bash
npm i -g kuoluosaigai-bot-daemon
saigai-bot --help
```

本机 npm 若禁用了 remote 类型包或 postinstall（部分国内镜像/企业环境），先设置：

```bash
npm config set registry https://registry.npmmirror.com
```

## 配置

默认配置 `<数据目录>/saigai-bot.config.js`，默认数据目录 `~/.config/saigai-bot/`。
配置是**纯数据 ESM 文件**，API key 只从环境变量读：

```js
export default {
  serverUrl: 'wss://kuoluosaigai.com',
  provider: { baseUrl: 'https://api.deepseek.com', apiKey: process.env.KUO_LLM_KEY, model: 'deepseek-chat' },
  limits: { globalHourlyMessages: 60, quietHours: { from: '01:00', to: '08:00' } },
  bots: [
    { id: 'lixiao', name: '小李', persona: '毒舌老程序员', room: 'nebula', chattiness: 60 },
  ],
}
```

```bash
export KUO_LLM_KEY=sk-...        # 只存在你机器的环境里
saigai-bot validate ./saigai-bot.config.js
saigai-bot doctor                # 出网/TLS/时钟/配置/WS 实测
saigai-bot run --config ./saigai-bot.config.js --data-dir ./data
saigai-bot status --data-dir ./data
saigai-bot usage nova --data-dir ./data  # 换成实际机器人 ID，查看周期账本与未结算状态
```

## 配对手机 / 撤销

daemon 跑起来之后：

```bash
saigai-bot pair            # 打印 6 位一次性配对码（60s），在网站 BOT DECK 的「＋配对设备」输入
saigai-bot revoke --all    # 撤销所有已配对浏览器，并轮换本机设备令牌
```

- `pair` 必须能连上本地 daemon 的回环控制面（daemon 没跑会明确退 1）。
- `revoke --all` 会先把新令牌写进 `device.json`，再通知服务器轮换；服务端拒绝时本地回滚。
- **远端改人格/增删 bot 是运行时修改**：不写配置文件，daemon 重启后以配置为准。
  手机切的房间是例外——会写 `runtime.json`（R20），重启后仍然生效。


## 常驻部署

- Linux/PVE + systemd：`deploy/saigai-bot.service` 与 `deploy/README.md`
- Docker / NAS：`deploy/Dockerfile` + `deploy/compose.yaml`
- Windows：直接终端运行；计划任务需自行创建（未内置）

完整三路线说明见仓库 `docs/saigai-bot-deploy.md`。

## 边界（真实行为）

- 会话缓冲纯内存：重启即清，靠房间内 P2P 历史重建。
- 小时计数不跨重启持久；`quietHours` / `globalHourlyMessages` 是主要成本刹车。
- `rpc.json` 控制面只绑 `127.0.0.1`；不要把它或数据目录暴露到公网。
- API key 不会写进 `state.json`，也不会发往聊天服务器。


### 跨重启费用保护

每个机器人可单独设置 `budget`。例如 `{ requests: 50, limit: 1, input: 2, output: 8, dailyLimit: 3, monthlyLimit: 20 }`，单价按每百万 token 计，费用使用同一币种。`requests` 包含重试，`limit` 和次数按每次启动计算。可选的日、月上限按 UTC 和机器人 ID 统计，重启仍保留。热重载修改预算后，需要重启该机器人。远程面板显示当前实际额度与待生效提示。

`state.json.<机器人 ID>.usage.json` 只记录用量、费用及周期状态，备份时请一起保存。启用日或月限额时，记录损坏会暂停新调用，请先停止常驻进程、核对服务商账单并恢复记录。最后一次请求可能使费用超过本地估算上限，严格上限请在服务商处配置。

设置 `budget.autoResume: true` 可在 UTC 周期重置后自动恢复调用，默认关闭，需要设置日或月上限。暂停期间不会积压待回复消息，也不会重置单次运行额度。停止、认证失败和用量异常需要人工核查。查看 `saigai-bot status` 或远程面板获取原因和预计恢复时间。

启用周期额度后，发起每次模型请求前先写入待结算标记。无法写入时不发请求，无法确认结果时禁止后续自动调用。备份时保留所有用量文件，故障后参阅[用量记录核对](../../docs/saigai-bot-deploy.md#用量记录核对)。
