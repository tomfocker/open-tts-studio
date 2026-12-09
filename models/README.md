# 本地模型仓库

Windows 桌面版使用单一的 `D:\open-tts` 根目录：程序默认安装在 `D:\open-tts\OpenTTS Studio`，实际模型包固定在 `D:\open-tts\models`，配置、任务和输出固定在 `D:\open-tts\data`。完整懒人包、运行时、权重、配置和缓存均应保留在各自的受管子目录中，避免模型文件分散在项目外部磁盘。

源码中的 `models/` 只保留随安装包提供的微小实时 VAD 构建资源；实际运行始终优先使用 `D:\open-tts\models\realtime`，仅在该受管目录尚未就绪时回退到安装包内的只读资源。

```text
models/
├─ IndexTTS2/      # IndexTTS 2.5 自管环境与权重（兼容旧版 2.0 懒人包）
├─ VoxCPM2/        # VoxCPM2 自管环境与权重
└─ Breeze-TTS-2/   # Breeze TTS 2 自管环境与权重
```

语音识别与旁白对齐是独立资产，不能放回任何 TTS 包内：

```text
models/
├─ SenseVoiceSmall/                # 通用本地 ASR
│  ├─ model.pt
│  └─ runtime/python.exe           # 专用 FunASR/CUDA runtime
├─ Qwen3-ASR-1.7B/                 # 可选的精度优先通用 ASR
├─ Qwen3-ForcedAligner-0.6B/       # 最终旁白强制对齐模型
├─ CapsWriter-Offline/             # Qwen ASR / 对齐本地依赖
└─ Qwen3-runtime/python.exe        # Qwen ASR / 对齐专用 runtime
```

- SenseVoiceSmall 和 Qwen3-ASR 仅用于上传音频、实时语音与音色库参考音频的转写；可在桌面设置中切换。
- 最终 TTS 旁白始终使用 Qwen3-ForcedAligner 对真实生成音频和正式文本做强制对齐，不先跑通用 ASR。
- OpenTTS 启动 VoxCPM2 前会自动应用版本化补丁，使 Vox 只预热 TTS；不会因启动 Vox 而加载 SenseVoice。
- 所有这些资产必须是完整本地目录；设置页会分别提示 SenseVoice 模型和 runtime 是否齐全。

## 本机 ASR 性能参考

在 RTX 4070 SUPER 12 GB 上，以 `SenseVoiceSmall/example/zh.mp3` 的 5.616 秒中文音频实测：已加载的 SenseVoice CUDA 服务完成请求为 0.912 秒，整卡显存增量约 0.8 GiB；Qwen3-ASR 的一次性子进程调用 CPU 为 5.757 秒、DML + Vulkan 为 4.537 秒，DML 路径采到的整卡峰值增量为 2,615 MiB。Qwen 的 ONNX encoder 用 DML，GGUF LLM 使用本地 Vulkan；Windows 下这个显存数不能严格归因到单个进程。

因此默认选择 SenseVoiceSmall 做轻量识别；Qwen3-ASR 是可在设置中切换的本地备选。旁白对齐始终由 `Qwen3-ForcedAligner-0.6B` 完成，和这里的通用 ASR 选择互不影响。

这些文件可能很大，且通常带有各自的授权条款，因此整个目录已被 Git 忽略。不要把模型权重、Python 运行时或生成的音频提交到仓库。卸载 `D:\open-tts\OpenTTS Studio` 时不会触碰同级的 `models` 与 `data` 目录。

桌面端的“模型中心”仍可登记外部候选目录；但当前稳定包应优先放在本目录。切换目录前先停止模型运行时，避免在模型加载或生成中移动文件。
