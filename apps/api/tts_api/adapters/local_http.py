"""Direct loopback HTTP helper and fast listening-port prefilter for local workers.

Local TTS/ASR workers listen on loopback (``127.0.0.1`` / ``localhost``).
Calling ``httpx.get`` / ``httpx.post`` directly inherits ``trust_env=True``
and loads the full TLS CA bundle on every call. On Windows with a system HTTP
proxy enabled (e.g. Clash/Mihomo) and no ``NO_PROXY`` override, every dead-port
health check is forwarded to the proxy (~2-5s each) and every local ``/tts``
round-trip incurs proxy + SSL-init overhead.

Even with ``trust_env=False``, Windows TCP loopback connects to an unbound port
wait through the full ``ConnectTimeout`` (~250ms per port). Querying the OS TCP
listening table (``iphlpapi.GetTcpTable`` / ``GetTcp6Table``) takes ~2ms total
with zero external dependencies and lets conflict preflight skip unbound
loopback ports in 0ms while still detecting every real external local service.
"""

from __future__ import annotations

import ctypes
import os
import socket
import struct
import threading
import time

import httpx


_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1", "[::1]", "0.0.0.0", ""})
_LISTEN_CACHE_LOCK = threading.Lock()
_LISTEN_CACHE_EXPIRES_AT = 0.0
_LISTEN_CACHE_PORTS: frozenset[int] | None = None


def _should_verify_tls(url: str) -> bool:
    return not str(url).strip().lower().startswith("http://")


def is_loopback_host(host: str | None) -> bool:
    return (host or "").strip().lower() in _LOOPBACK_HOSTS


def _query_windows_listening_tcp_ports() -> frozenset[int] | None:
    if os.name != "nt":
        return None
    try:
        iphlpapi = ctypes.windll.iphlpapi
    except Exception:
        return None

    ports: set[int] = set()
    ipv4_ok = False

    # IPv4: MIB_TCPTABLE { DWORD dwNumEntries; MIB_TCPROW table[ANY_SIZE]; }
    # MIB_TCPROW is 5 x uint32 (state, localAddr, localPort, remoteAddr, remotePort).
    # State 2 == MIB_TCP_STATE_LISTEN.
    try:
        size = ctypes.c_ulong(0)
        iphlpapi.GetTcpTable(None, ctypes.byref(size), False)
        if size.value >= 4:
            buf = ctypes.create_string_buffer(size.value)
            if iphlpapi.GetTcpTable(buf, ctypes.byref(size), False) == 0:
                ipv4_ok = True
                count = struct.unpack_from("<I", buf.raw, 0)[0]
                max_entries = (len(buf.raw) - 4) // 20
                for idx in range(min(count, max_entries)):
                    state, _laddr, lport, _raddr, _rport = struct.unpack_from("<5I", buf.raw, 4 + idx * 20)
                    if state == 2:
                        ports.add(socket.ntohs(lport & 0xFFFF))
    except Exception:
        ipv4_ok = False

    if not ipv4_ok:
        return None

    # IPv6 (best effort): MIB_TCP6TABLE { DWORD dwNumEntries; MIB_TCP6ROW table[ANY_SIZE]; }
    # MIB_TCP6ROW: state(4) + localAddr(16) + localScope(4) + localPort(4)
    #              + remoteAddr(16) + remoteScope(4) + remotePort(4) = 52 bytes.
    try:
        get_tcp6 = getattr(iphlpapi, "GetTcp6Table", None)
        if get_tcp6 is not None:
            size6 = ctypes.c_ulong(0)
            get_tcp6(None, ctypes.byref(size6), False)
            if size6.value >= 4:
                buf6 = ctypes.create_string_buffer(size6.value)
                if get_tcp6(buf6, ctypes.byref(size6), False) == 0:
                    count6 = struct.unpack_from("<I", buf6.raw, 0)[0]
                    max_entries6 = (len(buf6.raw) - 4) // 52
                    for idx in range(min(count6, max_entries6)):
                        offset = 4 + idx * 52
                        state = struct.unpack_from("<I", buf6.raw, offset)[0]
                        if state == 2:
                            lport = struct.unpack_from("<I", buf6.raw, offset + 24)[0]
                            ports.add(socket.ntohs(lport & 0xFFFF))
    except Exception:
        pass

    return frozenset(ports)


def get_listening_loopback_ports(*, cache_ttl_seconds: float = 0.15) -> frozenset[int] | None:
    """Return all currently listening TCP ports on Windows, or ``None`` if unavailable."""
    global _LISTEN_CACHE_EXPIRES_AT, _LISTEN_CACHE_PORTS
    now = time.monotonic()
    if cache_ttl_seconds > 0:
        with _LISTEN_CACHE_LOCK:
            if now < _LISTEN_CACHE_EXPIRES_AT:
                return _LISTEN_CACHE_PORTS
    ports = _query_windows_listening_tcp_ports()
    if cache_ttl_seconds > 0:
        with _LISTEN_CACHE_LOCK:
            _LISTEN_CACHE_PORTS = ports
            _LISTEN_CACHE_EXPIRES_AT = time.monotonic() + cache_ttl_seconds
    return ports


def should_probe_loopback_port(
    host: str | None,
    port: int,
    listening_ports: frozenset[int] | None,
) -> bool:
    """Return False only when we know for certain nothing is listening on this loopback port."""
    if listening_ports is None or not is_loopback_host(host):
        return True
    return int(port) in listening_ports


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
