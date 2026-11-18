# -*- coding: utf-8 -*-
"""
通用命令行 --help 输出解析器 (CLI Help Output Parser)
兼容 argparse、Click/Typer、Clap/Cobra/Go 及 Rich 框线终端格式的参数与子命令提取。
"""

import re
from typing import Any, Dict, List, Optional, Tuple

_ANSI_ESCAPE_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
_RICH_BOX_HEADER_RE = re.compile(r"^\s*[╭┌][─━\-]+\s*([^─━│╮┐]+?)\s*[─━\-]+[╮┐]\s*$")
_BOX_BORDER_LINE_RE = re.compile(r"^\s*[╭╰├└┌┐┘┤─━|+\\-]{3,}\s*$")
_PLAIN_SECTION_HEADER_RE = re.compile(
    r"^\s*([A-Za-z][A-Za-z0-9 _/\-]{1,40}|[\u4e00-\u9fff]{2,12})\s*:\s*$"
)
_UPPER_SECTION_HEADER_RE = re.compile(r"^\s*([A-Z][A-Z0-9 _/\-]{2,32})\s*$")
_FLAG_TOKEN_RE = re.compile(
    r"^(--(?:\[no-\])?[a-zA-Z0-9][a-zA-Z0-9_.\-]*|-[a-zA-Z][a-zA-Z0-9_.\-]+|-[a-zA-Z0-9?])"
)
_GO_TYPE_WORDS = frozenset({
    "int", "int64", "int32", "uint", "uint64", "uint32",
    "string", "bool", "float64", "float32", "duration",
})
_NON_COMMAND_TOKENS = frozenset({
    "usage", "options", "flags", "arguments", "commands",
    "subcommands", "note", "notes", "example", "examples",
})


def _make_subcommand_item(cmd_name: str, display: str = "", desc: str = "") -> Dict[str, Any]:
    return {
        "kind": "subcommand",
        "short": "",
        "long": "",
        "flag": cmd_name,
        "takes_value": False,
        "value_hint": "",
        "display": display or cmd_name,
        "desc": desc or "CLI 子命令",
        "recommended": False,
        "source": "help_probe",
    }


def _clean_help_line(raw_line: str) -> Tuple[str, Optional[str]]:
    """剥离 ANSI 控制符与 Rich/ASCII 边框，同时识别框线标题"""
    line = _ANSI_ESCAPE_RE.sub("", raw_line or "").rstrip()
    m_box_hdr = _RICH_BOX_HEADER_RE.match(line)
    if m_box_hdr:
        return "", m_box_hdr.group(1).strip()
    if _BOX_BORDER_LINE_RE.match(line):
        return "", None
    if line.lstrip().startswith("│") and line.rstrip().endswith("│"):
        return line.strip()[1:-1].rstrip(), None
    return line, None


def _detect_help_section(line: str, box_title: Optional[str] = None) -> Optional[str]:
    """识别 --help 输出中的分区类型: commands | positional | options | ignore"""
    title = box_title or ""
    if not title:
        m_plain = _PLAIN_SECTION_HEADER_RE.match(line)
        if m_plain:
            title = m_plain.group(1).strip()
        else:
            m_upper = _UPPER_SECTION_HEADER_RE.match(line)
            if m_upper:
                title = m_upper.group(1).strip()
    if not title:
        return None

    low = re.sub(r"\s+", " ", title.strip().lower())
    if re.match(r"^(?:(?:available|sub)\s*)?(?:commands?|subcommands?)$|^子命令$|^可用命令$", low):
        return "commands"
    if re.match(r"^positional\s+arguments?$", low):
        return "positional"
    if re.match(r"^(?:optional\s+)?(?:options?|flags?|arguments?)$|^(?:可选|命令行)?(?:选项|参数)$", low):
        return "options"
    if re.match(r"^(?:usage|examples?|environment(?:\s+variables?)?|notes?)$|^用法$|^示例$", low):
        return "ignore"
    return None


