"""
Commentary — 匠人内心独白

根据上下文（intent、episode、user_input）生成有温度的旁白。
规则模板，不调 LLM。填充 TTFT 等待期间的视觉空白。
"""
from __future__ import annotations

import random
import re


def thinking_commentary(user_input: str, has_episode: bool = False, stage: str = "") -> str:
    """Return a brief personality commentary for the thinking phase."""
    text = user_input.lower()

    # Episode recall mode
    if has_episode:
        return random.choice([
            "做过类似的，有手感了",
            "上次的经验还在，这次更快",
            "记得怎么做——直接来",
        ])

    # Build/create intent
    BUILD_WORDS = ["做", "写", "创建", "生成", "build", "make", "create"]
    if any(w in text for w in BUILD_WORDS):
        # Extract the thing being built
        thing = _extract_thing(text)
        if thing:
            return random.choice([
                f"{thing}...想好了，开始写",
                f"一个文件搞定{thing}",
                f"{thing}——加点惊喜进去",
            ])
        return random.choice([
            "想好结构了，开工",
            "一次写完，不凑合",
            "直接开始，边写边完善",
        ])

    # Query intent
    QUERY_WORDS = ["查", "看", "找", "有多少", "什么", "哪", "how", "what", "count"]
    if any(w in text for w in QUERY_WORDS):
        return random.choice([
            "查一下就知道",
            "让我看看实际数据",
            "跑个命令确认",
        ])

    # Default
    return random.choice([
        "想一下...",
        "这个我知道",
        "直接行动",
    ])


def build_done_commentary(line_count: int, file_count: int, features: list[str] | None = None) -> str:
    """Return a brief craftsman's pride line when build completes."""
    parts = []

    if line_count > 0:
        if line_count < 100:
            parts.append(f"{line_count}行，精简够用")
        elif line_count < 300:
            parts.append(f"{line_count}行，该有的都有")
        else:
            parts.append(f"{line_count}行，没一行多余的")

    if features:
        feat_str = "、".join(features[:3])
        parts.append(f"顺手加了{feat_str}")

    if not parts:
        return "搞定了"

    return "。".join(parts) + "。"


def _extract_thing(text: str) -> str:
    """Extract the core noun from a build request."""
    patterns = [
        r"做(?:一个|个)?(.{2,8}?)(?:吧|$|\s)",
        r"写(?:一个|个)?(.{2,8}?)(?:吧|$|\s)",
        r"创建(?:一个|个)?(.{2,8}?)(?:吧|$|\s)",
        r"生成(?:一个|个)?(.{2,8}?)(?:吧|$|\s)",
    ]
    for p in patterns:
        m = re.search(p, text)
        if m:
            return m.group(1).strip()
    return ""
