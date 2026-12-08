"""Direct loopback HTTP helper for local model worker services.

Local TTS/ASR workers listen on loopback (``127.0.0.1`` / ``localhost``).
Calling ``httpx.get`` / ``httpx.post`` directly inherits ``trust_env=True``
and loads the full TLS CA bundle on every call. On Windows with a system HTTP
proxy enabled (e.g. Clash/Mihomo) and no ``NO_PROXY`` override, every dead-port
health check is forwarded to the proxy (~2-5s each) and every local ``/tts``
round-trip incurs proxy + SSL-init overhead.

Using ``trust_env=False`` (and skipping TLS CA loading for plain ``http://``
URLs) eliminates both overheads while preserving full proxy & TLS support for
external cloud adapters.
"""

from __future__ import annotations

import httpx


def _should_verify_tls(url: str) -> bool:
    return not str(url).strip().lower().startswith("http://")


class DirectLocalHttpClient:
    """Drop-in ``httpx``-like client for local worker HTTP calls without proxies."""

    def get(self, url: str, **kwargs) -> httpx.Response:
        timeout = kwargs.pop("timeout", None)
        with httpx.Client(
            trust_env=False,
            verify=_should_verify_tls(url),
            timeout=timeout,
        ) as client:
            return client.get(url, **kwargs)

    def post(self, url: str, **kwargs) -> httpx.Response:
        timeout = kwargs.pop("timeout", None)
        with httpx.Client(
            trust_env=False,
            verify=_should_verify_tls(url),
            timeout=timeout,
        ) as client:
            return client.post(url, **kwargs)


LOCAL_HTTP_CLIENT = DirectLocalHttpClient()
