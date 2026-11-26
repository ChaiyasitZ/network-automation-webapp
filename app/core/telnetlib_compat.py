"""Python 3.13+ compatibility shim for legacy Netmiko versions (<4.4) expecting stdlib 'telnetlib'."""

import select
import socket
import sys
import time
from typing import Callable, Optional

TELNET_PORT = 23

IAC = bytes([255])
DONT = bytes([254])
DO = bytes([253])
WONT = bytes([252])
WILL = bytes([251])
theNULL = bytes([0])

SE = bytes([240])
NOP = bytes([241])
DM = bytes([242])
BRK = bytes([243])
IP = bytes([244])
AO = bytes([245])
AYT = bytes([246])
EC = bytes([247])
EL = bytes([248])
GA = bytes([249])
SB = bytes([250])

BINARY = bytes([0])
ECHO = bytes([1])
SGA = bytes([3])
TTYPE = bytes([24])
NAWS = bytes([31])
LINEMODE = bytes([34])


class Telnet:
    """Minimal RFC 854 Telnet client compatible with Netmiko's telnet transport on Python 3.13+."""

    def __init__(
        self,
        host: Optional[str] = None,
        port: int = 0,
        timeout: object = socket._GLOBAL_DEFAULT_TIMEOUT,  # type: ignore[attr-defined]
    ) -> None:
        self.host = host
        self.port = port or TELNET_PORT
        self.timeout = timeout
        self.sock: Optional[socket.socket] = None
        self.eof = False
        self._buf = bytearray()
        self.option_callback: Optional[Callable[..., None]] = None
        if host is not None:
            self.open(host, port, timeout)

    def open(
        self,
        host: str,
        port: int = 0,
        timeout: object = socket._GLOBAL_DEFAULT_TIMEOUT,  # type: ignore[attr-defined]
    ) -> None:
        self.eof = False
        self.host = host
        self.port = port or TELNET_PORT
        self.timeout = timeout
        self.sock = socket.create_connection((host, self.port), timeout)  # type: ignore[arg-type]

    def set_option_negotiation_callback(self, callback: Optional[Callable[..., None]]) -> None:
        self.option_callback = callback

    def get_socket(self) -> Optional[socket.socket]:
        return self.sock

    def fileno(self) -> int:
        if self.sock is None:
            raise ValueError("Telnet socket is closed.")
        return self.sock.fileno()

    def write(self, buffer: bytes) -> None:
        if self.sock is None:
            raise OSError("Telnet connection is closed.")
        if IAC in buffer:
            buffer = buffer.replace(IAC, IAC + IAC)
        self.sock.sendall(buffer)

    def _process_raw(self, raw: bytes) -> None:
        i = 0
        n = len(raw)
        while i < n:
            b = raw[i : i + 1]
            if b != IAC:
                if b != theNULL:
                    self._buf.extend(b)
                i += 1
                continue
            if i + 1 >= n:
                break
            cmd = raw[i + 1 : i + 2]
            if cmd == IAC:
                self._buf.extend(IAC)
                i += 2
            elif cmd in (DO, DONT, WILL, WONT):
                if i + 2 < n:
                    opt = raw[i + 2 : i + 3]
                    if self.option_callback and self.sock:
                        self.option_callback(self.sock, cmd, opt)
                    elif self.sock:
                        if cmd == DO:
                            self.sock.sendall(IAC + WONT + opt)
                        elif cmd == WILL:
                            self.sock.sendall(IAC + DONT + opt)
                    i += 3
                else:
                    break
            elif cmd == SB:
                end_idx = raw.find(IAC + SE, i + 2)
                if end_idx == -1:
                    break
                i = end_idx + 2
            else:
                i += 2

    def _fill_nonblocking(self) -> None:
        if self.sock is None or self.eof:
            return
        while True:
            rdy, _, _ = select.select([self.sock], [], [], 0.0)
            if not rdy:
                break
            chunk = self.sock.recv(4096)
            if not chunk:
                self.eof = True
                break
            self._process_raw(chunk)

    def read_very_eager(self) -> bytes:
        self._fill_nonblocking()
        out = bytes(self._buf)
        self._buf.clear()
        if not out and self.eof:
            raise EOFError("Telnet connection closed")
        return out

    def read_eager(self) -> bytes:
        return self.read_very_eager()

    def read_until(self, match: bytes, timeout: Optional[float] = None) -> bytes:
        deadline = (time.monotonic() + timeout) if timeout is not None else None
        while True:
            idx = self._buf.find(match)
            if idx != -1:
                end = idx + len(match)
                out = bytes(self._buf[:end])
                del self._buf[:end]
                return out
            if self.eof or self.sock is None:
                out = bytes(self._buf)
                self._buf.clear()
                return out
            wait = 0.1 if deadline is None else max(0.0, min(0.1, deadline - time.monotonic()))
            if deadline is not None and time.monotonic() >= deadline:
                out = bytes(self._buf)
                self._buf.clear()
                return out
            rdy, _, _ = select.select([self.sock], [], [], wait)
            if rdy:
                chunk = self.sock.recv(4096)
                if not chunk:
                    self.eof = True
                else:
                    self._process_raw(chunk)

    def close(self) -> None:
        sock = self.sock
        self.sock = None
        self.eof = True
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass


def ensure_telnetlib_compat() -> None:
    if "telnetlib" not in sys.modules:
        try:
            import telnetlib  # noqa: F401
        except ModuleNotFoundError:
            sys.modules["telnetlib"] = sys.modules[__name__]
