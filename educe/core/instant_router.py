"""
Instant Router — 零 LLM 快速路径

对已知模式的信息查询，直接执行预定义命令+格式化结果。
从 5-8s → 200-400ms。
"""
from __future__ import annotations

import asyncio
import logging
import platform
import re
import time
from dataclasses import dataclass
from typing import Callable

log = logging.getLogger("educe.instant")


@dataclass
class InstantRoute:
    patterns: list[str]
    commands: list[str]
    formatter: Callable[[list[str]], str]
    description: str = ""


def _fmt_sysinfo(outputs: list[str]) -> str:
    cpu = outputs[0].strip() if outputs[0] else "unknown"
    mem_bytes = int(outputs[1].strip()) if outputs[1].strip().isdigit() else 0
    mem_gb = round(mem_bytes / (1024**3), 1) if mem_bytes else "?"
    disk = outputs[2].strip() if outputs[2] else ""
    os_info = " ".join(outputs[3].strip().split()) if outputs[3] else ""
    lines = [
        f"**CPU**: {cpu}",
        f"**内存**: {mem_gb} GB",
    ]
    if disk:
        disk_lines = disk.split("\n")
        for dl in disk_lines[1:]:
            parts = dl.split()
            cap_idx = next((i for i, p in enumerate(parts) if "%" in p and p[0].isdigit()), None)
            if cap_idx and cap_idx > 1:
                avail = parts[cap_idx - 1]
                size = parts[1]
                cap = parts[cap_idx]
                lines.append(f"**磁盘**: {avail} 可用 / {size} 总计 ({cap} 已用)")
                break
    if os_info:
        lines.append(f"**系统**: {os_info}")
    return "\n".join(lines)


def _fmt_time(outputs: list[str]) -> str:
    return outputs[0].strip() if outputs[0] else "无法获取时间"


def _fmt_ip(outputs: list[str]) -> str:
    raw = outputs[0].strip()
    ips = re.findall(r"inet (\d+\.\d+\.\d+\.\d+)", raw)
    ips = [ip for ip in ips if not ip.startswith("127.")]
    if ips:
        return f"本机 IP: {', '.join(ips)}"
    return "未检测到有效 IP 地址"


def _fmt_disk(outputs: list[str]) -> str:
    raw = outputs[0].strip()
    lines = raw.split("\n")
    if len(lines) < 2:
        return raw
    result = []
    for line in lines[1:]:
        parts = line.split()
        if len(parts) < 5:
            continue
        fs = parts[0]
        if any(skip in fs for skip in ["/dev/loop", "tmpfs", "devtmpfs", "devfs", "map "]):
            continue
        # Find "Capacity" or "%"-containing column
        cap_idx = next((i for i, p in enumerate(parts) if "%" in p and p[0].isdigit()), None)
        if cap_idx is None:
            continue
        # macOS: Size Used Avail Capacity ... Mounted
        # Linux: Size Used Avail Use% Mounted
        mount = parts[-1]
        if mount in ["/dev", "/System/Volumes/VM", "/System/Volumes/Preboot"]:
            continue
        size = parts[1] if len(parts) > 1 else "?"
        avail = parts[cap_idx - 1] if cap_idx > 0 else "?"
        cap = parts[cap_idx]
        result.append(f"- **{mount}**: {avail} 可用 / {size} 总计 ({cap})")
    return "\n".join(result) if result else raw


def _fmt_du(outputs: list[str]) -> str:
    raw = outputs[0].strip()
    if raw:
        parts = raw.split()
        if parts:
            return f"当前目录占用: **{parts[0]}**"
    return "无法获取目录大小"


def _fmt_git_status(outputs: list[str]) -> str:
    branch = outputs[0].strip() if outputs[0] else "unknown"
    status = outputs[1].strip() if outputs[1] else ""
    log_text = outputs[2].strip() if outputs[2] else ""
    lines = [f"**分支**: {branch}"]
    if status:
        changed = len([l for l in status.split("\n") if l.strip()])
        lines.append(f"**变更文件**: {changed} 个")
    if log_text:
        lines.append(f"**最近提交**:\n{log_text}")
    return "\n".join(lines)