def _consume_cli_value_hint(rest: str) -> Tuple[str, str]:
    """从参数后剩余文本中提取值占位符 (如 =PORT / <FILE> / [N] / {a,b} / INTEGER)"""
    if not rest:
        return "", ""
    m_eq = re.match(r"^=(<[^>]+>|\[[^\]]+\]|\{[^}]+\}|[^\s,|/]+)(.*)$", rest)
    if m_eq:
        return m_eq.group(1).strip(), m_eq.group(2)

    m_opt_eq = re.match(r"^(\[=[^\]]+\])(.*)$", rest)
    if m_opt_eq:
        return m_opt_eq.group(1).strip(), m_opt_eq.group(2)

    ws_m = re.match(r"^(\s+)(.*)$", rest)
    if not ws_m:
        return "", rest
    ws, tail = ws_m.group(1), ws_m.group(2)

    m_br = re.match(r"^(<[^>]+>|\{[^}]+\})(.*)$", tail)
    if m_br and (len(ws) == 1 or re.match(r"^(?:\s*$|[,|/]\s*-|\s{2,})", m_br.group(2))):
        return m_br.group(1).strip(), m_br.group(2)

    m_sq = re.match(r"^(\[[^\]]+\])(.*)$", tail)
    if m_sq:
        bracket_val = m_sq.group(1)
        if ":" not in bracket_val and bracket_val.lower() not in ("[required]", "[optional]"):
            if len(ws) == 1 or re.match(r"^(?:\s*$|[,|/]\s*-|\s{2,})", m_sq.group(2)):
                return bracket_val.strip(), m_sq.group(2)

    m_word = re.match(r"^([A-Za-z][A-Za-z0-9_.\-]{0,30})(?=$|[\s,|/])(.*)$", tail)
    if m_word:
        cand, after = m_word.group(1), m_word.group(2)
        is_all_caps = cand.isupper() and any(ch.isalpha() for ch in cand)
        is_go_type = cand.lower() in _GO_TYPE_WORDS
        if len(ws) == 1 and (is_all_caps or is_go_type):
            if not after.strip() or re.match(r"^(?:\s*[,|/]\s*-|\s{2,})", after):
                return cand, after
        elif len(ws) >= 2 and is_all_caps and len(cand) >= 2:
            if not after.strip() or re.match(r"^\s{2,}", after):
                return cand, after

    return "", rest


def _parse_option_line(line: str) -> Optional[Dict[str, Any]]:
    """解析单行 CLI Flag 定义，兼容短参/长参互换、=赋值、枚举、Click/Typer/Clap/Go 风格"""
    stripped = line.lstrip()
    if not stripped or not stripped.startswith("-"):
        return None
    if stripped.startswith("-- ") or stripped == "--" or stripped.startswith("- "):
        return None

    if not _FLAG_TOKEN_RE.match(stripped):
        return None

    tokens: List[Tuple[str, str]] = []
    rest = stripped
    while True:
        m_tok = _FLAG_TOKEN_RE.match(rest)
        if not m_tok:
            break
        raw_flag = m_tok.group(1)
        rest = rest[m_tok.end():]
        hint, rest = _consume_cli_value_hint(rest)
        tokens.append((raw_flag, hint))

        # 判断紧随其后是否为别名分隔符 (, / | 或双空格接另一短/长参数)
        m_sep = re.match(r"^(\s*(?:,|/|\|)\s*)(?=-)", rest)
        if m_sep:
            rest = rest[m_sep.end():]
            continue
        m_space_sep = re.match(r"^(\s{1,4})(?=--?[a-zA-Z0-9])", rest)
        if m_space_sep and not hint:
            rest = rest[m_space_sep.end():]
            continue
        break

    if not tokens:
        return None

    # 单横杠多字符参数 (如 Go -port int) 若既无 hint、无别名且无 >=2 空格描述，则视为非合法参数行
    if len(tokens) == 1 and tokens[0][0].startswith("-") and not tokens[0][0].startswith("--") and len(tokens[0][0]) > 2:
        if not tokens[0][1] and rest and not re.match(r"^\s{2,}|\t", rest):
            return None

    short_flag = ""
    long_flag = ""
    value_hint = ""
    display_parts: List[str] = []
    for raw_f, h in tokens:
        clean_f = raw_f.replace("[no-]", "") if raw_f.startswith("--[no-]") else raw_f
        if raw_f.startswith("--"):
            if not long_flag:
                long_flag = clean_f
        elif not short_flag:
            short_flag = clean_f
        if h and not value_hint:
            value_hint = h
        display_parts.append(f"{raw_f} {h}".strip() if h else raw_f)

    flag_to_use = short_flag or long_flag
    if not flag_to_use:
        return None

    return {
        "kind": "option",
        "short": short_flag,
        "long": long_flag,
        "flag": flag_to_use,
        "takes_value": bool(value_hint),
        "value_hint": value_hint,
        "display": ", ".join(display_parts),
        "desc": rest.strip(),
        "recommended": False,
        "source": "help_probe",
    }


