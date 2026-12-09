<div align="center">

<img src="icon128.png" width="76" height="76" alt="LeafMoor 图标">

# LeafMoor

**让灵感靠岸。** 面向 Chrome 与 Edge 的开源本地网页收藏扩展。

按项目与分组整理网页，在侧栏边看边切，把整窗标签存成标签包；本地存储、无需注册，**已读网页默认长期保留，AI 整理按需开启**。

<p align="center">
  <a href="https://github.com/KONOK-A/LeafMoor/releases/latest"><img src="https://img.shields.io/github/v/release/KONOK-A/LeafMoor?label=Release&color=c45b2c" alt="Release" height="20"></a>
  <a href="#安装"><img src="https://img.shields.io/badge/Chrome%20%2F%20Edge-Chromium%20121%2B-5a7d6c" alt="Chrome / Edge (Chromium 121+)" height="20"></a>
  <a href="manifest.json"><img src="https://img.shields.io/badge/Manifest-V3-6b7c85" alt="Manifest V3" height="20"></a>
  <a href="#安装"><img src="https://img.shields.io/badge/UI-%E4%B8%AD%E6%96%87%20%2F%20English-8a7968" alt="UI: 中文 / English" height="20"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-4f6f78" alt="License: MIT" height="20"></a>
</p>

