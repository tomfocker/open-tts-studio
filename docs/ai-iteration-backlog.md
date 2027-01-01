# OpenTTS Studio AI 自迭代台账（Backlog）

> 本文件作为 OpenTTS Studio 长期自主演进与工程复盘的唯一活台账，记录每一轮迭代的交付清单、自动化/视觉验真指标，以及持续滚动沉淀的后续候选池。

---

## 已完成迭代总览（2027-01-01 第一周期：Iter 1 → Iter 4）

### Iteration 1：底座止血与高危真 Bug 根治
- **核心交付**：
  - 根治 Breeze TTS 2 / VoxCPM2 `/tts/stream` 满队列（32 块）背压下取消/断连 30s 死锁（可取消非阻塞入队 `_put_cancellable()` + 退出排空）；固定 Breeze `/tts` 到单 GPU 线程消除 Windows CUDA Graph 跨线程风险。
  - 修复 `SenseVoice` Studio（CUDA）切实时（CPU）同端口 409 冲突；补齐应用退出清理与 Windows `CREATE_NO_WINDOW`。
  - 修复流式分句器切碎小数/版本号/序号、PTT 短词吞词、首包超时标志误用、`session.configure` 缺省重置引擎、WebSocket `OPEN_TTS_API_KEY` 鉴权、LLM `<think>` 剥离。
  - 修复 `mcp_rpc` 阻塞主事件循环（改为 `run_in_threadpool`）、解封 IndexTTS 2.5 原生 `speed`、修复批量多角色 `reference_text` 串台、豆包 Cookie 池单例原子写、音色删除清理受管目录、新增 `/v1/system/temp-cache` 缓存治理、后台工具尊重实时 GPU 预约。
  - 前端根治全局 `Escape` 强踢回本地 TTS 丢草稿、移除工具页遗留模态关闭与空闲轮询、`VinylStageHero` 降帧防抢 GPU；补齐 Electron 单实例锁、运行中防误关确认、暗色启动防闪白、崩溃恢复、10 MB 日志轮转、后端状态推送重启及 React `ErrorBoundary`。
- **验证指标**：后端 `pytest` 410/410、Python AST 242/242、Electron 114/114、Playwright 真后端 0 错 / 0 溢出。

### Iteration 2：跨工作台无缝流转 + 全局自动闪避 BGM 混音 + MCP 扩充 + 死代码清障
- **核心交付**：
  - 新增 `bgm_mixer.py` 与 `POST /v1/bgm/mix`（FFmpeg `sidechaincompress` + 纯 NumPy RMS 包络自动闪避降级），同步接入批量有声书 `/merge` 与 `/export-chapters`，补齐 MP3 流式合并独立 stderr 排空线程防死锁。
  - 修复 Windows 启动并发体检写 `user-settings.json` 触发 `PermissionError` 500 竞态。
  - MCP 扩充至 **19 项工具**（新增 `release_model_runtime`、`cancel_job`、`retry_job`、`create_batch_project`、`merge_batch_project`、`clean_voice_sample`、`list_bgm_clips`、`mix_audio_with_bgm`），任务中心补齐 `provision:` / `ebook:` 汇总。
  - 全链路打通 9 大工作台跨页流转矩阵；`BgmAuditionModal` 升级为全局自动闪避混音台；统一全部 B 站取样入口并清理 `App.tsx` **1,612 行**不可达死代码；修复 `DoubaoWorkspace` 960×640 紧凑窗底部重叠。
- **验证指标**：后端 `pytest` 415/415、Python AST 244/244、Electron 114/114、Playwright 0 错 / 0 溢出。

### Iteration 3：核心工作台能力跃升
- **核心交付**：
  - 云端实时接入 `SiriVoiceOrb` 液态光球微舞台、4 套人设预设、CPU SenseVoice + 豆包云端零显存语音通话（WebSocket `tts_engine="doubao-web"`）、`AbortController` 取消、失败消息隔离重试；双端实时新增 `setSinkId` 输出设备切换与会话持久化/导出（`/v1/realtime/sessions`）。
  - 语音增强新增原声（A）vs 增强后（B/C）同步时间轴盲测 A/B 切换播放器与波形对照；转写工作台放开多语种（`auto/zh/en/ja/ko/yue`）、补齐中文/自定义翻译、全量可编辑 SRT 字幕表（点击跳播原音+导出校对后 SRT）与草稿防丢；媒体采样补齐大文件 OOM 前置拦截、仅提取音频/取消下载及 `Space`/`I`/`O`/`L` 快捷键。
  - Breeze TTS 2 同步 `/tts` 与批量运行器打通稳态采样与原生 TATA 按角色跨句声学续接；新增多音字/专有名词发音词典（`lexicon.py` + `PronunciationLexiconPanel`），自动预处理本地与云端合成文本。
  - 本地音色库快搜与 `★` 收藏置顶、批量配音连播/倍速条/角色直听/剧本导出/队列筛选、全局防抖草稿保护与 `Ctrl+1..9` / `Ctrl+,` / `Space` 快捷键体系。
