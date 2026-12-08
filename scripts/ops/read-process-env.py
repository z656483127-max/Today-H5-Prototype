# -*- coding: utf-8 -*-
"""read-process-env.py — 只读读取运行中进程 env 里的指定键（Windows PEB ReadProcessMemory）。

用途：D-P0 运行态开关固化的"启动后校验"最硬证据——直接读 3803 进程真实 env，
确认 8 个开关确实是注入后的值，而不是脚本"以为"注入的值。

安全边界：
  - 只读：OpenProcess(PROCESS_QUERY_INFORMATION|PROCESS_VM_READ) + ReadProcessMemory；
    不注入、不修改、不挂起目标；
  - 不落盘：不写任何 env 快照文件（对比 C:/todaycap/beta-watch/capture-env.py 会写全量快照）；
  - 只输出 --keys 指定的键；其它 env（含密钥）一律不打印、不返回。

用法：
  python read-process-env.py --pid 12345 --keys TCK_CARD,TCK_PREGEN,QA_CARD_V2

输出（stdout 单行 JSON）：
  {"ok": true, "pid": 12345, "envKeyCount": 115, "keys": {...}, "missing": [...],
   "captureMethod": "PEB ReadProcessMemory (read-only)"}
失败：exit 2/3/4，stderr 输出原因。
"""
import argparse
import ctypes
import json
import sys

k32 = ctypes.WinDLL("kernel32", use_last_error=True)
ntdll = ctypes.WinDLL("ntdll", use_last_error=True)


class PROCESS_BASIC_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("Reserved1", ctypes.c_void_p),
        ("PebBaseAddress", ctypes.c_void_p),
        ("Reserved2", ctypes.c_void_p * 2),
        ("UniqueProcessId", ctypes.c_void_p),
        ("Reserved3", ctypes.c_void_p),
    ]


PROCESS_QUERY_INFORMATION = 0x0400
PROCESS_VM_READ = 0x0010


def open_proc(pid):
    h = k32.OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, False, pid)
    if not h:
        raise SystemExit("OpenProcess(pid=%d) failed err=%s" % (pid, ctypes.get_last_error()))
    return h


def read_mem(h, addr, size):
    buf = ctypes.create_string_buffer(size)
    got = ctypes.c_size_t(0)
    ok = k32.ReadProcessMemory(h, ctypes.c_void_p(addr), buf, size, ctypes.byref(got))
    if not ok:
        return None
    return buf.raw[: got.value]


def read_env_block(h, env_ptr):
    """环境块读取：先按 EnvironmentSize，失败后逐级降尺寸（同 capture-env.py 口径）。"""
    for size in (65536, 32768, 16384, 8192, 4096, 2048):
        raw = read_mem(h, env_ptr, size)
        if raw is None:
            continue
        idx = raw.find(b"\x00\x00\x00\x00")  # UTF-16-LE 的双 NUL 终止
        if idx != -1:
            raw = raw[: idx + 2]
        return raw
    return None


def parse_env(raw):
    env = {}
    if not raw:
        return env
    text = raw.decode("utf-16-le", "replace")
    for item in text.split("\x00"):
        if not item or "=" not in item:
            continue
        k, v = item.split("=", 1)
        env[k] = v
    return env


def ustr(h, params, offset):
    length = int.from_bytes(params[offset:offset + 2], "little")
    bufptr = int.from_bytes(params[offset + 8:offset + 16], "little")
    if bufptr == 0 or length == 0:
        return ""
    raw = read_mem(h, bufptr, length + 2) or b""
    return raw.decode("utf-16-le", "replace").rstrip("\x00")


def read_process_env(pid):
    h = open_proc(pid)
    try:
        pebi = PROCESS_BASIC_INFORMATION()
        status = ntdll.NtQueryInformationProcess(h, 0, ctypes.byref(pebi), ctypes.sizeof(pebi), None)
        if status != 0:
            raise SystemExit("NtQueryInformationProcess status=%s" % status)
        peb = read_mem(h, pebi.PebBaseAddress, 0x100)
        if not peb:
            raise SystemExit("read PEB failed")
        params = read_mem(h, int.from_bytes(peb[0x20:0x28], "little"), 0x400)
        if not params:
            raise SystemExit("read RTL_USER_PROCESS_PARAMETERS failed")
        env_ptr = int.from_bytes(params[0x80:0x88], "little")
        env_size = 0
        if len(params) >= 0x3F8:
            env_size = int.from_bytes(params[0x3F0:0x3F8], "little")
        raw = read_mem(h, env_ptr, env_size) if 0 < env_size < 1024 * 1024 else None
        if raw is None:
            raw = read_env_block(h, env_ptr)
    finally:
        k32.CloseHandle(h)
    return parse_env(raw)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pid", type=int, required=True)
    ap.add_argument("--keys", required=True, help="逗号分隔的 env 键名（只返回这些键）")
    args = ap.parse_args()

    keys = [k.strip() for k in args.keys.split(",") if k.strip()]
    if not keys:
        raise SystemExit("--keys 为空")

    env = read_process_env(args.pid)
    if len(env) < 5:
        raise SystemExit("env parse too small (%d keys) —— 拒绝输出脏结果" % len(env))
    if not any(k.lower() == "path" for k in env) or not any(k.lower() == "systemroot" for k in env):
        raise SystemExit("env 自检失败：缺少 Path/SystemRoot，拒绝输出")

    out = {
        "ok": True,
        "pid": args.pid,
        "envKeyCount": len(env),
        "keys": {},
        "missing": [],
        "captureMethod": "PEB ReadProcessMemory (read-only: OpenProcess QUERY|VM_READ)",
    }
    for k in keys:
        if k in env:
            out["keys"][k] = env[k]
        else:
            out["missing"].append(k)
    print(json.dumps(out, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
