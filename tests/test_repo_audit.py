# -*- coding: utf-8 -*-
"""仓库架构审计与文档一致性守卫单元测试。"""

import importlib.util
import sys
import tempfile
import unittest
from pathlib import Path
from types import ModuleType
from typing import List


def _load_audit_repo_module() -> ModuleType:
    """从项目 skill 脚本路径动态加载 audit_repo 模块。"""
    repo_root = Path(__file__).resolve().parent.parent
    script_path = repo_root / ".agents" / "skills" / "gab-architecture-audit" / "scripts" / "audit_repo.py"
    spec = importlib.util.spec_from_file_location("gab_audit_repo", script_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"无法加载审计脚本: {script_path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules["gab_audit_repo"] = module
    spec.loader.exec_module(module)
    return module


AUDIT_MOD = _load_audit_repo_module()


class TestRepoDocsConsistency(unittest.TestCase):
    """验证 audit_repo.check_docs_consistency 的正向通过与漂移拦截能力。"""

    def test_clean_docs_pass_without_errors(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            specs = root / "gab" / "adapters" / "specs"
            specs.mkdir(parents=True)
            (specs / "maafgo.yml").write_text("adapter_id: maafgo\n", encoding="utf-8")
            (specs / "maagf2.yml").write_text("adapter_id: maagf2\n", encoding="utf-8")

            (root / "README.md").write_text(
                "| `maafgo.yml` | ok |\n| `maagf2.yml` | ok |\n"
                "下载 `GameAutomationBox_vX.Y.Z.zip`\n"
                "`py scripts/bump_version.py X.Y.Z --dry-run`\n"
                "自动化单元测试套件（Python `unittest`）\n",
                encoding="utf-8",
            )
            docs_dir = root / "docs"
            docs_dir.mkdir()
            (docs_dir / "WORKFLOW_GUIDE.md").write_text(
                "运行 `py scripts/bump_version.py X.Y.Z` 同步更新 5 处版本号文件。\n",
                encoding="utf-8",
            )

            errors: List[str] = []
            AUDIT_MOD.check_docs_consistency(errors, root_dir=root)
            self.assertEqual(errors, [])

    def test_detects_missing_adapter_and_hardcoded_drift(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            specs = root / "gab" / "adapters" / "specs"
            specs.mkdir(parents=True)
            (specs / "maafgo.yml").write_text("adapter_id: maafgo\n", encoding="utf-8")
            (specs / "new_game.yml").write_text("adapter_id: new_game\n", encoding="utf-8")

            (root / "README.md").write_text(
                "| `maafgo.yml` | ok |\n"
                "下载 `GameAutomationBox_v0.5.1.zip`\n"
                "自动化单元测试套件（共 118 项测试）\n"
                "`py scripts/bump_version.py 0.5.1 --dry-run`\n",
                encoding="utf-8",
            )
            docs_dir = root / "docs"
            docs_dir.mkdir()
            (docs_dir / "WORKFLOW_GUIDE.md").write_text(
                "同步更新 4 个文件中的版本号。\n",
                encoding="utf-8",
            )

            errors: List[str] = []
            AUDIT_MOD.check_docs_consistency(errors, root_dir=root)
            joined = "\n".join(errors)
            self.assertEqual(len(errors), 5)
            self.assertIn("new_game.yml", joined)
            self.assertIn("GameAutomationBox_vX.Y.Z.zip", joined)
            self.assertIn("硬编码测试数量", joined)
            self.assertIn("bump_version.py", joined)
            self.assertIn("4 处/4 个版本号", joined)

    def test_current_repo_passes_docs_and_agents_parity(self) -> None:
        import json
        from gab.api.server import _read_app_version
        from scripts.bump_version import update_version_files

        root = Path(__file__).resolve().parent.parent
        pkg_ver = str(json.loads((root / "package.json").read_text(encoding="utf-8")).get("version") or "").strip()
        self.assertTrue(pkg_ver)
        self.assertEqual(_read_app_version(), pkg_ver)
        self.assertEqual(update_version_files(pkg_ver, dry_run=True), [])

        errors: List[str] = []
        warnings: List[str] = []
        AUDIT_MOD.check_version_parity(errors)
        AUDIT_MOD.check_python_dependencies(errors, warnings)
        AUDIT_MOD.check_agents_links(errors)
        AUDIT_MOD.check_docs_consistency(errors)
        AUDIT_MOD.check_repo_hygiene(errors)
        AUDIT_MOD.check_dependency_upper_bounds(warnings)
        self.assertEqual(errors, [])
        self.assertEqual(warnings, [])

    def test_repo_hygiene_passes_clean_layout(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "LICENSE").write_text("MIT License\n", encoding="utf-8")
            (root / "README.md").write_text("# GAB\n", encoding="utf-8")
            (root / "AGENTS.md").write_text("# Rules\n", encoding="utf-8")
            (root / "CHANGELOG.md").write_text("# Changelog\n", encoding="utf-8")
            docs_dir = root / "docs"
            docs_dir.mkdir()
            (docs_dir / "PRD.md").write_text("运行 `py scripts/build_release.py --zip`。\n", encoding="utf-8")

            errors: List[str] = []
            AUDIT_MOD.check_repo_hygiene(errors, root_dir=root)
            self.assertEqual(errors, [])

    def test_repo_hygiene_detects_missing_license_extra_root_md_and_personal_paths(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "README.md").write_text("# GAB\n", encoding="utf-8")
            (root / "NOTES.md").write_text("# Extra\n", encoding="utf-8")
            docs_dir = root / "docs"
            archive_dir = docs_dir / "archive"
            archive_dir.mkdir(parents=True)
            (docs_dir / "GUIDE.md").write_text("使用 F:\\python\\python.exe 启动。\n", encoding="utf-8")
            (archive_dir / "OLD_SPEC.md").write_text("历史路径 j:\\GameAutomationBox 已归档。\n", encoding="utf-8")

            errors: List[str] = []
            AUDIT_MOD.check_repo_hygiene(errors, root_dir=root)
            joined = "\n".join(errors)
            self.assertIn("缺少 LICENSE", joined)
            self.assertIn("NOTES.md", joined)
            self.assertIn("docs/GUIDE.md:1", joined)
            self.assertNotIn("docs/archive/OLD_SPEC.md", joined)
            self.assertEqual(len(errors), 3)

    def test_detects_unbounded_dependencies_and_spec_drift(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "pyproject.toml").write_text(
                '[project]\ndependencies = [\n  "fastapi>=0.115.0",\n  "pydantic>=2.7.0,<3.0",\n]\n',
                encoding="utf-8",
            )
            (root / "requirements.txt").write_text(
                "fastapi>=0.115.0,<1.0\npydantic>=2.7.0,<3.0\n",
                encoding="utf-8",
            )
            warnings: List[str] = []
            AUDIT_MOD.check_dependency_upper_bounds(warnings, root_dir=root)
            joined = "\n".join(warnings)
            self.assertIn("DEPS UNBOUNDED", joined)
            self.assertIn("fastapi", joined)
            self.assertIn("DEPS SPEC DRIFT", joined)


if __name__ == "__main__":
    unittest.main()
