<p align="center"><img src="docs/images/logo.png" width="96" alt="Bot Radar logo: a green radar sweep on a dark rounded square"></p>

# Bot Radar for Orca · Bot 雷达

**[中文](#中文)** · **[English](#english)**

<p>
<img src="docs/images/panel-zh.png" width="360" alt="Bot 雷达面板：每个 bot 一张卡片，列出各个对话的状态，下面有一张待回答的问题卡片">
<img src="docs/images/panel-en.png" width="360" alt="The Bot Radar panel: one card per bot listing its chats and their states, with a question card waiting for an answer">
</p>

<sub>截图用的是虚构的示例数据。Screenshots use made-up demo data.</sub>

---

## 中文

**Bot 雷达**是 [Orca](https://github.com/stablyai/orca) 右侧栏的一个面板，列出所有 bot 及其对话，显示每个对话的状态。bot 派出的 worker 不单独列出。

- bot 问你的问题会显示在对应的对话下面，可以直接选一个答案或者自己写。
- 点一行打开那个对话。bot 和对话可以拖动排序，也可以收起。
- 每 5 秒刷新一次。Orca 用中文时面板显示中文，否则显示英文。

### 安装

```sh
orca plugin dev load /path/to/bot-board
```

需要 Orca 1.4.274 或更高版本。

### 开发

```sh
orca plugin dev reload
orca plugin test .
```

---

## English

**Bot Radar** is a panel in [Orca](https://github.com/stablyai/orca)'s right sidebar. It lists all bots and their chats, and shows the state of each chat. Workers a bot starts are not listed separately.

- Questions a bot asks you appear under that chat. Pick an answer or write your own.
- Click a row to open the chat. Drag bots and chats to reorder them, or collapse them.
- Refreshes every 5 seconds. The panel is in Chinese when Orca is, and in English otherwise.

### Install

```sh
orca plugin dev load /path/to/bot-board
```

Requires Orca 1.4.274 or later.

### Development

```sh
orca plugin dev reload
orca plugin test .
```
