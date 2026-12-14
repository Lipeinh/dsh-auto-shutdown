# Changelog

本项目的版本变更记录。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循[语义化版本](https://semver.org/lang/zh-CN/)。

## [0.1.0] - 2026-12-14

### 新增

- **对话任务结束时自动关机**：宿主半监听会话日志的 `turn/end`，按缓冲秒数执行关机命令
  （默认 `shutdown /s /t {seconds} /c "DSH 对话任务已完成，即将关机"`）。
- **输入框下方的可视化开关**：浏览器半注册进 `conversation.composer.dock`，胶囊显示
  「关机 / 本轮后关机 / 关机倒计时 Ns」三种状态。
- **发送前自由选择**：开关绑定当前会话，触发一次后自动落闸（一次承诺只管一轮）。
- **缓冲与撤销**：`shutdown /s /t <秒>` 下发，面板上「取消关机」执行 `shutdown /a`。
- **排队安全**：`requireIdle` 默认开，用 `Agent.whenIdle()` 等整条链子静下来再关机。
- **结局过滤**：`on` 支持 `completed` / `aborted` / `error` / `blocked` / `max-tokens`。
- **界面同步**：每 3 秒与宿主对一次状态，回合结束自动落闸可见；面板浮在胶囊上方，
  支持 `Esc` / 点外部收起。
- **回归测试** `test/host-logic.test.mjs`：12 项断言，自包含，无需已安装的 DSH。

### 说明

- 关机由宿主进程在自己权限下执行；被系统策略禁止时，面板会显示命令失败的原因。
- 默认命令是 Windows 的 `shutdown`；其他平台把 `command` / `cancelCommand` 换掉即可。
