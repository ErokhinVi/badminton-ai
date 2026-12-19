"""Install the design tools in this checkout, without changing the user's Codex profile."""

import argparse
import json
import os
import shutil
import subprocess
import sys
import tomllib
from pathlib import Path
from urllib.request import urlopen


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
PROFILE = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
CONFIG = ROOT / ".codex/config.toml"
LOCAL = ROOT / ".agents/skills"
SKILL_DIRS = (LOCAL, Path.home() / ".agents/skills", PROFILE / "skills")
SOURCES = (
    ("greensock/gsap-skills", "aed9cfd3277740755f6bfc1155c7aa645403b760", (
        "skills/gsap-core", "skills/gsap-timeline", "skills/gsap-scrolltrigger",
        "skills/gsap-react", "skills/gsap-performance", "skills/gsap-plugins",
    )),
    ("motiondivision/ai-kit", "293de53a125d2f1626a5a315fe33d99b0b5349a6",
     ("plugins/motion/skills/motion",)),
    ("jakubantalik/transitions.dev", "bf1f19695e685540cd310192b3bd0faf27138e6c",
     ("skills/transitions-dev",)),
)
CATALOG = "motion-catalog"
CLI = HERE / "node_modules/shadcn/dist/index.js"
SERVERS = {
    "motion": {"url": "https://mcp.motion.dev"},
    "motion-lab": {
        "url": "https://motionlab.one/mcp",
        "enabled_tools": ["search_templates", "get_template", "list_categories", "check_access"],
        "startup_timeout_sec": 20,
    },
    CATALOG: {
        "command": "node",
        "args": [CLI.as_posix(), "mcp"],
        "cwd": HERE.as_posix(),
        "enabled_tools": [
            "get_project_registries", "list_items_in_registries", "search_items_in_registries",
            "view_items_in_registries", "get_item_examples_from_registries",
        ],
        "startup_timeout_sec": 20,
    },
}
EXTRA = {"url": "https://21st.dev/api/mcp", "bearer_token_env_var": "API_KEY_21ST"}


def has_skill(path):
    name = Path(path).name
    for folder in SKILL_DIRS:
        file = folder / name / "SKILL.md"
        if file.is_file():
            return f"name: {name}" in file.read_text(encoding="utf-8-sig").splitlines()
    return False


def install_skills():
    installer = PROFILE / "skills/.system/skill-installer/scripts/install-skill-from-github.py"
    for repo, ref, paths in SOURCES:
        missing = [path for path in paths if not has_skill(path)]
        if not missing:
            continue
        if not LOCAL.resolve().is_relative_to(ROOT):
            raise SystemExit("Каталог .agents/skills ведет за пределы проекта.")
        if not installer.is_file():
            raise SystemExit("Не найден skill-installer. Проверь CODEX_HOME и инструкцию в docs/design/tools.md.")
        if repo == "greensock/gsap-skills":
            with urlopen(f"https://raw.githubusercontent.com/{repo}/{ref}/LICENSE", timeout=30) as response:
                license_text = response.read()
        # Embedded Python on Windows can omit the script directory from sys.path.
        subprocess.run([
            sys.executable, "-c",
            "import runpy,sys; sys.path.insert(0,sys.argv.pop(1)); "
            "runpy.run_path(sys.argv.pop(1),run_name='__main__')",
            str(installer.parent), str(installer), "--repo", repo, "--ref", ref,
            "--dest", str(LOCAL), "--path", *missing,
        ], check=True)
        if repo == "greensock/gsap-skills":
            for path in missing:
                (LOCAL / Path(path).name / "LICENSE").write_bytes(license_text)


def servers():
    result = {}
    for file in (PROFILE / "config.toml", CONFIG):
        if file.is_file():
            data = tomllib.loads(file.read_text(encoding="utf-8-sig"))
            result.update(data.get("mcp_servers", {}))
    return result