[**下载 2.1.0 安装包**](https://github.com/KONOK-A/LeafMoor/releases/download/v2.1.0/LeafMoor-2.1.0.zip) · [安装方法](#安装) · [使用指南](docs/guide.md) · [版本记录](CHANGELOG.md)

</div>

<p align="center">
  <img src="docs/leafmoor-overview.webp" alt="LeafMoor 实际界面：左侧为按项目分组的完整收藏库，右侧为浏览网页时可随时打开的浏览器侧栏。图中使用示例收藏。" width="100%">
</p>
<p align="center"><sub>左：按项目分组的完整收藏库（Warm Paper 主题） · 右：随页面打开的浏览器侧栏</sub></p>

---

## 核心特性

- **侧栏快切 + 完整收藏库** — 浏览时在侧栏随手收藏、切项目、单击打开网页；完整收藏库提供分组目录、详情预览（单击看详情、双击打开网页）和批量操作，并内置浅色、深色与跟随系统的 Warm Paper 昼夜风景主题。
- **项目与分组管理** — 采用「分组 → 项目 → 网页」的清晰层级，支持折叠、搜索、置顶、拖拽排序与归档；在侧栏和弹窗中共用同一套项目选择器，支持按项目名或分组名检索，也保留最近使用的项目。
- **整窗标签包与续读体验** — 一键把当前窗口的一组网页存为「标签包」，按原顺序整组恢复或按需单开；支持地址栏输入 `lo` 搜索收藏、恢复上次滚动阅读位置、「正在读」随标签页状态联动，以及 `Alt+2` 本机正文翻译。
- **免 AI 的多站点资料刷新** — 针对普通网页、GitHub、X / Twitter、B 站和 YouTube 优化标题、简介与封面提取；支持单篇或批量刷新旧收藏，默认不调用模型，保留手写内容与自定义封面。
- **按需开启的 AI 整理（BYOK）** — 连接你自己的模型服务（DeepSeek、百炼、Kimi、OpenAI、Gemini、OpenRouter、Ollama 或任意 Chat Completions 兼容接口），拟标题、写摘要、建议归属，可选配视觉模型识图，或基于 B 站 / YouTube 字幕生成带时间点的视频要点；默认保护手写内容并支持撤销。
- **本地优先、无账号绑定** — 所有收藏保存在当前浏览器中，已读默认一直保留（可按需开启定期清理）；支持 v6 JSON 备份导入导出（兼容 v1–v5）。

---

## 快速上手

以学习剪辑为例：你想长期收集教程与素材网站，又想把今天用来对比软件的十几个标签页留到明天再看。

| 场景 | 操作方式 |
| --- | --- |
| **随手收藏当前页** | 按 `Alt+1`、使用网页右键菜单，或点侧栏的「收藏」；没想好归类可先留在「等待整理」 |
| **按项目与分组整理** | 在完整收藏库新建项目与分组；在侧栏点「已收藏」旁的箭头即可快速归类 |
| **收起一整窗标签页** | 想逐篇收藏，按 `Alt+Shift+1`；想保留整组顺序，右键选择「打包本窗口标签页」 |
| **快速找回并接着读** | 在地址栏输入 `lo` + 空格 + 关键词，或在收藏库按 `Ctrl+K` / `⌘K` 搜索；重开网页可回到上次滚动位置 |
| **翻译正文或恢复原文** | 在网页上按 `Alt+2`（需浏览器支持本机翻译） |

> [!TIP]
> 在**完整收藏库**里，单击卡片查看详情、双击打开网页，或直接点卡片右上角的 **「↗」** 一键直达；在**浏览器侧栏**里，单击即可直接打开网页。按住 `Ctrl` / `⌘` 点击可在新标签页打开。

---

## 刷新旧收藏与可选 AI 整理

### 不开 AI 也能整理旧收藏

如果旧收藏存在标题含糊、简介混入播放量或封面缺失等问题，可以在侧栏或收藏库右键选择 **「刷新网页资料」**（收藏库多选后支持批量刷新）：

- 重新抓取网页标题、简介、封面与可用正文材料，**默认不请求模型**。
- 自动保留你的手写内容、自定义封面、已采用文案与阅读位置。
- 对 GitHub 仓库/Issue/PR、X 帖子详情页、B 站分 P 与 YouTube 视频有针对性提取，失败项可单独重试，修改后支持撤销。

### 连接自己的模型（可选）

不配置模型也可以完整使用收藏、分组、搜索、标签包、刷新和备份功能。需要 AI 辅助时，可在 **「设置 → AI 助手」** 中接入自己的模型服务：

- **多种使用入口**：卡片星光按钮快速整理、编辑页生成 AI 草稿后分别采用、右键单篇处理、收藏库多选批量处理，或按需开启「收藏时自动整理」。
- **图文与视频支持**：可选配视觉模型结合最多 3 张相关图片拟写；B 站和 YouTube 视频有可用字幕时，可参考字幕拟写，或在详情页按需生成带时间点跳转的 **「视频要点」**。
- **可控与可撤销**：手写标题与手写摘要分别保护，批量操作前先确认范围与请求上限，处理结果随时可撤销或还原原文。

更多细节与网站排除规则见 [使用指南 · AI 整理](docs/guide.md#ai-整理)。

---

## 安装

适用于 **Chrome** 和 **Edge**（要求 Chromium 121 或更高版本），内置**中文 / English** 双语界面。

1. 在 [Releases 页面](https://github.com/KONOK-A/LeafMoor/releases/latest) 的 Assets 中下载 `LeafMoor-版本号.zip`，解压到一个准备长期保留的文件夹。
2. 打开 `chrome://extensions/` 或 `edge://extensions/`，开启右上角的 **「开发者模式」**。
3. 点击 **「加载已解压的扩展程序」**，选择**直接包含 `manifest.json` 的文件夹**。
4. 在浏览器工具栏固定 LeafMoor，打开任意普通网页并点击图标，即可呼出侧栏。

> [!IMPORTANT]
> **更新扩展前请先在「设置 → 备份与恢复」中导出收藏，并保留原扩展与安装目录。** 用新版文件覆盖原目录后，到扩展管理页点击「重新加载」即可；换电脑或从旧版迁移请参考 [更新与备份](docs/guide.md#更新与备份)。

---

## 数据与隐私

- **纯本地存储**：收藏与设置保存在当前浏览器的本地存储和 IndexedDB 中，不同设备间不会自动同步；换设备、重装浏览器或卸载扩展前请先导出备份。
- **保留原始资料范围**：LeafMoor 保存网址、简介与部分可用资料，原网页下线后不保证仍能读取全文。
- **网络访问边界**：刷新收藏、加载远程封面、读取字幕或补全公开帖子/仓库信息时，浏览器会访问对应站点；启用 AI 后，仅在你触发整理时将所选材料发送给你配置的模型服务（可能产生服务商费用），并支持按域名排除敏感网站。

完整权限清单与缓存回收策略见 [权限与数据](docs/guide.md#权限与数据)。

---

## 本地开发与参与贡献

LeafMoor 使用 Manifest V3 与原生 JavaScript / CSS，**无需编译构建**。克隆仓库或[下载 main 分支源码](https://github.com/KONOK-A/LeafMoor/archive/refs/heads/main.zip)后，直接加载根目录即可调试。

```bash
# 运行单元测试（需要 Node.js 与 jsdom）
node --test --test-concurrency=1 tests/*.test.js

# 按清单白名单打包发布 ZIP（输出到 dist/LeafMoor-<版本号>.zip）
python scripts/build-release.py

# 使用 Playwright 在浏览器中运行项目导航冒烟测试
node tests/project-navigation-browser-smoke.cjs dist/LeafMoor-2.1.0.zip msedge
```

更多开发脚本（AI 质量评估、SVG 图标构建等）见 [本地开发指南](docs/guide.md#本地开发)。

欢迎在 [Issues](https://github.com/KONOK-A/LeafMoor/issues) 提出建议或反馈问题；提交故障报告时请附上浏览器版本、复现步骤与实际现象，并注意在截图中遮挡私人网址、收藏内容和 API 密钥。

---

## 来源与许可

LeafMoor 基于 [gaoyiiiii/LaterOn](https://github.com/gaoyiiiii/LaterOn) 修改，目前独立维护。感谢原作者开源。

- 本项目沿用 [MIT 许可证](LICENSE)。
- 网页正文提取使用 Mozilla Readability，详见 [版权声明](vendor/Readability.LICENSE) 与 [Apache 2.0 许可证](vendor/LICENSE.Apache-2.0)。
- 测试样例中的第三方网页内容归各自权利人所有。
