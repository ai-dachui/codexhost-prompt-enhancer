"""Build a reproducible CodexHost ZIP and verify it against its source tree."""
import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]


def package(output):
    manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["manifestVersion"] == 2
    assert manifest["id"] == "codexhost-prompt-enhancer"

    personal_settings = {"showPromptSelection", "showSecondBrainSelection"}
    declared_settings = {item["key"] for item in manifest.get("settingsSchema", [])}
    assert not (personal_settings & declared_settings), "Personal-edition settings in public package"
    files = {"manifest.json", "README.md", "CHANGELOG.md", "LICENSE"}
    if icon := manifest.get("icon"):
        assert (ROOT / icon).stat().st_size <= 128 * 1024
        files.add(icon)
    if "desktop" in manifest:
        files.add(manifest["desktop"]["script"])
    files.update(manifest.get("screenshots", []))
    for folder in ("backend", "page", "shared", "widget"):
        files.update(p.relative_to(ROOT).as_posix() for p in (ROOT / folder).iterdir()
                     if p.is_file() and p.suffix in {".mjs", ".css"})
    for surface in ("page", "widget", "backend"):
        assert manifest[surface]["entry"] in files
        if "style" in manifest[surface]:
            assert manifest[surface]["style"] in files
    for name in files:
        assert "knowledge" not in Path(name).stem.casefold(), f"Private module in release: {name}"
        if Path(name).suffix in {".mjs", ".js", ".json", ".md", ".css"}:
            source = (ROOT / name).read_text(encoding="utf-8")
            assert "app.notion.com" not in source and "notion.so" not in source, f"Notion URL in release: {name}"
    for name in manifest.get("screenshots", []):
        assert (ROOT / name).stat().st_size <= 512 * 1024
    output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(output, "w") as archive:
        for name in ["manifest.json", *sorted(files - {"manifest.json"})]:
            entry = ZipInfo(name, (2026, 11, 28, 0, 0, 0))
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, (ROOT / name).read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=9)
    with ZipFile(output) as archive:
        assert archive.testzip() is None
        assert set(archive.namelist()) == files
        assert archive.namelist()[0] == "manifest.json"
        for name in files:
            assert archive.read(name) == (ROOT / name).read_bytes()
    print(f"Version {manifest['version']} | {len(files)} entries | {output.stat().st_size} bytes")
    print(f"ZIP {output}")
    print(f"SHA-256 {hashlib.sha256(output.read_bytes()).hexdigest()}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("zip", nargs="?", type=Path)
    args = parser.parse_args()
    version = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))["version"]
    package((args.zip or (ROOT / "dist" / f"codexhost-prompt-enhancer-{version}.zip")).resolve())
