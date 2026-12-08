"""One-command CLI to provision and verify a local TTS model on a fresh machine.

Example:
    .\\apps\\api\\.venv\\Scripts\\python.exe apps\\api\\tools\\provision_model.py voxcpm2 --mirror auto
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

API_DIR = Path(__file__).resolve().parents[1]
if str(API_DIR) not in sys.path:
    sys.path.insert(0, str(API_DIR))

from tts_api.adapters.breeze_tts2 import shutdown_breeze_tts2_services
from tts_api.adapters.indextts2_worker import shutdown_indextts2_workers
from tts_api.adapters.voxcpm2 import shutdown_voxcpm2_services
from tts_api.config import get_settings
from tts_api.model_provisioner import (
    ModelProvisionRunner,
    ProvisionDevice,
    ProvisionJobRequest,
    ProvisionJobStatus,
    ProvisionMirror,
    detect_provision_environment,
    get_provision_store,
    list_provision_catalog,
)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="One-click provisioner for OpenTTS Studio local models.")
    parser.add_argument("model_id", nargs="?", default="voxcpm2", help="Target model id (e.g. voxcpm2, indextts2, breeze_tts2).")
    parser.add_argument("--probe", action="store_true", help="Only print detected GPU/CUDA/uv environment and catalog.")
    parser.add_argument("--mirror", choices=[m.value for m in ProvisionMirror], default="auto")
    parser.add_argument("--device", choices=[d.value for d in ProvisionDevice], default="auto")
    parser.add_argument("--target-dir", default=None, help="Explicit install directory.")
    parser.add_argument("--no-activate", action="store_true", help="Do not switch active model profile after install.")
    parser.add_argument("--no-smoke-test", action="store_true", help="Skip synthesis verification after install.")
    args = parser.parse_args(argv)

    settings = get_settings()
    env = detect_provision_environment(settings)
    print(f"[OpenTTS Provision] GPU: {env.gpu_name or 'None'} | CUDA: {env.cuda_version or 'N/A'} | Torch: {env.recommended_torch_index}")
    print(f"[OpenTTS Provision] uv: {env.uv_path or 'not found'} | Model store: {env.model_store_root} (free {env.free_disk_gb} GB)")
    for warning in env.warnings:
        print(f"  ! {warning}")

    if args.probe:
        print("\n[Catalog]")
        for item in list_provision_catalog(settings):
            print(f"  - {item.model_id:10s} installable={str(item.installable):5s} status={item.instance_status:8s} layout={item.current_layout_mode} ({item.phase})")
        return 0

    store = get_provision_store(settings)
    runner = ModelProvisionRunner(store, start_worker=False)
    job = runner.enqueue(
        ProvisionJobRequest(
            model_id=args.model_id,
            mirror=ProvisionMirror(args.mirror),
            device=ProvisionDevice(args.device),
            target_dir=args.target_dir,
            activate=not args.no_activate,
            run_smoke_test=not args.no_smoke_test,
        )
    )
    print(f"[OpenTTS Provision] Job {job.id} started -> {job.target_dir}")
    print(f"[OpenTTS Provision] Log file: {job.log_file}")
    try:
        finished = runner.run_job(job.id)
    finally:
        shutdown_voxcpm2_services()
        shutdown_indextts2_workers()
        shutdown_breeze_tts2_services()
    if finished.status == ProvisionJobStatus.completed:
        print(f"[OpenTTS Provision] SUCCESS: {finished.events[-1].message if finished.events else 'completed'}")
        if finished.smoke_test_audio_url:
            print(f"[OpenTTS Provision] Smoke test audio: {finished.smoke_test_audio_url} ({finished.smoke_test_duration_seconds:.2f}s)")
        return 0
    print(f"[OpenTTS Provision] FAILED ({finished.status.value}): {finished.error}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
