# Prompt++

在 CodexHost 里改写聊天草稿、试跑模板、复用提示词，并用小地图定位长对话中的消息。

[如果好用，欢迎在 GitHub 点个 Star](https://github.com/ai-dachui/codexhost-prompt-enhancer)。

## 功能

- **桌面聊天工具**支持搜索、收藏和插入提示词，使用小地图、书签和 Token 估算。支持发送键旁的增强入口和两种右侧布局。
- **改写与恢复**使用上次选定的模板，可选参考当前聊天。成功提示默认收起，可从聊天工具恢复原文。
- **模板试跑**支持编辑系统指令和草稿模板，发送前检查请求，对样例进行单条或批量试跑，并比较改写前后的回答。
- **模型连接**支持 OpenAI 兼容 Chat Completions 和 Claude Messages，可拉取或手填模型 ID。由配置的模型服务处理增强请求。
- **改写记录**按需启用，在本机保留最近 100 条草稿与结果，也可一键清空。可查看模型、耗时、Token 和支持的费用数据。

[查看版本记录](CHANGELOG.md)

## 界面

![模板试跑与改写结果](docs/images/prompt-plus-trials.png)

![桌面聊天工具](docs/images/prompt-plus-tools.png)

## 安装与配置

1. 从 [GitHub Releases](https://github.com/ai-dachui/codexhost-prompt-enhancer/releases) 下载对应版本的 ZIP。
2. 在 CodexHost Desktop 打开「设置 → 插件」，在 Web 打开「插件 → 插件中心」，导入 ZIP 并启用。
3. 打开插件页的「模型连接」，填写接口地址和模型，点击「测试模型」并保存。
4. 桌面端可从聊天工具管理提示词和导航。Web 端可使用独立插件页和聊天增强挂件。

改写记录默认关闭。开启后，插件在本机保留原稿与结果。模型请求包含草稿和用户启用的当前聊天历史，具体内容可在试跑或桌面增强选项中预览。

## 构建与测试

需要 Node.js 22 或更新版本，以及 Python 3。

```powershell
node --test test/*.test.mjs
python test/package-release.py
```

浏览器集成测试需要 Python Playwright 和 Microsoft Edge。

作者 dachui · MIT
