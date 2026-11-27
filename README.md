# CodexHost Prompt 增强

在 CodexHost 的聊天框里改写未发送的草稿。可以切换增强模板、选择是否参考近期消息、查看改写前后并撤销写回。设置页支持单条试跑、回答对照和可停止的批量试跑。

## 安装与使用

1. 从 [GitHub Releases](https://github.com/ai-dachui/codexhost-prompt-enhancer/releases) 下载插件 ZIP。Desktop 打开「设置 → 插件 → 导入插件」，Web 打开「插件 → 插件中心 → 导入插件」。选择 ZIP 并启用。
2. 打开插件设置，填写 Chat Completions 兼容地址、模型 ID 和服务要求的 Key。可先点「测试模型」，再保存配置。示例地址为 `https://api.example.com/v1`，也可使用本机回环地址。
3. 在聊天框输入草稿，点「Prompt 增强」。历史按钮可选择同一会话内已加载的消息，右侧菜单只改变本次模板。点击「撤销」可恢复原草稿。
4. 设置页可编辑系统指令和用户模板。用户模板需要一个 `{{draft}}`，可选一个 `{{history}}`。试跑选择「正在编辑」即可测试未保存的指令，预览可核对发给模型的请求。

## 数据和模型

- 插件在用户发起操作时调用其配置的模型。开启历史后最多带上最近 8 条符合条件的消息，可逐条排除。预览模式由插件设置控制。
- Key 由本机 Host 后端读取并加入请求鉴权。模型服务由使用者选择，调用费用和数据处理规则随服务而异。
- 批量按样例和模板组合串行试跑，停止后保留已完成结果。思考强度根据已知的兼容模型能力显示。

## 开发与打包

运行 `node --test test/*.test.mjs`，然后运行 `python test/package-release.py`，输出 ZIP 位于 `dist/`。ZIP 根目录包含 `manifest.json`，构建脚本同时核对包内容与源码。

[CodexHost 扩展开发规范](https://github.com/BytePioneer-AI/codex-host/blob/main/.agents/skills/codexhost-add-desktop-extension/SKILL.md) · [CodexHost 插件市场](https://github.com/BytePioneer-AI/codexhost-extensions-registry)

## 许可证

MIT。见 [LICENSE](LICENSE)。
