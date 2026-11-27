# CodexHost Prompt 增强

直接在 CodexHost 聊天框里改写草稿。保留链接和 Skill 引用，还能用同一批样例试跑不同的增强模板，再把合适的模板带回聊天。

支持 CodexHost Desktop 与 Web。 [下载插件 ZIP](https://github.com/ai-dachui/codexhost-prompt-enhancer/releases/latest) · [安装与使用](#安装与使用)

## 能做什么

- **原位增强、一键撤销。** 在输入框里改写未发送的草稿，保留链接和 Skill 引用。写回后可查看前后对照或恢复原稿。生成中再点一次即可取消，迟到的结果也不会覆盖草稿。
- **按需参考近期对话。** 点时钟图标，最多参考当前会话的 8 条已加载消息。开启历史预览后，可以逐条排除再运行。
- **当次切换模板。** 内置轻改、结构化表达、日常沟通和开发任务。聊天框里的菜单只切换本次使用的模板。
- **编辑增强 Prompt，预览实际请求。** 系统指令和用户模板都可编辑，支持放入草稿和历史变量。未保存的编辑也可以直接试跑。
- **单条看效果，批量比模板。** 单条试跑能对照原稿和增强稿，还能让同一模型分别回答两份 Prompt。批量试跑覆盖选中的「样例 × 模板」，中途停止会保留已完成的结果。
- **用自己的模型。** 支持 Chat Completions 兼容服务，能测试连接，并在支持时设置思考强度。

## 界面截图

### 聊天框内增强

增强稿直接写回输入框。点「看前后」核对，点「恢复原文」撤销。

![桌面布局演示中的 Prompt 增强按钮、写回的草稿和恢复原文按钮](docs/images/composer.png)

*桌面布局演示，运行插件挂件并使用示例草稿。*

### 编辑模板与批量试跑

左侧编辑增强指令，右侧选择样例与模板。完成后展开对应结果查看前后对照。

![CodexHost 插件设置页中的开发任务模板、批量试跑和展开的前后对照](docs/images/batch-trials.png)

*CodexHost Web 设置页实截，使用内置样例和模拟模型。*

## 安装与使用

1. 从 [GitHub Releases](https://github.com/ai-dachui/codexhost-prompt-enhancer/releases) 下载插件 ZIP。Desktop 打开「设置 → 插件 → 导入插件」，Web 打开「插件 → 插件中心 → 导入插件」。选择 ZIP 并启用。
2. 打开插件设置，填写 Chat Completions 兼容地址、模型 ID 和服务要求的 Key。可先点「测试模型」，再保存配置。示例地址为 `https://api.example.com/v1`，也可使用本机回环地址。
3. 在聊天框输入草稿，点「Prompt 增强」。历史按钮可选择同一会话内已加载的消息，右侧菜单只改变本次模板。点击「撤销」可恢复原草稿。
4. 设置页可编辑系统指令和用户模板。用户模板需要一个 `{{draft}}`，可选一个 `{{history}}`。试跑选择「正在编辑」即可测试未保存的指令，预览可核对发给模型的请求。

## 数据和模型

- 插件在用户发起操作时调用其配置的模型。开启历史后最多带上最近 8 条符合条件的消息，可逐条排除。预览模式由插件设置控制。
- Key 由本机 Host 后端读取并加入请求鉴权。模型服务由使用者选择，调用费用和数据处理规则随服务而异。
- 批量按样例和模板组合串行试跑。思考强度根据已知的兼容模型能力显示。

## 开发与打包

运行 `node --test test/*.test.mjs`，然后运行 `python test/package-release.py`，输出 ZIP 位于 `dist/`。ZIP 根目录包含 `manifest.json`，构建脚本同时核对包内容与源码。

[CodexHost 扩展开发规范](https://github.com/BytePioneer-AI/codex-host/blob/main/.agents/skills/codexhost-add-desktop-extension/SKILL.md) · [CodexHost 插件市场](https://github.com/BytePioneer-AI/codexhost-extensions-registry)

## 许可证

MIT。见 [LICENSE](LICENSE)。
