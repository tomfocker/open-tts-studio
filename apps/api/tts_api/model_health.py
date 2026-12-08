from pathlib import Path

from tts_api.model_instances import (
    ModelHealthCheck,
    ModelHealthResult,
    ModelInstanceProfile,
    ModelInstanceStatus,
)
from tts_api.model_layouts import (
    detect_indextts2_version,
    has_breeze_tts2_source,
    has_indextts2_v25_hf_cache,
    required_indextts2_checkpoints,
    resolve_breeze_tts2_layout,
    resolve_indextts2_layout,
    resolve_voxcpm2_layout,
)


def _path_check(identifier: str, label: str, path: Path | None, must_be_dir: bool = False) -> ModelHealthCheck:
    if path is None:
        return ModelHealthCheck(id=identifier, label=label, passed=False, detail="未配置路径")
    exists = path.is_dir() if must_be_dir else path.exists()
    return ModelHealthCheck(id=identifier, label=label, passed=exists, detail=str(path))


def _status_from_checks(profile: ModelInstanceProfile, checks: list[ModelHealthCheck]) -> ModelInstanceStatus:
    if not profile.enabled:
        return ModelInstanceStatus.disabled
    root_check = next((check for check in checks if check.id == "root"), None)
    if root_check is not None and not root_check.passed:
        return ModelInstanceStatus.missing
    return ModelInstanceStatus.ready if all(check.passed for check in checks) else ModelInstanceStatus.broken


def _repair_hint(profile: ModelInstanceProfile, status: ModelInstanceStatus, checks: list[ModelHealthCheck]) -> str | None:
    if status == ModelInstanceStatus.ready:
        return None
    if status == ModelInstanceStatus.disabled:
        return "模型已禁用。"
    failed = next((check for check in checks if not check.passed), None)
    if failed is None:
        return "模型配置需要重新检查。"
    if profile.model_id == "gptsovits" and failed.id == "python":
        return "当前目录不像 GPT-SoVITS 懒人包，请重新选择包含 runtime 的目录。"
    if profile.model_id == "gptsovits" and failed.id == "entrypoint":
        return "未找到 api_v2.py，请选择完整的 GPT-SoVITS 目录。"
    if profile.model_id == "gptsovits" and failed.id == "config":
        return "未找到 GPT_SoVITS/configs/tts_infer.yaml，请选择完整的 GPT-SoVITS 目录。"
    if profile.model_id == "voxcpm2" and failed.id == "python":
        return "未找到 VoxCPM2 Python 运行时；可在模型中心一键安装自管环境，或选择包含 MWAI/python.exe 的懒人包目录。"
    if profile.model_id == "voxcpm2" and failed.id in {"models", "weights"}:
        return "未找到 VoxCPM2 权重目录（需包含 config.json）；可在模型中心一键下载适配，或检查模型目录。"
    if profile.model_id == "indextts2" and failed.id == "python":
        return "未找到 IndexTTS2 Python 运行时；可在模型中心一键安装自管环境，或选择包含 WPy64-310110 的旧版懒人包目录。"
    if profile.model_id == "indextts2" and failed.id == "source":
        return "未找到 Index-TTS 源码（infer_v2_5.py / infer_v2.py）；可在模型中心一键下载适配，或检查模型目录。"
    if profile.model_id == "indextts2" and failed.id == "checkpoints":
        return "未找到完整的 IndexTTS2 核心权重（config.yaml / gpt.pth / s2mel.pth / codec.pth 或 bpe.model）；可在模型中心一键下载适配。"
    if profile.model_id == "indextts2" and failed.id == "hf_cache":
        return "未找到完整的 IndexTTS2 离线辅助权重缓存（checkpoints/hf_cache）；可在模型中心重新校验/补全安装。"
    if profile.model_id == "breeze_tts2" and failed.id == "python":
        return "未找到 Breeze TTS 2 独立 Python 运行时（.venv）；可在模型中心一键下载并适配。"
    if profile.model_id == "breeze_tts2" and failed.id == "source":
        return "未找到 Breeze TTS 2 上游推理源码（repo/breeze_infer/runtime.py 与 repo/models/fast_streaming.py）；可在模型中心重新校验/补全安装。"
    if profile.model_id == "breeze_tts2" and failed.id == "entrypoint":
        return "未找到内置 Breeze TTS 2 服务脚本（apps/api/tools/breeze_tts2_server.py）。"
    if profile.model_id == "breeze_tts2" and failed.id == "weights":
        return "未找到完整的 Breeze TTS 2 权重快照（需包含 model.safetensors.index.json、全部 safetensors 分片与 audio_tokenizer）；可在模型中心一键下载适配。"
    if profile.model_id == "deepfilternet3":
        return "未找到 DeepFilterNet3 的 config.ini 或 checkpoints，请选择完整的模型目录。"
    if profile.model_id == "mossformer2-se-48k":
        return "未找到 MossFormer2_SE_48K 权重，请选择包含 last_best_checkpoint.pt 的目录。"
    return f"{failed.label}检查未通过，请重新选择模型目录。"


