# OpenTTS Studio

OpenTTS Studio 是一个面向 Windows 桌面端的本地与云端一体化语音创作工作台：统一管理开源本地语音模型包与云端适配器，提供 **9 大专业工作台**、桌面级流式实时语音对话、自动闪避配乐混音、长篇有声书/多角色广播剧批量配音、本地 HTTP API 及原生 MCP Server。

---

## 九大工作台与核心能力

1. **本地 TTS 创作台**：
   - 统一调度 **VoxCPM2**（48 kHz 文本生成/音色设计/可控克隆/极致克隆）、**IndexTTS 2.5**（情绪控制、原生语速 `speed`、温度/Top-P/Top-K/束搜索）与 **Breeze TTS 2**（24 kHz 克隆/风格控制/原生 TATA 声学续接）。
   - 左侧音色库支持快速搜索、`★` 收藏置顶/筛选、多参考片段管理、内置波形裁切、自动识别参考台词与「提取干净人声」；创作台内置草稿防抖自动快照与全局快捷键（`Ctrl+1..9`、`Ctrl+,`、`Ctrl+Enter`、`Space`）。
2. **云端 TTS（豆包 Web TTS）**：
   - 29 个原版音色、语速/音调、MP3/WAV 输出、桌面端扫码登录、DPAPI 加密多账号 Cookie 池与自动轮换；支持一键入音色库、拆入批量配音与全局配乐混音。
3. **批量配音（有声书 / 多角色广播剧）**：
   - 支持直接导入 **TXT / EPUB / DOCX / MD / SRT / VTT**，自动分章与智能平衡分段（修复 EPUB `../` 相对路径与短首行误吞）；自动识别 `角色（情绪）：台词` 多角色广播剧剧本并构建角色选角表。
   - 后端采用 **单项目独立分文件存储**（`projects-index.json` + `data/projects/<id>.json`）与 **本地 GPU / 云端双执行器解耦队列**（豆包云端长篇与本地模型并行不互卡）；支持 **按章节试跑**、音色一致度检测与自动重抽、Breeze TATA 按角色跨句续接、从任意段连续试听（`0.75x–2x`）、单段直改、整轨/按章导出并叠加 **自动闪避 BGM**，以及删除联动清盘。
4. **实时对话（本地流式 + 云端零显存）**：
   - **本地流式实时**：通过 `/v1/realtime` WebSocket 串接 **Silero VAD + Smart Turn v3**、**CPU 零显存 SenseVoiceSmall ASR**、OpenAI 兼容 LLM，以及 **Breeze TTS 2** / **VoxCPM2** 流式发声；支持 Siri 液态光球舞台、压音插言（Ducking Barge-in）、耳机/音箱输出设备切换（`setSinkId`）与多会话归档/导出 Markdown & TXT。
   - **云端零显存实时**：同样配备 Siri 光球、4 套人设预设、CPU 拾音 + 豆包云端语音通话、`AbortController` 一键中止、失败消息隔离重试与会话归档。
5. **转写文字**：
   - 支持 **SenseVoiceSmall** 与 **Qwen3-ASR 1.7B + 强制对齐**，放开多语种识别（`auto / zh / en / ja / ko / yue`）与多语种翻译（含中文/自定义目标语）；提供可滚动逐句编辑的 SRT 字幕表、点击跳播原音、草稿保护、导出校对后 SRT，以及一键发送到本地 TTS / 云端 TTS / 批量配音。
6. **媒体采样**：
   - 支持本地音视频与 B 站扫码解析/分 P/仅提取音频/取消下载；内置 `AudioWaveform` 波形剪辑（前置大文件体积保护防 OOM）、`Space` 播停 / `I` `O` 打点 / `L` 循环选区；选区可直接存音色库、存配乐库或送去分轨/增强/转写。
7. **语音增强**：
   - 集成 **DeepFilterNet3**（随包自带原生免 Python 极速版）与 **MossFormer2_SE_48K**；支持原声（A）与增强结果（B/C）**同步时间轴盲测 A/B 切换**与真实波形对照，成品一键入音色库或转入转写/分轨。
8. **音频分轨**：
   - 基于 **MDX-Net（Vocals FT / MDX23C HQ / Karaoke 2）** 分离干声与伴奏；人声轨一键存入音色库或送去增强/采样/转写，伴奏轨一键存入配乐库或直接打开配乐混音台。