def _parse_subcommand_line(line: str) -> Optional[Dict[str, Any]]:
    """解析 Commands / Subcommands 分区下的子命令条目"""
    stripped = line.lstrip()
    if not stripped or stripped.startswith("-"):
        return None
    indent = len(line) - len(stripped)
    if indent == 0 or indent > 12:
        return None

    m = re.match(
        r"^([a-zA-Z0-9][a-zA-Z0-9_.:/\-]*(?:,\s*[a-zA-Z0-9_.\-]+)?)(?:\s+(?:\[[^\]]+\]|<[^>]+>))?(?:\s{2,}|\t+)(.+)$",
        stripped,
    )
    if not m:
        return None

    raw_names = m.group(1).strip()
    desc = m.group(2).strip()
    primary = raw_names.split(",")[0].strip()
    if not primary or primary.lower() in _NON_COMMAND_TOKENS:
        return None
    return _make_subcommand_item(primary, display=raw_names, desc=desc)


def _flush_pending_subcommands(pending: List[str], seen: set, results: List[Dict[str, Any]]) -> None:
    for cmd_name in pending:
        if cmd_name not in seen:
            seen.add(cmd_name)
            results.append(_make_subcommand_item(cmd_name))
    pending.clear()


def parse_cli_help_text(help_text: str) -> List[Dict[str, Any]]:
    """通用命令行 --help 文本解析器，兼容 argparse、Click/Typer、Clap/Cobra/Go 及子命令提取"""
    results: List[Dict[str, Any]] = []
    if not help_text:
        return results

    cleaned_lines: List[Tuple[str, Optional[str]]] = [
        _clean_help_line(ln) for ln in help_text.strip().splitlines()
    ]
    current_section: Optional[str] = None
    in_subparser_enum = False
    pending_enum_cmds: List[str] = []
    seen_commands = set()

    i = 0
    while i < len(cleaned_lines):
        line, box_title = cleaned_lines[i]
        detected_sec = _detect_help_section(line, box_title=box_title)
        if detected_sec is not None:
            _flush_pending_subcommands(pending_enum_cmds, seen_commands, results)
            current_section = detected_sec
            in_subparser_enum = False
            i += 1
            continue

        if not line.strip():
            i += 1
            continue

        if current_section in ("commands", "positional"):
            m_enum = re.match(
                r"^\s*\{([a-zA-Z0-9_.\-]+(?:\s*,\s*[a-zA-Z0-9_.\-]+)+)\}(?:\s+(.*))?$",
                line,
            )
            if m_enum:
                in_subparser_enum = True
                pending_enum_cmds = [c.strip() for c in m_enum.group(1).split(",") if c.strip()]
                i += 1
                continue

        if current_section == "commands" or (current_section == "positional" and in_subparser_enum):
            sub_item = _parse_subcommand_line(line)
            if sub_item:
                cmd_key = sub_item["flag"]
                if cmd_key in pending_enum_cmds:
                    pending_enum_cmds.remove(cmd_key)
                if cmd_key not in seen_commands:
                    seen_commands.add(cmd_key)
                    results.append(sub_item)
                i += 1
                continue

        if current_section != "ignore":
            opt_item = _parse_option_line(line)
            if opt_item:
                desc = opt_item["desc"]
                if not desc:
                    desc_lines: List[str] = []
                    while i + 1 < len(cleaned_lines):
                        next_l, next_box = cleaned_lines[i + 1]
                        if _detect_help_section(next_l, box_title=next_box) is not None:
                            break
                        if not next_l.strip():
                            if desc_lines:
                                break
                            i += 1
                            continue
                        if _parse_option_line(next_l):
                            break
                        if current_section == "commands" and _parse_subcommand_line(next_l):
                            break
                        desc_lines.append(next_l.strip())
                        i += 1
                    desc = " ".join(desc_lines)
                else:
                    while i + 1 < len(cleaned_lines):
                        next_l, next_box = cleaned_lines[i + 1]
                        if _detect_help_section(next_l, box_title=next_box) is not None:
                            break
                        if (
                            next_l.strip()
                            and not _parse_option_line(next_l)
                            and len(next_l) - len(next_l.lstrip()) >= 6
                        ):
                            desc += " " + next_l.strip()
                            i += 1
                        else:
                            break

                opt_item["desc"] = desc or "命令行参数"
                results.append(opt_item)

        i += 1

    _flush_pending_subcommands(pending_enum_cmds, seen_commands, results)
    return results