def _fmt_processes(outputs: list[str]) -> str:
    raw = outputs[0].strip() if outputs[0] else ""
    if raw:
        return f"CPU 占用最高的进程:\n```\n{raw}\n```"
    return "无法获取进程信息"


def _build_routes() -> list[InstantRoute]:
    is_mac = platform.system() == "Darwin"

    routes = [
        InstantRoute(
            patterns=["电脑配置", "系统信息", "system info", "硬件信息", "机器配置",
                      "什么系统", "看看配置", "查看配置", "看下配置"],
            commands=[
                "sysctl -n machdep.cpu.brand_string 2>/dev/null || lscpu 2>/dev/null | grep 'Model name' | cut -d: -f2",
                "sysctl -n hw.memsize 2>/dev/null || grep MemTotal /proc/meminfo 2>/dev/null | awk '{print $2*1024}'",
                "/bin/df -h / 2>/dev/null || df -h / 2>/dev/null",
                "sw_vers -productName 2>/dev/null && echo ' ' && sw_vers -productVersion 2>/dev/null || cat /etc/os-release 2>/dev/null | grep PRETTY_NAME | cut -d= -f2",
            ],
            formatter=_fmt_sysinfo,
            description="system info",
        ),
        InstantRoute(
            patterns=["几点了", "现在时间", "what time", "当前时间", "几号", "星期几",
                      "今天几号", "什么日期", "哪一天", "今天是", "现在几点", "几点钟"],
            commands=["date '+%Y-%m-%d %H:%M:%S %A'"],
            formatter=_fmt_time,
            description="current time",
        ),
        InstantRoute(
            patterns=["ip地址", "my ip", "本机ip", "ip是什么", "网络地址"],
            commands=["ifconfig 2>/dev/null || ip addr show 2>/dev/null"],
            formatter=_fmt_ip,
            description="local IP",
        ),
        InstantRoute(
            patterns=["磁盘空间", "disk space", "磁盘使用", "硬盘空间", "还有多少空间"],
            commands=["/bin/df -h 2>/dev/null || df -h 2>/dev/null"],
            formatter=_fmt_disk,
            description="disk space",
        ),
        InstantRoute(
            patterns=["目录大小", "文件夹大小", "占了多少空间", "占多大", "目录占", "有多大", "多大空间", "目录多大"],
            commands=["du -sh . 2>/dev/null"],
            formatter=_fmt_du,
            description="directory size",
        ),
        InstantRoute(
            patterns=["git状态", "git status", "仓库状态", "分支"],
            commands=[
                "git branch --show-current 2>/dev/null",
                "git status --short 2>/dev/null",
                "git log --oneline -5 2>/dev/null",
            ],
            formatter=_fmt_git_status,
            description="git status",
        ),
        InstantRoute(
            patterns=["cpu占用", "进程", "什么在跑", "top进程"],
            commands=["ps aux --sort=-%cpu 2>/dev/null | head -8 || ps aux -r | head -8"],
            formatter=_fmt_processes,
            description="top processes",
        ),
    ]
    return routes


_ROUTES: list[InstantRoute] | None = None


def _get_routes() -> list[InstantRoute]:
    global _ROUTES
    if _ROUTES is None:
        _ROUTES = _build_routes()
    return _ROUTES


def match_instant(user_input: str) -> InstantRoute | None:
    """Match user input to an instant route. Returns None if no match.

    Only matches when the input is a short, direct query focused on a single known pattern.
    Pattern must represent a significant portion of the input (>= 1/3).
    """
    text = user_input.lower().strip()

    for route in _get_routes():
        for p in route.patterns:
            if p in text:
                # Pattern must be a significant portion of the input
                if len(p) >= len(text) / 3:
                    return route
    return None


async def execute_instant(route: InstantRoute) -> str:
    """Execute an instant route and return formatted result."""
    outputs = []
    for cmd in route.commands:
        try:
            proc = await asyncio.create_subprocess_shell(
                cmd,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
            stdout, _ = await asyncio.wait_for(proc.communicate(), timeout=5)
            outputs.append(stdout.decode("utf-8", errors="replace"))
        except (asyncio.TimeoutError, Exception):
            outputs.append("")
    return route.formatter(outputs)
