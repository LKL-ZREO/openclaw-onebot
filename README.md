<div align="center">

# openclaw-onebot

[OpenClaw](https://openclaw.ai) 的 **OneBot v11 协议**渠道插件，让 AI 助手接入 QQ（支持 Lagrange.Core、NapCat、go-cqhttp）。

[![npm version](https://img.shields.io/npm/v/@lkl-zero/openclaw-onebot?style=flat-square)](https://www.npmjs.com/package/@lkl-zero/openclaw-onebot)
[![GitHub stars](https://img.shields.io/github/stars/LKL-ZREO/openclaw-onebot?style=flat-square)](https://github.com/LKL-ZREO/openclaw-onebot)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22-brightgreen?style=flat-square)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.4-blue?style=flat-square)](https://www.typescriptlang.org/)

</div>

---

## 特性

- ✅ **私聊 & 群聊**：私聊全回复，群聊支持 @ 触发和关键词触发
- 🖼️ **入站图片 OCR**（v1.3.0 新增）：非 vision 模型也能"看懂"图片，自动调用 vision LLM 提取图中文字
- 📝 **长消息智能处理**：超过阈值自动转图片（OG Image）或合并转发，不刷屏
- 👋 **新成员入群欢迎**：支持模板消息和自定义脚本（含图片生成）
- 🔒 **黑白名单系统**：精细控制谁能触发 AI
- 🔄 **多账号支持**：一个插件管理多个 QQ 号
- 📎 **文件 & 图片收发**：支持群文件上传、图片发送
- ⚡ **准流式发送**：边生成边聚合，接近实时体验

## 安装

```bash
openclaw plugins install @lkl-zero/openclaw-onebot
```

## 快速开始

### 1. 安装 OneBot 服务端

推荐使用 [NapCat](https://napneko.github.io/)（LLOneBot 的继任者），也支持 [Lagrange.Core](https://github.com/LSTM-Kirigaya/Lagrange.Core) 和 go-cqhttp。

### 2. 配置连接

```bash
openclaw onebot setup
```

交互式向导会引导你完成：
- 连接类型（正向/反向 WebSocket）
- 主机地址 & 端口
- 长消息处理模式
- 黑白名单

### 3. 配置图片 OCR（可选，推荐）

```bash
openclaw onebot setup-image-ocr
```

自动发现你已配置的 vision LLM，选择模型后一键启用。详见 [图片 OCR](#入站图片-ocr-v130-新增)。

### 4. 重启 Gateway

```bash
openclaw gateway restart
```

### 5. 测试

在 QQ 群聊中 @ 你的机器人，或私聊发消息，AI 即可回复。

## 连接类型

| 类型 | 说明 |
|------|------|
| `forward-websocket` | 插件主动连接 OneBot（正向 WS/WSS） |
| `backward-websocket` | 插件作为服务端，OneBot 连接过来 |

支持 `ws://` 和 `wss://`（WebSocket Secure）。也可通过环境变量配置：

| 变量 | 说明 |
|------|------|
| `ONEBOT_WS_TYPE` | `forward-websocket` / `backward-websocket` |
| `ONEBOT_WS_HOST` | 主机地址 |
| `ONEBOT_WS_PORT` | 端口 |
| `ONEBOT_WS_ACCESS_TOKEN` | 访问令牌 |

## 入站图片 OCR（v1.3.0 新增）

当主模型不支持 vision（图片理解）时，插件可在消息到达 AI 之前，调用独立的 vision LLM 提取图片中的文字，使纯文本模型也能"看懂"图片。

### 原理

```
用户发图 → OneBot 下载图片 → Vision LLM 提取文字 → 注入到消息正文 → AI 主模型回复
```

QQ 中的表情/贴图（< 10KB）会自动过滤，不消耗 API 调用。

### 配置

```bash
openclaw onebot setup-image-ocr
```

或手动在 `openclaw.json` 中配置：

```json
{
  "channels": {
    "onebot": {
      "imageOcr": {
        "enabled": true,
        "provider": "kimi",
        "model": "moonshot-v1-8k-vision-preview",
        "maxChars": 500,
        "minImageBytes": 10240
      }
    }
  }
}
```

| 配置项 | 默认值 | 说明 |
|--------|--------|------|
| `enabled` | `false` | 是否启用 |
| `provider` | 自动 | vision provider key（`kimi`、`openai`、`anthropic` 等） |
| `model` | 自动 | 模型 ID，不填则自动选择 |
| `maxChars` | `500` | 图片描述文字上限 |
| `minImageBytes` | `10240` | 小于此值的图片视为表情，跳过 OCR |
| `prompt` | 内置 | 自定义 OCR prompt |

### AI 看到的格式

```
[图片描述: 图片中的文字内容...]
[引用图片描述: 被引用图片中的文字...]
用户原始消息文本
```

> **注意**：这些标记只在 AI 的上下文中出现，QQ 用户看不到。如果 OpenClaw 的 `tools.media` 管线已正常工作，优先使用 `tools.media`；图片 OCR 适合作为降级兜底。

## 触发方式

### @ 触发（默认）

群聊中 @ 机器人即可触发回复。

### 关键词触发

无需 @，消息包含指定关键词即可：

```json
{
  "channels": {
    "onebot": {
      "requireMention": false,
      "triggerKeywords": ["AI", "助手", "帮我"],
      "triggerMode": "contains"
    }
  }
}
```

| 配置项 | 说明 |
|--------|------|
| `triggerKeywords` | 关键词列表 |
| `triggerMode` | `prefix`（前缀匹配）/ `contains`（包含匹配） |

## 长消息处理

单次回复超过阈值（默认 300 字）时的处理模式：

| 模式 | 说明 |
|------|------|
| `normal` | 准流式分段发送，按时间窗口或长度聚合 |
| `og_image` | 将 Markdown 渲染为图片发送（需安装 `satori` 和 `sharp`） |
| `forward` | 合并转发（QQ 聊天记录样式） |

```json
{
  "channels": {
    "onebot": {
      "longMessageMode": "og_image",
      "longMessageThreshold": 300,
      "ogImageRenderTheme": "dust"
    }
  }
}
```

OG 图片渲染主题：`default`（白底黑字）、`dust`（暖色旧纸质感）、`custom`（自定义 CSS）。

## 黑白名单

```json
{
  "channels": {
    "onebot": {
      "whitelistUserIds": [1193466151],
      "blacklistUserIds": [123456789]
    }
  }
}
```

白名单非空时，仅名单内用户可触发。黑名单用户永远无法触发。白名单优先级高于黑名单。

## 新成员入群欢迎

```json
{
  "channels": {
    "onebot": {
      "groupIncrease": {
        "enabled": true,
        "message": "欢迎 {name} 加入 {groupName}！"
      }
    }
  }
}
```

支持占位符 `{name}`、`{userId}`、`{groupName}`、`{groupId}`、`{avatarUrl}`，以及自定义脚本生成欢迎图片。

详见 [receive.md](skills/onebot-ops/receive.md#新成员入群欢迎)。

## 主动发送消息

```bash
# 发送文本
openclaw message send --channel onebot --target user:123456789 --message "你好"

# 发送图片
openclaw message send --channel onebot --target group:987654321 --media "file:///path/to/image.png"

# 上传群文件
openclaw onebot upload-file --target group:987654321 --file ./doc.pdf --name "文档.pdf"
```

`--target` 格式：`user:QQ号` 或 `group:群号`。

## CLI 命令

| 命令 | 说明 |
|------|------|
| `openclaw onebot setup` | 交互式配置 OneBot 连接 |
| `openclaw onebot setup-image-ocr` | 交互式配置图片 OCR |
| `openclaw onebot get-group-msg-history --group-id <群号>` | 获取群历史消息 |
| `openclaw onebot search-group-member --group-id <群号> --name <名字>` | 按名字模糊搜索群成员 |
| `openclaw onebot upload-file --target group:<群号> --file <路径> --name <文件名>` | 上传文件 |

## 环境变量

| 变量 | 说明 |
|------|------|
| `ONEBOT_WS_TYPE` | `forward-websocket` / `backward-websocket` |
| `ONEBOT_WS_HOST` | 主机地址 |
| `ONEBOT_WS_PORT` | 端口 |
| `ONEBOT_WS_ACCESS_TOKEN` | 访问令牌 |
| `ONEBOT_WS_PATH` | WS 路径（默认 `/onebot/v11/ws`） |

## 文档

- [消息接收规则](skills/onebot-ops/receive.md)
- [发送消息](skills/onebot-ops/send.md)
- [配置说明](skills/onebot-ops/config.md)
- [Agent 工具与 CLI](skills/onebot-ops/agent-tools.md)

## 参考

- [OneBot 11 协议](https://github.com/botuniverse/onebot-11)
- [NapCat](https://napneko.github.io/)
- [Lagrange.Core](https://github.com/LSTM-Kirigaya/Lagrange.Core)

## License

MIT © [LSTM-Kirigaya](https://github.com/LSTM-Kirigaya)（原作者）

本项目 Fork 自 [LSTM-Kirigaya/openclaw-onebot](https://github.com/LSTM-Kirigaya/openclaw-onebot)，当前由 [LKL-ZREO](https://github.com/LKL-ZREO) 维护。

v1.3.0 新增：入站图片 OCR、多 provider vision API 支持、交互式配置向导。