def _check_indextts2(profile: ModelInstanceProfile) -> list[ModelHealthCheck]:
    root = profile.root_path
    if root is None:
        return [
            _path_check("root", "模型目录", None, must_be_dir=True),
            _path_check("python", "Python 运行时", None),
            _path_check("source", "源码目录", None, must_be_dir=True),
            _path_check("checkpoints", "权重目录", None, must_be_dir=True),
        ]
    layout = resolve_indextts2_layout(root)
    source = root / "Index-TTS"
    checkpoints = source / "checkpoints"
    if layout.mode == "legacy_lazy_pack" or (root / "WPy64-310110").exists():
        return [
            _path_check("root", "模型目录", root, must_be_dir=True),
            _path_check("python", "Python 运行时", root / "WPy64-310110" / "python-3.10.11.amd64" / "python.exe"),
            _path_check("source", "源码目录", source, must_be_dir=True),
            _path_check("checkpoints", "权重目录", checkpoints, must_be_dir=True),
        ]
    version = detect_indextts2_version(checkpoints)
    required_ckpts = required_indextts2_checkpoints(checkpoints)
    missing_checkpoint = next(
        (checkpoints / name for name in required_ckpts if not (checkpoints / name).is_file()),
        None,
    )
    checkpoint_target = missing_checkpoint or (checkpoints / "config.yaml")
    if version == "2.5":
        source_entry = source / "indextts" / "infer_v2_5.py"
    else:
        v25_entry = source / "indextts" / "infer_v2_5.py"
        source_entry = v25_entry if v25_entry.is_file() else (source / "indextts" / "infer_v2.py")
    checks = [
        _path_check("root", "模型目录", root, must_be_dir=True),
        _path_check("python", "自管 Python 运行时", layout.python_executable or (root / ".venv" / "Scripts" / "python.exe")),
        _path_check("source", "Index-TTS 推理源码", source_entry),
        _path_check("checkpoints", f"IndexTTS {version or '2.5'} 核心权重", checkpoint_target),
    ]
    if layout.manifest_path is not None or (root / ".venv").exists():
        hf_cache = checkpoints / "hf_cache"
        if version == "2.5":
            checks.append(
                ModelHealthCheck(
                    id="hf_cache",
                    label="IndexTTS 2.5 离线辅助权重缓存",
                    passed=has_indextts2_v25_hf_cache(hf_cache),
                    detail=str(hf_cache),
                )
            )
        else:
            checks.append(_path_check("hf_cache", "离线辅助权重缓存", hf_cache, must_be_dir=True))
    return checks


def _check_voxcpm2(profile: ModelInstanceProfile) -> list[ModelHealthCheck]:
    root = profile.root_path
    if root is None:
        return [
            _path_check("root", "模型目录", None, must_be_dir=True),
            _path_check("python", "Python 运行时", None),
            _path_check("entrypoint", "API 启动脚本", None),
            _path_check("models", "模型文件目录", None, must_be_dir=True),
        ]
    layout = resolve_voxcpm2_layout(root)
    if layout.mode == "managed":
        managed_server = Path(__file__).resolve().parents[1] / "tools" / "voxcpm2_server.py"
        return [
            _path_check("root", "模型目录", root, must_be_dir=True),
            _path_check("python", "自管 Python 运行时", layout.python_executable),
            _path_check("entrypoint", "内置 VoxCPM2 服务", managed_server),
            _path_check("weights", "VoxCPM2 权重目录", layout.weights_dir, must_be_dir=True),
        ]
    if layout.mode == "legacy_lazy_pack" or (root / "MWAI").exists() or (root / "api.py").exists():
        return [
            _path_check("root", "模型目录", root, must_be_dir=True),
            _path_check("python", "Python 运行时", root / "MWAI" / "python.exe"),
            _path_check("entrypoint", "API 启动脚本", root / "api.py"),
            _path_check("models", "模型文件目录", root / "models", must_be_dir=True),
        ]
    return [
        _path_check("root", "模型目录", root, must_be_dir=True),
        _path_check("python", "Python 运行时", layout.python_executable or (root / ".venv" / "Scripts" / "python.exe")),
        _path_check(
            "weights",
            "VoxCPM2 权重配置",
            (layout.weights_dir or (root / "weights" / "openbmb__VoxCPM2")) / "config.json",
            must_be_dir=False,
        ),
    ]