9. **成果中心 + 全局 BGM 自动闪避混音台**：
   - 统一检索本地/云端/批量/增强/分轨/转写产物，支持真实音频波形定位试听、按时间/体积/时长/名称排序、安全重命名与跨工作台流转。
   - 全局配乐混音台（`POST /v1/bgm/mix`）支持本地上传、网易云/抖音收藏自动同步、循环/淡入淡出，以及 **FFmpeg `sidechaincompress` + 纯 NumPy RMS 包络降级**人声自动闪避混音，一步直出归档。

---

## 进阶基础能力

- **多音字 / 专有名词发音词典**（`data/config/lexicon.json`）：在设置中心「常规偏好」维护全局与批量项目级词条/正则替换，支持按引擎作用域过滤与实时预览，自动作用于本地与云端合成前处理。
- **跨环境模型一键安装与运维体检**：
  - 自动探测 NVIDIA GPU / CUDA / `uv` 与磁盘空间，为 **VoxCPM2 / IndexTTS 2.5 / Breeze TTS 2** 及 ASR / 增强 / 分轨工具自动创建隔离 `.venv` 并断点下载权重（自动避让受保护旧版懒人包）。
  - 展示已安装模型实占体积并支持安全清理 `.cache`/`.part` 下载缓存；设置中心「外观与系统」提供一键打开日志目录、复制脱敏诊断摘要、一键重启托管后端、临时媒体缓存统计清理与快捷键速查表。
- **桌面端稳定守护（Electron）**：单实例锁、运行中批量/合成任务防误关二次确认、暗色主题启动背景持久化防闪白、渲染崩溃/无响应恢复、`ErrorBoundary` 局部兜底与 10 MB 日志轮转。
- **本地 HTTP API & 19 项原生 MCP 工具**：
  - 语音接口：`/v1/audio/speech`、`/v1/tts/speech`、OpenAI 兼容流 `/v1/openai/audio/speech`、`/v1/bgm/mix`、`/v1/lexicon/*`、`/v1/realtime`、`/v1/realtime/sessions`。
  - 原生 MCP Server（挂载 `/mcp/`，Streamable HTTP JSON-RPC 2.0，线程池非阻塞执行）：暴露 **19 项生产工具**，涵盖语音合成、显存释放（`release_model_runtime`）、任务查询/取消/重试、批量有声书创建与合并、音色干声净化质检、BGM 列表与自动闪避混音、强制对齐、转写、增强、分轨及模型一键安装。

---

## 豆包 Web TTS 与 B 站取样边界

- 豆包适配器使用豆包网页端内部协议，需用户自行登录个人账号；Cookie 在 Windows 上使用 DPAPI 加密保存于本机并被 Git 忽略。架构与维护见 [`docs/doubao-maintenance.md`](docs/doubao-maintenance.md)。
- B 站取样仅用于已获授权或可合法使用的素材，入库前需确认授权状态；下载与缓存均留在本机。

---

## 开发运行与测试

后端 API：

```powershell
cd apps/api
.\.venv\Scripts\python.exe -m uvicorn tts_api.main:app --host 127.0.0.1 --port 8765
```

桌面端：

```powershell
cd apps/desktop
npm run desktop
```

自动化验证：

```powershell
# 后端单测
cd apps/api
.\.venv\Scripts\python.exe -m pytest -q

# 桌面端类型检查、构建与 Electron 测试
cd ..\desktop
npx tsc --noEmit
npm run build
npm run test:electron
```

## Windows 打包与正式发布

本地构建安装包与便携版（输出位于 `apps/desktop/release`）：

```powershell
cd apps/desktop
npm run package:win
```

正式版本通过 GitHub Actions 在 Windows runner 上发布：更新 `apps/desktop/package.json` 版本号并推送提交后，推送同名 `v` 前缀标签（如 `git tag v0.18.0 && git push origin v0.18.0`），流水线会自动执行测试、打包并上传 `Setup`、`.blockmap`、`latest.yml`、`checksums.txt` 与便携版至 GitHub Releases。

项目长期 AI 自迭代台账与后续演进路线见 [`docs/ai-iteration-backlog.md`](docs/ai-iteration-backlog.md)。
