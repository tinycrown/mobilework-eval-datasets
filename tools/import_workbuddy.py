"""Add pinned WorkBuddy data from local baseline directories. Uses Python 3.9+."""

import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import sys
import tempfile


def digest(path):
    value = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def catalog(path):
    rows = [json.loads(line) for line in path.read_text("utf-8-sig").splitlines() if line.strip()]
    ids = [row["case_id"] for row in rows]
    if len(set(ids)) != len(rows):
        raise ValueError(f"重复 case_id: {path}")
    return rows


def check_index(published, original, all_external):
    current = catalog(published)
    source = catalog(original)
    if [r["case_id"] for r in current] != [r["case_id"] for r in source]:
        raise ValueError(f"来源题号或顺序不匹配: {published}")
    for placeholder, row in zip(current, source):
        external = all_external or row.get("source") == "workbuddy-official"
        if external and placeholder.get("external_data") is True:
            fields = {k: v for k, v in placeholder.items() if k != "external_data"}
            if all(k in row and row[k] == v for k, v in fields.items()):
                continue
        elif not external and placeholder == row:
            continue
        raise ValueError(f"题目元数据不匹配: {published} {row['case_id']}")


def read_pins(path):
    pins = {}
    for line in path.read_text("utf-8-sig").splitlines():
        checksum, name = line.split("  ", 1)
        relative = PurePosixPath(name)
        if (name != relative.as_posix() or name in pins or ":" in name or "\\" in name
                or ".." in relative.parts or relative.is_absolute()
                or not (name == "catalog.jsonl" or name.startswith("workbuddy/"))):
            raise ValueError(f"来源清单路径无效: {name}")
        if len(checksum) != 64 or any(c not in "0123456789abcdef" for c in checksum):
            raise ValueError(f"SHA-256 无效: {name}")
        pins[name] = checksum
    if not {"catalog.jsonl", "workbuddy/catalog.jsonl"} <= pins.keys():
        raise ValueError(f"来源清单缺少索引: {path}")
    return pins


def prepare_plan(published, source):
    pins = read_pins(published / "workbuddy" / "SOURCE_SHA256SUMS.txt")
    files = {}
    for name, checksum in pins.items():
        origin = (source / name).resolve(strict=True)
        origin.relative_to(source)
        if not origin.is_file() or digest(origin) != checksum:
            raise ValueError(f"源包文件与基线指纹不符: {origin}")
        files[name] = (origin, checksum)
    for name in ("catalog.jsonl", "workbuddy/catalog.jsonl"):
        check_index(published / name, files[name][0], name.startswith("workbuddy/"))
    files.update(internal_files(published))
    return files


def internal_files(published):
    files = {}
    for entry in published.rglob("*"):
        rel = entry.relative_to(published)
        name = rel.as_posix()
        if rel.parts[0] == "workbuddy" or name in {"catalog.jsonl", "SHA256SUMS.txt"}:
            continue
        if entry.is_symlink():
            raise ValueError(f"发布数据含链接: {entry}")
        if entry.is_file():
            files[name] = (entry, digest(entry))
    return files


def materialize(target, files):
    manifest = "".join(f"{files[n][1]}  {n}\n" for n in sorted(files)).encode("utf-8")
    if target.exists():
        present = {p.relative_to(target).as_posix() for p in target.rglob("*")
                   if p.is_symlink() or p.is_file()}
        valid = (present == set(files) | {"SHA256SUMS.txt"}
                 and (target / "SHA256SUMS.txt").is_file()
                 and (target / "SHA256SUMS.txt").read_bytes() == manifest)
        if valid:
            for name, (_, checksum) in files.items():
                existing = target / name
                if not existing.is_file() or digest(existing) != checksum:
                    valid = False
                    break
        if not valid:
            raise ValueError(f"输出目录已有不同内容，请选择新的 --output: {target}")
        print(f"已核对 {target} ({len(files)} 个文件)")
        return
    with tempfile.TemporaryDirectory(prefix=".import-workbuddy-", dir=target.parent) as temp:
        staging = Path(temp) / "dataset"
        for name, (origin, checksum) in files.items():
            dest = staging / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(origin, dest)
            if digest(dest) != checksum:
                raise ValueError(f"复制时文件已变化: {origin}")
        (staging / "SHA256SUMS.txt").write_bytes(manifest)
        os.rename(staging, target)
    print(f"已写入 {target} ({len(files)} 个文件)")


def main():
    parser = argparse.ArgumentParser(description="从本机已有基线包还原 WorkBuddy；默认输出至 .local-datasets。")
    for name in ("full", "selected"):
        parser.add_argument("--" + name + "-source", type=Path,
                            help="包含 catalog.jsonl 和 workbuddy/ 的已解压基线目录")
    repo = Path(__file__).resolve().parent.parent
    parser.add_argument("--output", type=Path, default=repo / ".local-datasets",
                        help="输出父目录，各数据集分别放在 full/ 和 selected/")
    args = parser.parse_args()
    sources = {k: getattr(args, k + "_source") for k in ("full", "selected")}
    if not any(sources.values()):
        parser.error("至少提供 --full-source 或 --selected-source")
    dest = args.output.resolve()
    plans = {}
    for name, source in sources.items():
        if source is None:
            continue
        source = source.resolve(strict=True)
        published = (repo / name).resolve(strict=True)
        target = (dest / name).resolve()
        for protected in (source, published, repo / "full", repo / "selected"):
            if target.is_relative_to(protected) or protected.is_relative_to(target):
                raise ValueError(f"输出位置与源数据重叠: {target}")
        plans[name] = prepare_plan(published, source)
    dest.mkdir(parents=True, exist_ok=True)
    for name, files in plans.items():
        materialize(dest / name, files)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError) as error:
        sys.exit(f"导入失败: {error}")