def _check_gptsovits(profile: ModelInstanceProfile) -> list[ModelHealthCheck]:
    root = profile.root_path
    return [
        _path_check("root", "模型目录", root, must_be_dir=True),
        _path_check("python", "Python 运行时", root / "runtime" / "python.exe" if root else None),
        _path_check("entrypoint", "API 启动脚本", root / "api_v2.py" if root else None),
        _path_check("config", "推理配置", root / "GPT_SoVITS" / "configs" / "tts_infer.yaml" if root else None),
    ]


def _check_breeze_tts2(profile: ModelInstanceProfile) -> list[ModelHealthCheck]:
    root = profile.root_path
    managed_server = Path(__file__).resolve().parents[1] / "tools" / "breeze_tts2_server.py"
    if root is None:
        return [
            _path_check("root", "模型目录", None, must_be_dir=True),
            _path_check("python", "自管 Python 运行时", None),
            _path_check("source", "Breeze 推理源码", None),
            _path_check("entrypoint", "内置 Breeze TTS 2 服务", managed_server),
            _path_check("weights", "Breeze TTS 2 权重快照", None, must_be_dir=True),
        ]
    layout = resolve_breeze_tts2_layout(root)
    repo = root / "repo"
    return [
        _path_check("root", "模型目录", root, must_be_dir=True),
        _path_check("python", "自管 Python 运行时", layout.python_executable or (root / ".venv" / "Scripts" / "python.exe")),
        ModelHealthCheck(
            id="source",
            label="Breeze 推理源码",
            passed=has_breeze_tts2_source(repo),
            detail=str(repo),
        ),
        _path_check("entrypoint", "内置 Breeze TTS 2 服务", managed_server),
        ModelHealthCheck(
            id="weights",
            label="Breeze TTS 2 权重快照",
            passed=layout.weights_dir is not None,
            detail=str(layout.weights_dir or (root / "weights")),
        ),
    ]


def _check_deepfilternet3(profile: ModelInstanceProfile) -> list[ModelHealthCheck]:
    root = profile.root_path
    return [
        _path_check("root", "模型目录", root, must_be_dir=True),
        _path_check("config", "推理配置", root / "config.ini" if root else None),
        _path_check("checkpoints", "权重目录", root / "checkpoints" if root else None, must_be_dir=True),
    ]


def _check_mossformer2_se(profile: ModelInstanceProfile) -> list[ModelHealthCheck]:
    root = profile.root_path
    return [
        _path_check("root", "模型目录", root, must_be_dir=True),
        _path_check("checkpoint_manifest", "最佳权重清单", root / "last_best_checkpoint" if root else None),
        _path_check("checkpoint", "模型权重", root / "last_best_checkpoint.pt" if root else None),
    ]


def check_model_instance(profile: ModelInstanceProfile) -> ModelHealthResult:
    if not profile.enabled:
        return ModelHealthResult(
            model_id=profile.model_id,
            status=ModelInstanceStatus.disabled,
            checks=[],
            repair_hint="模型已禁用。",
        )
    if profile.model_id == "indextts2":
        checks = _check_indextts2(profile)
    elif profile.model_id == "voxcpm2":
        checks = _check_voxcpm2(profile)
    elif profile.model_id == "gptsovits":
        checks = _check_gptsovits(profile)
    elif profile.model_id == "breeze_tts2":
        checks = _check_breeze_tts2(profile)
    elif profile.model_id == "deepfilternet3":
        checks = _check_deepfilternet3(profile)
    elif profile.model_id == "mossformer2-se-48k":
        checks = _check_mossformer2_se(profile)
    else:
        checks = []
        return ModelHealthResult(
            model_id=profile.model_id,
            status=ModelInstanceStatus.disabled,
            checks=checks,
            repair_hint="模型尚未接入。",
        )
    status = _status_from_checks(profile, checks)
    return ModelHealthResult(
        model_id=profile.model_id,
        status=status,
        checks=checks,
        repair_hint=_repair_hint(profile, status, checks),
    )
