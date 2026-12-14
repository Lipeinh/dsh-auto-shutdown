# dsh-auto-shutdown

对话任务结束时自动关机，并且这件事在界面上是可见、可选的：输入框下方有一个关机开关，
发送对话前勾上，这一轮任务结束时倒计时关机。

![输入框下方的关机开关](docs/preview.svg)

## 功能

- **可视化开关**：输入框下方的胶囊按钮，显示「关机 / 本轮后关机 / 关机倒计时 42s」三种状态。
- **发送前自由选择**：勾选绑定到当前会话，一轮结束自动落闸，不会悄悄影响下一轮。
- **缓冲与撤销**：`shutdown /s /t <秒>` 下发，面板上可直接「取消关机」（`shutdown /a`）。
- **排队安全**：默认只在会话真的空下来时关机；排队中的消息会先跑完。
- **结局可选**：`completed` / `aborted` / `error` / `blocked` / `max-tokens` 任意组合触发。

## 安装

### 方式一：从 GitHub 直接装（推荐）

```sh
dsh plugin install github:Lipeinh/dsh-auto-shutdown
```

### 方式二：克隆后装本地目录

```sh
git clone https://github.com/Lipeinh/dsh-auto-shutdown.git
dsh plugin install ./dsh-auto-shutdown
```

### 方式三：图形界面

GUI 里打开 **插件（Plugins）→ 添加插件**，填写

```
github:Lipeinh/dsh-auto-shutdown
```

或本地目录的绝对路径。

安装后插件行默认是**启用**状态，立即生效，跨重启保留。

包本身没有依赖、也没有构建步骤，所以不需要 pnpm；安装时如果出现 peer dependency 的
警告可以忽略。

## 使用

1. 打开任意会话，输入框下方出现「关机」胶囊。
2. 点胶囊打开面板，打开「本轮结束后关机」开关——这就是“发送前自由选择是否关机”。
3. 正常发送对话。这一轮任务结束（会话日志的 `turn/end`）后，胶囊变成倒计时。
4. 需要中止就点「取消关机」，或按面板里的按钮改缓冲时长（30 秒 / 1 分钟 / 3 分钟 / 5 分钟）。

面板里的「上次」会显示上一次的结果：倒计时中 / 已执行 / 已取消 / 命令失败。

## 一次只挡一轮

勾选是一句承诺：`turn/end` 触发一次关机后自动落闸。下一轮要重新勾选——这样忘了关开关，
也不会第二天开机又被关掉。

## 退出

在 **插件** 页停用本插件，或 `dsh plugin remove dsh-auto-shutdown`。

插件只在运行期间执行关机命令；停用后不会留下任何后台进程，也不会改系统电源计划。
如果此时有一个倒计时还没走完，先点「取消关机」再停用。

## 配置

插件在 `cordis.patch.yml` 里以 `auto-shutdown` 行声明。想在 profile 里覆盖时，注意
`config` 是**整体替换**而不是深合并，要把想保留的字段一并写全：

```yaml
- id: auto-shutdown
  name: 'dsh-auto-shutdown'
  config:
    enabled: true            # false = 只倒计时、不真关机，适合先试
    command: 'shutdown /s /t {seconds} /c "DSH 对话任务已完成，即将关机"'
    cancelCommand: 'shutdown /a'
    delaySeconds: 60         # 5–3600
    on: [completed]          # completed / aborted / error / blocked / max-tokens
    requireIdle: true        # 只在该会话真的空下来时关机
    remember: true           # 开关状态按会话 id 存在 DSH 数据目录
```

## 兼容性

- 宿主半使用 `ctx.on('session/event')` 监听 `turn/end`，用 `ctx.connection.fetch` 注册
  `/api/dsh-auto-shutdown/*` 路由；浏览器半是手写的 `__ModuleLoader__` 工厂，注册到
  `conversation.composer.dock`。
- 不依赖任何 Harness Client 包，不写组件之外的 DOM（浮层挂在 `document.body` 上），
  样式只用 `--dsw-alias-*` 主题 token，中英双语。
- 默认命令是 Windows 的 `shutdown`；其他平台把 `command` / `cancelCommand` 换成对应命令即可
  （例如 macOS/Linux 的 `osascript -e 'tell app "System Events" to shut down'`）。

## 开发

```sh
node test/host-logic.test.mjs
```

覆盖配置校验、开关单轮有效期、排队阻塞、结局筛选、`whenIdle` 卡死时放弃、失败上报等 12 项。

## 许可

MIT
