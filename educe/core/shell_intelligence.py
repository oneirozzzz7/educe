"""
Shell Intelligence — 平台自适应命令重写 + 常见失败自动修复

在执行前重写平台特定语法，执行后检测常见错误模式并自动重试。
不回 LLM，零延迟修复。
"""
from __future__ import annotations

import logging
import platform
import re

log = logging.getLogger("educe.shell_intel")

_IS_MACOS = platform.system() == "Darwin"


# ═══ 执行前：平台特定命令重写 ═══

_MACOS_REWRITES: list[tuple[re.Pattern, str]] = [
    # find -printf not available on macOS
    (re.compile(r"find (.+?) -printf"), r"find \1 -print"),
    # readlink -f not available on macOS (use python)
    (re.compile(r"readlink -f (.+)"), r'python3 -c "import os; print(os.path.realpath(\'\1\'))"'),
    # sed -i without '' fails on macOS
    (re.compile(r"sed -i ([^'\"]\S*)"), r"sed -i '' \1"),
    # grep -P (PCRE) not available on macOS, use -E
    (re.compile(r"grep -([a-zA-Z]*)P"), r"grep -\1E"),
    # timeout command (use gtimeout on macOS if available, else skip)
    (re.compile(r"^timeout (\d+)"), r"gtimeout \1 2>/dev/null ||"),
    # free -h not available on macOS
    (re.compile(r"\bfree -[hm]\b"), "sysctl -n hw.memsize | awk '{print $0/1024/1024/1024 \" GB\"}'"),
    # lscpu not available
    (re.compile(r"\blscpu\b"), "sysctl -n machdep.cpu.brand_string"),
]

_LINUX_REWRITES: list[tuple[re.Pattern, str]] = []


def rewrite_for_platform(cmd: str) -> str:
    """Rewrite command for current platform. Returns original if no rewrite needed."""
    rewrites = _MACOS_REWRITES if _IS_MACOS else _LINUX_REWRITES
    original = cmd
    for pattern, replacement in rewrites:
        cmd = pattern.sub(replacement, cmd)
    if cmd != original:
        log.info("shell_intel | rewrite: %s → %s", original[:60], cmd[:60])
    return cmd


# ═══ 执行后：常见失败模式自动修复 ═══

_AUTO_FIXES: list[tuple[str, callable]] = [
    # find: unknown predicate (e.g. --exclude-dir used with find)
    ("find: unknown predicate",
     lambda cmd, _: re.sub(r"--exclude-dir=\{[^}]+\}", "", cmd)),
    ("find: --exclude-dir",
     lambda cmd, _: re.sub(r"--exclude-dir=\S+", "", cmd).replace("--exclude-dir", "")),

    # Permission denied flood — add 2>/dev/null
    ("Permission denied",
     lambda cmd, stderr: cmd + " 2>/dev/null" if "2>/dev/null" not in cmd and stderr.count("Permission denied") > 2 else None),

    # xargs: unterminated quote — add -0 or use -I
    ("xargs: unterminated quote",
     lambda cmd, _: cmd.replace("| xargs ", "| xargs -I{} ") if "-print0" not in cmd else cmd.replace("| xargs ", "| xargs -0 ")),

    # grep: invalid option -- P (macOS)
    ("invalid option -- P",
     lambda cmd, _: cmd.replace("grep -P", "grep -E")),

    # command not found — try common alternatives
    ("command not found: timeout",
     lambda cmd, _: cmd.replace("timeout ", "# ")),
    ("command not found: realpath",
     lambda cmd, _: cmd.replace("realpath ", "python3 -c \"import os,sys; print(os.path.realpath(sys.argv[1]))\" ")),
]


def try_auto_fix(cmd: str, exit_code: int, stderr: str) -> str | None:
    """Try to auto-fix a failed command. Returns fixed command or None."""
    if exit_code == 0:
        return None
    stderr_lower = stderr.lower()
    for trigger, fixer in _AUTO_FIXES:
        if trigger.lower() in stderr_lower:
            fixed = fixer(cmd, stderr)
            if fixed and fixed != cmd:
                log.info("shell_intel | auto-fix: trigger='%s' | %s → %s",
                         trigger[:30], cmd[:40], fixed[:40])
                return fixed
    return None