- **验证指标**：后端 `pytest` 421/421、Python AST 248/248、Electron 114/114、Playwright 0 错 / 0 溢出。

### Iteration 4：长篇架构演进 + 前端巨型组件拆分 + 运维诊断与文档对齐
- **核心交付**：
  - 批量项目存储升级为轻量索引 `projects-index.json` + 单项目独立文件 `data/projects/<id>.json`（自动兼容迁移旧版 `projects.json`，JSON 损坏自动备份 `.corrupt`）；`BatchProjectRunner` 拆分为本地 GPU 串行队列 + 独立云端队列互不阻塞；支持 `POST /v1/projects/{id}/run` 按章节/段落试跑、`DELETE ?delete_files=true` 作用域清盘、`voice_prompt` 透传与能力前置校验。
  - 统一修复 EPUB `../` 相对路径与短首行误吞标题 Bug（同步惠及豆包电子书导入），新增纯标准库零依赖 `.docx` 解析与多角色剧本（`角色（情绪）：台词`）自动识别导入。
  - 将 `App.tsx` 三大独立模块拆分为 [AssetCenterWorkspace.tsx](../apps/desktop/src/components/AssetCenterWorkspace.tsx)（新增真实音频波形试听、5 维排序、安全重命名 `POST /v1/audio-assets/rename`）、[TaskCenterDrawer.tsx](../apps/desktop/src/components/TaskCenterDrawer.tsx) 与 [VoiceManagerModal.tsx](../apps/desktop/src/components/VoiceManagerModal.tsx)。
  - 设置中心「外观与系统」新增运维诊断（打开日志目录、复制脱敏诊断摘要、一键重启托管后端、临时缓存统计与一键清理）与快捷键速查表；模型中心展示实占磁盘体积并支持安全清理托管下载缓存（`POST /v1/model-provisioning/models/{id}/clean-cache`，严格避让旧版懒人包）。
  - 同步刷新 `README.md` 并建立本台账。

---

## 后续自迭代候选池（Iter 5+）

以下方向已完成初步调研，留待下一周期按需推进：

1. **真实外部云端 TTS 多厂商协议接入（高价值扩展）**：
   - 将云端工作台现有的厂商占位页逐步落地为真实适配器：优先 **OpenAI 兼容通用 TTS**（一套配置覆盖 OpenAI / FishAudio / SiliconFlow / 自建服务）、**MiniMax Speech 2.x**、**火山引擎豆包语音 V3 官方 API**、**阿里云 CosyVoice / DashScope**，复用统一的 DPAPI 凭证安全存储与批量云端队列。
2. **前端 `App.tsx` 第二阶段深度模块化**：
   - 将 `ReferenceAudioEditorModal`、创作台主舞台（`CreationStudioWorkspace`）及音频/语音库状态抽离为自定义 Hooks（`useVoiceLibrary`、`useTaskCenter`、`useStudioPlayback`），目标将 `App.tsx` 进一步压缩至 3,000 行以内并启用 Vite 动态路由分包（消除 500 kB chunk 告警）。
3. **长篇广播剧后处理进阶**：
   - 批量导出支持分角色独立轨道（干声 Stems）+ 剪映多轨草稿直出（联动 `jianying-draft` 规范），支持句间停顿按标点与换人自动微调。
4. **音色克隆与模型自检自动化增强**：
   - 批量项目提供按章节音色一致性热力图；本地模型安装器支持断点续传速率与剩余时间估算、国内 PyPI/ModelScope 镜像连通性自动测速优选。
5. **自动化测试深化**：
   - 为 Electron 主进程新增打包后产物烟雾启动检测；为前端引入 Vitest 组件级单测覆盖发音词典、A/B 增强播放与分章试跑交互逻辑。