def has_catalog(directory):
    package = directory / "node_modules/shadcn/package.json"
    if not package.is_file() or not (directory / "node_modules/shadcn/dist/index.js").is_file():
        return False
    expected = json.loads((HERE / "package.json").read_text(encoding="utf-8"))["dependencies"]["shadcn"]
    return json.loads(package.read_text(encoding="utf-8")).get("version") == expected


def install_servers():
    existing = servers()
    extra = {"21st": EXTRA} if os.getenv("API_KEY_21ST") else {}
    missing = {k: v for k, v in (SERVERS | extra).items() if k not in existing}
    local_catalog = existing.get(CATALOG, {}).get("cwd") == HERE.as_posix()
    if (CATALOG in missing or local_catalog) and not has_catalog(HERE):
        npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
        if not npm or not shutil.which("node"):
            raise SystemExit("Для каталога нужны Node.js 22 и npm.")
        subprocess.run([npm, "ci", "--ignore-scripts", "--no-audit", "--no-fund"], cwd=HERE, check=True)
    if not missing:
        return
    if CONFIG.resolve() != CONFIG:
        raise SystemExit("Конфиг проекта ведет за пределы каталога. Проверь .codex/config.toml.")
    blocks = []
    for name, options in missing.items():
        entries = [f"{key} = {json.dumps(value, ensure_ascii=False)}" for key, value in options.items()]
        blocks.append("\n".join([f"[mcp_servers.{name}]", *entries]))
    current = CONFIG.read_text(encoding="utf-8-sig") if CONFIG.exists() else ""
    addition = ("\n\n" if current else "") + "\n\n".join(blocks) + "\n"
    tomllib.loads(current + addition)
    CONFIG.parent.mkdir(exist_ok=True)
    with CONFIG.open("a", encoding="utf-8") as file:
        file.write(addition)


def registries(directory):
    file = directory / "components.json"
    return json.loads(file.read_text(encoding="utf-8-sig")).get("registries", {}) if file.is_file() else {}


def check():
    skills = [path for _, _, paths in SOURCES for path in paths]
    missing = [Path(p).name for p in skills if not has_skill(p)]
    configured = servers()
    failed = []
    for name, expected in SERVERS.items():
        actual = configured.get(name, {})
        if not actual or not actual.get("enabled", True) or actual.get("url") != expected.get("url"):
            failed.append(name)
    catalog = configured.get(CATALOG, {})
    directory = Path(catalog["cwd"]) if catalog.get("cwd") else None
    if CATALOG not in failed and (
        not directory or not has_catalog(directory) or not shutil.which(catalog.get("command", ""))
        or "mcp" not in catalog.get("args", [])
    ):
        failed.append(CATALOG)
    available = registries(directory) if directory else {}
    # Older shadcn catalogs use a redirect. Keep existing user configs intact.
    if available.get("@bklit") == "https://ui.bklit.com/r/{name}.json":
        available["@bklit"] = "https://bklit.com/r/{name}.json"
    expected = registries(HERE)
    if len(expected) != 8:
        raise SystemExit("Проверь список каталогов в tools/design/components.json.")
    absent = [k for k, url in expected.items() if available.get(k) != url]
    for label, total, issues in (
        ("Скиллы", len(skills), missing), ("MCP", len(SERVERS), failed), ("Каталоги", len(expected), absent)
    ):
        print(f"{label} {total - len(issues)}/{total}", *issues)
    if "21st" not in configured or not configured["21st"].get("enabled", True):
        print("21st.dev подключается отдельно. Используй MCP клиента или открытый каталог.")
    if missing or failed or absent:
        raise SystemExit("Проверь установку и конфигурацию по инструкции в docs/design/tools.md.")
    print("Проверь ответы MCP по инструкции в docs/design/tools.md.")


if __name__ == "__main__":
    if os.name == "nt" and not sys.stdout.isatty():
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["check", "install"])
    if parser.parse_args().action == "install":
        install_skills()
        install_servers()
    check()
