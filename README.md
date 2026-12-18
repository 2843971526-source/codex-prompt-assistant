# Codex 提示词助手 · Windows x64 · v0.4.0

在官方 Codex 桌面版的输入框里改写中文草稿，选中一段也能单独处理。结果写回原处，由你检查并发送。另有可选的 OpenCode Desktop 接入。

**[下载 Windows x64 安装包](https://github.com/2843971526-source/codex-prompt-assistant/releases/download/v0.4.0/Codex-Prompt-Assistant-v0.4.0-Windows-x64.zip)**　·　[SHA-256 校验文件](https://github.com/2843971526-source/codex-prompt-assistant/releases/download/v0.4.0/Codex-Prompt-Assistant-v0.4.0-Windows-x64.zip.sha256)　·　[全部版本](https://github.com/2843971526-source/codex-prompt-assistant/releases)　·　[报告问题](https://github.com/2843971526-source/codex-prompt-assistant/issues)

安装包内置本地推理引擎，首次使用时在月牙菜单下载模型或导入 API 即可。GitHub 自动生成的 Source code 压缩包仅含源码，缺少运行环境。

## 三步用起来

1. 安装官方 Codex Windows 商店版。找到 `Codex-Prompt-Assistant-v0.4.0-Windows-x64.zip`，核对旁边的 SHA-256 文件，完整解压后双击 `Install.cmd`。发布包内含单独的 Node.js 运行环境，安装到当前用户目录。
2. 从开始菜单打开 **Codex Prompt Assistant → Start Codex with Prompt Assistant**。如果 Codex 已经打开却没看到按钮，先完全退出，再从这个入口启动。普通的 Codex 快捷方式可能不会启用助手需要的连接。
3. 在输入框旁点 **月牙**，选择本地增强或 API 增强。写下任务，点 **星芒**。处理中再点一次可取消，完成后可点撤销恢复。处理期间改写了草稿或切换了会话，旧结果将被丢弃。

### 本地增强

**无需安装或运行 Ollama。** 打开 **月牙 → 本地模型**，查看设备和推荐型号。点击所需型号下载，已有匹配权重时直接复用。确认型号旁出现 ✓，再选择 **本地增强**。此前使用 API 的用户仍需手动切回本地。

| 模型 | 需要下载的权重 | 建议 |
| --- | ---: | --- |
| Qwen3.5 9B | 5.24 GiB | 独显约 8 GiB 且有充足空闲显存时优先 |
| Qwen3.5 4B | 2.47 GiB | 同时运行其他显存密集程序或使用较小显卡时优先 |

- 仅提供文本模型。安装包包含 llama.cpp 通用 Vulkan / CPU 引擎，模型单独按需下载。CUDA 加速文件仅在单独配置且校验通过的电脑上使用，不包含在通用 ZIP 内。显存不足时可先点 **释放显存** 再切换为 4B。
- 下载使用 [Ollama 模型仓库](https://ollama.com/library/qwen3.5) 的固定 GGUF 权重和 HTTPS 存储节点。点进度可暂停，关闭菜单仍会下载。下载中断时保留 `.part`，点 **继续下载** 恢复。完成后校验 SHA-256，校验不符时清除损坏的临时文件。请使用 NTFS 目录。
- 默认保存到 `%LOCALAPPDATA%\CodexPromptAssistant\models`。如果已设置形如 `F:\AI\Ollama\models` 的 `OLLAMA_MODELS`，会用同级的 `F:\AI\PromptAssistant\models`。也可设置 `PROMPT_ASSISTANT_MODELS` 为绝对路径并重启助手。已有 Ollama 权重仅按匹配的摘要读取，不会复制或删除。删除原权重后需重新下载。
- 首次使用会校验并加载模型。连续使用可复用模型，最后一次请求结束约 30 秒后自动关闭内置推理进程。也能在菜单内提前释放。硬件、磁盘和系统负载会影响用时。
- 可选的 Ollama 模式沿用 `qwen3.5:9b`。安装 [Ollama](https://ollama.com/download/windows) 后执行 `ollama pull qwen3.5:9b`，服务就绪后在菜单选择 **Ollama · 9B**。该模式由 Ollama 管理资源。

### API 增强

在 Codex 的月牙菜单点 **导入 API**。填写 HTTPS 服务商地址、模型 ID 和密钥，测试通过后保存。支持兼容 Chat Completions 并能按要求返回 JSON 的模型。可填写以 `/v1` 结尾的地址或完整的 `/chat/completions` 地址。保存后默认使用该 API，手动切换会记住选择。**更换 API** 在新配置测试通过并保存后才会覆盖旧配置。

连接测试会发送一条固定的短消息。一次增强通常包含生成和复核，必要时会重写一次，服务商可能按请求计费。请求失败时不自动切换提供商。

| 功能 | 会传给谁 | 使用哪些内容 |
| --- | --- | --- |
| 本地增强 | 本机内置引擎，或选用的 Ollama | 草稿或选区。需要关联对话时，最多使用当前对话最近两轮中筛选出的相关文字 |
| API 增强 | 你配置的服务商 | 选区或草稿，以及为此生成的候选稿、校验依据和改写规则。不会附带聊天历史 |
| 选区翻译 | 当前选中的本地模型 | 在 Codex 中选中纯文本，从格式工具栏翻译。中英双向，英文译文另做复核 |

## 改写时保留什么

例如，上一轮说过“Codex 重新打开后增强按钮消失，只修按钮，不改变原有配色”，这一轮只写“去修复”，本地模型可以据此补全任务。

> 对照 Codex 重新打开后的界面与初始状态，检查增强提示词按钮是否被隐藏或移除，修复并复测。只修按钮，不改变原有配色。

“还是没出现”只表示观察到问题，不授予修改权限。如果缺少操作对象或方案尚未选定，改写会先要求确认，再说明确认后的操作。模型照抄原文或遗漏关键限制时会尝试重新生成。本地模式还可以单独生成一个针对任务的方法分句，合并后按完整指令重新校验。审核未通过的文本不会写回，无法安全改善时保留原稿。纯英文草稿的增强已停用，含引用、附件等富文本的草稿不处理。模型和规则仍可能误判，请检查数字、作用范围和授权条件。

## 找不到按钮时

从开始菜单打开 **Check Prompt Assistant**。它检查应用、启动方式、监听进程、当前可见的按钮和模型状态，不读取草稿或 API 密钥。

| 现象 | 操作 |
| --- | --- |
| 没有本机连接 | 完全退出 Codex，从专用入口启动 |
| 已连接但找不到输入框 | 打开一个对话。等待几秒，再运行检查 |
| 本地增强不可用 | 打开月牙里的本地模型，下载或切换到可用的 9B / 4B。使用 Ollama 模式时检查服务和模型 |
| 引擎校验失败 | 重新解压完整安装包。请勿自行替换 DLL |
| 模型校验失败 | 检查权重是否被修改。保留备份并移开损坏的文件，再下载 |
| API 返回 401 或 403 | 分别核对凭据、账号权限和模型 ID。请勿在问题反馈中粘贴密钥 |
| 客户端更新后仍无按钮 | 查看最新版本的兼容说明，反馈客户端版本和检查状态。请去除私人内容 |

## 升级、隐私和卸载

- 再次运行新版安装包的 `Install.cmd` 可升级。请先等正在处理的草稿完成。安装程序只重启助手自己的后台进程，保留已有 API 配置。登录时由当前用户的启动文件夹运行助手。
- 内置推理只监听随机的 `127.0.0.1` 端口，使用临时访问令牌。助手还会查询本机 `127.0.0.1:11434` 的模型列表以判断 Ollama 是否可用。模型选择单独存入 `local-model.json`，卸载时保留。
- 这是社区工具，通过本机调试连接把按钮加入 Codex，不改动 Codex 程序文件。本机其他进程可能通过该接口读取或操作页面，请仅在可信设备上使用，不要把端口暴露到网络。客户端界面更新可能影响兼容性。
- 常见密钥、口令、Cookie 等会在发送前检查，识别范围有限。请主动移除敏感内容。服务商地址和模型 ID 存在本机，密钥由 Windows 当前用户加密保存。该保护无法隔离以同一用户身份运行的其他程序。
- 从开始菜单运行 **Uninstall Prompt Assistant**，之后完全退出并用原始入口启动 Codex。会保留你的模型、对话和 `%LOCALAPPDATA%\CodexPromptAssistant\api-settings.json`。若不再需要配置，可自行移除该文件。OpenCode 也使用这份配置。

## 可选的 OpenCode Desktop 接入

适配 Windows 版 **1.19.x** 的已识别布局，核验过的应用包为 **1.19.6**。完全退出 OpenCode，双击 `Install-OpenCode.cmd`。首次安装时选择官方 `OpenCode.exe`。重新打开应用后，发送按钮旁提供星芒、月牙和选区改写。使用 Ctrl+Z 撤销。API 需先在 Codex 中配置。

此接入会替换 OpenCode 的 `resources\app.asar`，在同一目录保存替换前的备份。遇到未知入口、签名或助手脚本会停止。升级与卸载均基于当前应用包处理助手自己的标记，避免用旧备份覆盖其他定制。更新 OpenCode 后可能需要重新安装。卸载前退出 OpenCode，在 PowerShell 运行以下命令。

```powershell
& "$env:LOCALAPPDATA\OpenCodePromptAssistant\install-opencode.ps1" -Uninstall
```

## 源码与复测

GitHub 自动生成的 Source code 压缩包不含运行环境。使用源码安装时，将 [Node.js 24.24.0 Windows x64](https://nodejs.org/dist/v24.24.0/win-x64/node.exe) 放在 `runtime\node.exe`，核对[官方 SHA-256](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt) 和 OpenJS Foundation 签名。安装器也会核验。许可证见 `runtime/NODE-LICENSE.txt`。

内置引擎使用 [llama.cpp b13435](https://github.com/ggml-org/llama.cpp/releases/tag/b13435) 的 `llama-b13435-bin-win-vulkan-x64.zip`。整包 SHA-256 为 `3944d9c22ea564b768eff65086dd701686912b9d4c4f88306dff6fe9c35fffc4`。按 `src/engine-files.json` 仅将清单列出的文件放入 `runtime/engine/`，包含对应版本的 llama.cpp 与 LLVM OpenMP 许可。不要混入其他可执行文件。安装器与运行时均会检查清单和摘要。

```powershell
& .\runtime\node.exe --test (Get-ChildItem .\src\*.test.mjs).FullName
& .\runtime\node.exe .\src\benchmark.mjs --local
& .\runtime\node.exe .\src\benchmark.mjs --local --acceptance
```

第一行运行回归测试。涉及真实窗口的测试默认跳过，需显式指定本机测试端口。第二行使用选中的本地引擎跑 14 条基准、8 条扩展示例和 10 条独立任务，不读取你的聊天。第三行运行 100 条固定的合成中文任务，覆盖排查、修复、交互、数值、计划、文案、解释、数据整理、上下文跟进和缺少对象的指令。changed 统计文字变化，eligible 仅表示通过自动筛查。验收时仍需逐条对照原意、授权和新增方法。只追问、复述或越权的结果均不计为可用。这些测试不衡量 Codex 服务端缓存命中率。
