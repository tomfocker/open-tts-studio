# Breeze TTS 2.0 接线规格

模型 ID 与 adapter key 均为 `breeze_tts2`。推理源码锁定 `a43d19e718b322e1cb3b2aa66f6d37d7945f4b21`，Hugging Face 权重锁定 `3e28c5151381a722f1d8661b4118c298caa77aa4`。推理代码为 Apache-2.0，模型材料和自托管输出受 BreezeBlue Research and Non-Commercial License 约束，注册表填写 `commercial_use: "restricted"`。 [上游源码](https://github.com/breezeblue-ai/breeze-tts/commit/a43d19e718b322e1cb3b2aa66f6d37d7945f4b21) · [权重与授权](https://huggingface.co/BreezeBlue/Breeze-TTS-2)

## HTTP 与进程契约

- `apps/api/tools/breeze_tts2_server.py` 由模型隔离 Python 启动，默认监听 `127.0.0.1:8006`，可通过 `OPEN_TTS_BREEZE_TTS2_API_HOST` 和 `OPEN_TTS_BREEZE_TTS2_API_PORT` 配置。宿主兼容 `.venv/Scripts/python.exe` 和 `.venv/bin/python`。Windows 子进程使用 `CREATE_NO_WINDOW`，统一 UTF-8 I/O，Torch DLL、Scripts 和配置的 FFmpeg 目录进入 PATH 前部。模型缓存独立并启用离线模式。
- `GET /health` 在加载期间也返回 HTTP 200。以 `models_loaded.all_ready` 判定就绪，以 `error` 判定加载失败。错误时 `loading=false`，成功时 `sample_rate` 取上游运行时值。附加字段 `managed_server="opentts-breeze-tts2"` 用于端口识别，`fast_mode=false`。后台线程依次验证 CUDA 和原生 BF16，失败后写入健康状态，宿主读到错误即结束启动。
- `POST /tts` 使用 multipart，返回单声道 PCM16 `audio/wav`。服务调用 `breeze_infer.runtime.load_runtime` 与 `update_generation_config_for_breeze`，显式设置 `attn_implementation="eager"` 和 `FastStreamingConfig(fast_all=False)`。请求在锁内通过 `select_template_name`、`get_template`、`prepare_inputs` 与 `FastBreezeStreamingRuntime.iter_audio_chunks` 生成。参考文件复制到独立临时目录，关闭文件句柄后交给 SoundFile。
- `BreezeTts2Adapter` 将 `input` 作为 `text` 原样传递，将 `voice_prompt` 与 `emotion` 按此顺序用换行拼为 `instruction`，将参考文件和逐字稿分别传入 `ref_audio`、`ref_text`，将显式 `cfg` 传入 `cfg_scale`。输出通过 `create_output_path(..., first_sentence=True)` 命名，用 `probe_audio_metadata` 构造 `SpeechResult`。
- 普通及空闲释放保护活跃请求。推理超时强制关闭自管子进程。状态查询默认只读本地状态，传 `probe_timeout_seconds` 可短探测 HTTP 服务。子进程日志在 `settings.task_log_dir.parent / "models" / "breeze_tts2.log"`。

| 模式 | 表单组合 | 上游模板 | CFG |
| --- | --- | --- | --- |
| 纯文本 | `text` | `tts_plain` | 固定 1.0 |
| Voice Clone | `text` + `ref_audio` + `ref_text` | `ref_clone_tata` | 固定 1.0 |
| Voice Design | `text` + `instruction` | `tts_instruction` | 默认 4.0，范围 1.0–6.0 |
| Voice Direction | `text` + `instruction` + `ref_audio` + `ref_text` | `ref_edit_tata` | 默认 4.0，范围 1.0–6.0 |

纯文本与纯克隆模板缺少负向分支，显式 CFG 非 1.0 会在宿主预热前抛出 `ValueError`。参考音频和非空逐字稿必须成对出现。服务端对这些无效组合返回 HTTP 400。文本保留 `[笑]`、`[叹气]`、`(laugh)`、`(sigh)` 原文。 [上游模板](https://github.com/breezeblue-ai/breeze-tts/blob/a43d19e718b322e1cb3b2aa66f6d37d7945f4b21/breeze_infer/templates.py)

## Windows 10/11 安装配方

目标为 RTX 4070 SUPER 12 GB、CPython 3.12 x64、支持 CUDA 12.8 的 NVIDIA 驱动和官方 `torch==2.9.1+cu128` / `torchaudio==2.9.1+cu128` Windows wheel。官方报告单请求 eager 约 7.7 GiB，`--fast-all` 约 14.4 GiB。本接入只启用 eager，验收前先通过 OpenTTS 释放其他占用显存的模型。 [官方环境要求](https://github.com/breezeblue-ai/breeze-tts#requirements) · [PyTorch wheel 安装矩阵](https://pytorch.org/get-started/previous-versions/#v291)

1. 安装目标为 `<model_store_root>/Breeze-TTS-2`，默认 `models/Breeze-TTS-2/`。执行 `uv venv <root>/.venv --python 3.12 --seed`，或使用本机 x64 CPython 执行 `py -3.12 -m venv <root>/.venv`。后续用该 venv 的 `Scripts/python.exe -m pip`，避免迁移旧目录后 `pip.exe` 仍指向旧路径。
2. 下载 [固定 commit 的 GitHub ZIP](https://github.com/breezeblue-ai/breeze-tts/archive/a43d19e718b322e1cb3b2aa66f6d37d7945f4b21.zip)，用 PowerShell `Expand-Archive` 或 Python `zipfile` 将其解包至安装暂存目录，再将归档唯一顶级目录发布为 `<root>/repo`。解包前确认条目路径都在暂存目录内。确认 `repo/breeze_infer/runtime.py`、`repo/models/fast_streaming.py` 和 `repo/LICENSE` 后记录源码修订。目标机器无需 Git。子进程优先从完整的 `repo` 导入。若打包进 venv，包内要同时包含 `breeze_infer` 和上游 `models`。
3. 先装匹配 CUDA ABI 的两个 wheel，再装 Python 依赖。PowerShell 示例中 `$breezePython` 为该 venv 内 Python 的绝对路径。

   ```powershell
   & $breezePython -m pip install --index-url https://download.pytorch.org/whl/cu128 torch==2.9.1+cu128 torchaudio==2.9.1+cu128
   ```

   从 PyPI 或项目配置的镜像安装 `qwen-tts==0.1.1`、`transformers==4.57.3`、`huggingface-hub>=0.34`、`numpy>=2.0`、`soundfile>=0.13`、`fastapi>=0.115`、`uvicorn>=0.30`、`python-multipart>=0.0.20`。若使用 ModelScope 下载，再安装 `modelscope>=1.20`。依赖求解时保留上述 CUDA wheel 版本约束。执行 `pip check` 并确认两个库仍为 `2.9.1+cu128`。 [上游 requirements](https://github.com/breezeblue-ai/breeze-tts/blob/a43d19e718b322e1cb3b2aa66f6d37d7945f4b21/requirements.txt)
4. 将权重下载到 `<root>/weights`。Hugging Face 使用 `snapshot_download(repo_id="BreezeBlue/Breeze-TTS-2", revision="3e28c5151381a722f1d8661b4118c298caa77aa4", local_dir=...)`。ModelScope 使用同名模型的 `master`，以文件校验清单锁定内容。单独冒烟测试时，将 `<root>/repo` 加入子进程 `PYTHONPATH`，设置 `HF_HUB_OFFLINE=1`、`TRANSFORMERS_OFFLINE=1`，用该 venv 的 Python 启动 `breeze_tts2_server.py --model-dir <resolved-weights> --host 127.0.0.1 --port 8006`。轮询 `/health` 后通过 `/tts` 发送一段中文和风格指令。

显式选择 eager attention 可避开上游文本编码器的 FlashAttention 回退。禁用 fast 阶段可避开 CUDA Graph 与 fast 路径的 `torch.compile` / Triton。保留 `qwen-tts` 声明的 Python `sox` 依赖。Breeze 内置 12 Hz tokenizer，参考音频走 SoundFile、NumPy 和 librosa，推理不调用 SoX 可执行文件或 `torchaudio.load` 的 TorchCodec 链。优先以 WAV 验证参考音频。 [官方推理入口](https://github.com/breezeblue-ai/breeze-tts/blob/a43d19e718b322e1cb3b2aa66f6d37d7945f4b21/infer.py) · [参考音频源码](https://github.com/breezeblue-ai/breeze-tts/blob/a43d19e718b322e1cb3b2aa66f6d37d7945f4b21/breeze_infer/audio.py) · [Qwen 依赖包](https://pypi.org/project/qwen-tts/0.1.1/)

`HoppouAI/Breeze-TTS-2.cpp` 可作为低显存候选。Windows Vulkan 版的 Q8_0 报告约 4 GB 显存，GGUF 需配套该项目的 `audio_tokenizer/`。后续对照中文事件标签、音色还原度、指令跟随和长文本表现，沿用权重许可标注。 [C++ 后端显存表](https://github.com/HoppouAI/Breeze-TTS-2.cpp#weights) · [Windows 发布包](https://github.com/HoppouAI/Breeze-TTS-2.cpp/releases)

### 权重完整性

`weights/` 先检查直铺，再按目录名排序查找子目录快照。所有依赖文件在同一快照根下。识别可选 `<root>/opentts-managed.json`，布局按当前文件树解析，可移动到新盘。日常检查通过 `resolve_breeze_tts2_layout(root)` 检查解释器、非空权重文件和分片索引。安装完成前还须校验 JSON、文件字节数和 SHA-256，防止把断点下载文件或 LFS 指针登记为可用权重。

| 文件 | 必需内容或固定快照校验信息 |
| --- | --- |
| `config.json`、`generation_config.json` | 模型及生成配置 |
| `tokenizer.json`、`tokenizer_config.json`、`special_tokens_map.json` | 文本 tokenizer。`tokenizer.json` 为 33,386,945 B，SHA-256 `d3ec9ac3eb2392389b9f5112e85d8b43316494addb587ba7b7a9d61eac23af96` |
| `model.safetensors.index.json` | `weight_map` 指向下列两个分片 |
| `model-00001-of-00002.safetensors` | 4,961,989,890 B，SHA-256 `abf813781256e10cbe81f2dbb415f897556225d4dfa0282d67aa8ea164e114a9` |
| `model-00002-of-00002.safetensors` | 2,004,567,152 B，SHA-256 `36aa73b1a11361e1774db90d9c63c63303b294c022de112aa51904d940edcef1` |
| `audio_tokenizer/config.json`、`audio_tokenizer/preprocessor_config.json` | Qwen3 12 Hz 音频 tokenizer，当前输出 24 kHz |
| `audio_tokenizer/model.safetensors` | 682,293,092 B，SHA-256 `836b7b357f5ea43e889936a3709af68dfe3751881acefe4ecf0dbd30ba571258` |

随包保留许可文件。ModelScope 根目录附带的 `configuration.json` 和 tokenizer 的同名文件可随快照保留。两边的发布清单已核对。 [Hugging Face 固定文件树](https://huggingface.co/BreezeBlue/Breeze-TTS-2/tree/3e28c5151381a722f1d8661b4118c298caa77aa4) · [ModelScope 模型页](https://www.modelscope.ai/models/BreezeBlue/Breeze-TTS-2) · [ModelScope 文件清单 API](https://www.modelscope.ai/api/v1/models/BreezeBlue/Breeze-TTS-2/repo/files?Revision=master&Recursive=true)

## Phase A 安装器接线

在 `apps/api/tts_api/model_provisioner.py` 中按现有阶段增加配方和分派。

| 现有锚点 | Breeze 增量 |
| --- | --- |
| `ProvisionRecipe` / `PROVISION_RECIPES` | 加入 `breeze_tts2`，`installable=True`、`strategy="managed_venv"`、`python_version="3.12"`、`recommended_vram_gb=12`、`estimated_disk_gb=16.0`（含安装余量）、默认目录 `Breeze-TTS-2`、`weights_subdir="weights"`、两源 repo ID 和上述依赖。通过可选配方字段携带 ZIP URL、源码及权重修订、固定 CUDA wheel 版本。 |
| `list_provision_catalog()` / `resolve_default_target_dir()` | 用 `resolve_breeze_tts2_layout(instance.root_path)` 返回实际布局。目标落在 Phase A 解析的模型库。已有异源 `repo` 时报告冲突，保留原目录。 |
| `ModelProvisionRunner.run_job()` | `probing_environment` 拒绝 CPU 模式和不支持 CUDA 12.8 的驱动，Breeze 固定使用 `cu128`。`creating_venv` 检查回退 Python 和已有 venv 的 3.12 x64。`installing_pytorch` 用配方指定的完整版本，`installing_dependencies` 保留 CUDA 约束。增加 `installing_source` 阶段，用现有 `_run_command()` 执行 ZIP 下载与解包，沿用日志、隐藏窗口及取消。已验明的同修订源码可在重试时复用。 |
| `_build_download_script()` / `downloading_weights` | 给 HF 和 HF-Mirror 传固定 revision。自动镜像沿用 ModelScope 优先、HF-Mirror 回退，镜像文件都用上述清单校验。Breeze 用完整布局和安装级校验替代 `_has_weight_files()` 的单文件判断。校验通过再写 `opentts-managed.json`，沿用 `schema/version/model_id/torch_index/python_executable/weights_dir`，补 `source_revision` 和 `weights_revision`。 |
| `_default_smoke_test()` | 按 `recipe.model_id` 分派 `BreezeTts2Adapter`。以 `resolved.model_copy(update={"breeze_tts2_root": target_dir})` 指向本次安装，再调用 `release_conflicting_runtimes()`。共用 `local_gpu_generation_lock`，发送带 `voice_prompt` 且省略 `cfg` 的短句，验证 WAV、采样率和正时长。注册、激活、取消和重试沿用已有流程。 |

配方接通后，REST、CLI 和 MCP 可沿用已有接口，以 `model_id="breeze_tts2"` 发起安装。桌面安装面板按配方限制 Breeze 的设备选项，CPU 限制由后端执行。

## 主仓接线清单（伪 diff）

```diff
# model-registry/models.json
+ {
+   "id": "breeze_tts2", "display_name": "Breeze TTS 2", "priority": "P1",
+   "source_url": "https://github.com/breezeblue-ai/breeze-tts",
+   "code_license": "Apache-2.0",
+   "weights_license": "BreezeBlue Research and Non-Commercial License",
+   "commercial_use": "restricted", "recommended_vram_gb": 12,
+   "features": ["plain_tts", "voice_clone", "voice_design", "controllable_clone", "extreme_clone"],
+   "request_capabilities": ["reference_audio", "reference_text", "voice_prompt", "control_prompt", "cfg"],
+   "requires_reference_audio": false, "native_sample_rate": 24000,
+   "adapter": "breeze_tts2"
+ }

# apps/api/tts_api/schemas.py · SpeechRequest
- cfg: float | None = Field(default=None, ge=1.0, le=3.0)
+ cfg: float | None = Field(default=None, ge=1.0, le=6.0)

# apps/api/tts_api/model_capabilities.py · validate_speech_request_capabilities
  _require_capability(model, request.cfg, "cfg", capabilities)
+ if model.adapter == "voxcpm2" and request.cfg is not None and request.cfg > 3.0:
+     raise ValueError("VoxCPM2 的 cfg 必须小于或等于 3.0。")

# apps/api/tts_api/routes/speech.py · synthesize_adapter
+ if model.adapter == "breeze_tts2":
+     return BreezeTts2Adapter(settings=settings).synthesize(request)

# apps/api/tts_api/routes/runtime.py · inside local_gpu_generation_lock
+ elif model_id == "breeze_tts2":
+     get_breeze_tts2_service_manager(settings).ensure_started()
```

| 文件与锚点 | 其余接线 |
| --- | --- |
| `config.py` · `Settings`、USER_SETTING_KEYS 与 `serialize_settings()` | 加 `breeze_tts2_root: Path`、`breeze_tts2_api_host: str`、`breeze_tts2_api_port: int`。分别读取 `OPEN_TTS_BREEZE_TTS2_ROOT`、`OPEN_TTS_BREEZE_TTS2_API_HOST` 和 `OPEN_TTS_BREEZE_TTS2_API_PORT`，默认模型库及 `127.0.0.1:8006`。空闲时间沿用 `local_api_idle_timeout_seconds`，可用 `breeze_tts2_idle_timeout_seconds` 覆盖。 |
| `model_instances.py` · `build_default_model_instances()` 与 `apply_model_instance_to_settings()` | 增加 `breeze_tts2` profile，复用 HTTP 型 `RuntimeType.lazy_pack_api`，映射 `root_path/api_host/api_port` 到 Breeze 字段。 |
| `model_layouts.py` / `model_health.py` | 将交付的 `BreezeTts2Layout` 和 `resolve_breeze_tts2_layout()` 移入公共布局模块，由 Adapter 和健康检查共用。健康分支分别检查 Python、完整快照和内置服务脚本，从缺失项生成 repair hint。 |
| `model_packages.py` · `_ensure_runtime_released()` | 给 Breeze 探测并拒绝已载入及仍在加载的运行时（`loaded or managed`），防止活动模型切换包目录。 |
| `registry.py` | 由现有通用 JSON 加载器读取模型元数据。 |
| `runtime_memory.py` | 将 `breeze_tts2` 加入 `RUNTIME_MODEL_IDS`，`runtime_workers()` 的普通和短探测两条分支均加入其状态。`release_conflicting_runtimes()`、`release_idle_runtimes_for_alignment()` 调 `release_breeze_tts2_service(resolved)`，`force_release_runtime()` 传 `force=True`。加载中的自管进程计入显存互斥。 |
| `routes/runtime.py` / `main.py` | `_worker_status()` 加 `get_breeze_tts2_status(settings)`，stop 分支加 `release_breeze_tts2_service(settings)`，应用关停时加 `shutdown_breeze_tts2_services()`。 |
| `apps/desktop/src/App.tsx`、`utils/app-helpers.tsx`、`types.ts` | 在模型表单、运行时按钮、`workers` 类型与 helper 中增加 Breeze。在 `getSupportedCloneModes()` 为 Breeze 提供「文本生成」「音色设计」「极致克隆」「可控克隆」，后两项分别对应 Voice Clone 和 Voice Direction。让 `cloneModeNeedsReferenceText()` 在 Breeze 可控克隆时也要求逐字稿，`supportsControlPrompt()` 仅在音色设计和可控克隆启用指令。拆分原 `showCfgSteps` 对 CFG 与 steps 的联动。纯文本与克隆隐藏 CFG 或固定为 1，带指令模式默认 4、范围 1–6。切换模型和模式时分别初始化或记忆 CFG，VoxCPM2 保持 1–3。普通、试听及批量入口复用同一判断并保留事件标签。 |
| `routes/settings.py` / 桌面设置类型 | 将 Breeze 三个字段加入 `MODEL_INSTANCE_SETTING_FIELDS` 与 `SettingsUpdate`。若支持设为启动预热模型，同步更新后端默认模型枚举、桌面 `SettingsDraft`、`AppSettings` 和默认模型选项。 |
| `schemas.py` 批量模型 / `routes/mcp.py` | 若一并开放显式 Breeze CFG，批量创建和更新 schema 同步放宽至 6.0，在 `routes/projects.py` 的 `create_project()` 和 `update_project()` 写入前，用实际模型（PATCH 合并后的模型和 CFG）校验 VoxCPM2 上限。MCP 工具 schema 对齐 6.0，模型能力层保留 VoxCPM2 3.0 上限。现有 VoxCPM2 行为测试继续验证拒绝大于 3.0 的值，直接绑定旧 `SpeechRequest` 上限的断言迁到能力校验位置，并增加 Breeze 4.0 的路由回归。 |

Electron 的 `extraResources` 已复制 `apps/api/tools/*.py`，独立服务脚本会随应用发布。

## 验收

在 `apps/api` 运行 `python -m pytest -q tests/test_breeze_tts2_adapter.py`，可用现有 API 虚拟环境。Mock 覆盖 multipart、参数与内联事件、预热轮询、CUDA/BF16 失败、超时释放和 WAV 元数据。主仓接通后，在 Windows 12 GB 目标机用真实权重验证四种模板、显存不足时的诊断、释放与重新加载，再验证 VoxCPM2 的 3.0 上限。
