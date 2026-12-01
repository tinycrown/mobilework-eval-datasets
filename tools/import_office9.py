"""Combine the local Office 9 source package with each committed MobileWork subset."""

import argparse
import json
from pathlib import Path
import sys
import tarfile
import tempfile

from import_workbuddy import catalog, digest, internal_files, materialize, read_pins


def find_source(root):
    if (root / "tasks").is_dir() and (root / "SOURCE.txt").is_file():
        return root
    inner = root / "wb-bench-office-v1.0-9tasks"
    if (inner / "tasks").is_dir() and (inner / "SOURCE.txt").is_file():
        return inner
    raise ValueError(f"找不到原始 Office 9 题目录 tasks/ 与 SOURCE.txt: {root}")


def pinned_files(source, published):
    allowed = read_pins(published / "workbuddy" / "SOURCE_SHA256SUMS.txt")
    result = {}
    for name, expected in allowed.items():
        if not (name.startswith("workbuddy/tasks/") or name == "workbuddy/SOURCE.txt"):
            continue
        path = (source / name[len("workbuddy/"):]).resolve(strict=True)
        path.relative_to(source)
        if not path.is_file() or digest(path) != expected:
            raise ValueError(f"原题内容与引擎组基线不一致: {path}")
        result[name] = (path, expected)
    return result


def office_records(repo, files):
    selected = repo / "selected"
    meta = {r["case_id"]: r for r in catalog(selected / "catalog.jsonl")}
    rows = []
    for idx in catalog(selected / "workbuddy/catalog.jsonl"):
        cid = idx["case_id"]
        if idx.get("track") != "office" or len(rows) + 1 != idx["source_order"]:
            raise ValueError(f"Office 9 清单的轨道或顺序有误: {cid}")
        root = "tasks/" + idx["slug"]
        archive = root + "/environment/workspace.tar.gz"
        instruction = root + "/instruction.md"
        workspace, workspace_hash = files["workbuddy/" + archive]
        if idx["workspace_sha256"] != workspace_hash:
            raise ValueError(f"工作区指纹不匹配: {cid}")
        with tarfile.open(workspace) as tar:
            members = [m.name.removeprefix("./") for m in tar if m.isfile()]
        gold = sorted(p[len("workbuddy/"):] for p in files
                      if p.startswith("workbuddy/" + root + "/tests/gold/"))
        row = dict(meta[cid])
        del row["external_data"]
        row.update(
            asset_root="workbuddy/", source_record="workbuddy/" + instruction,
            task_config=root + "/task.toml", driver="workbuddy-native",
            input={"prompts": [files["workbuddy/" + instruction][0].read_text("utf-8-sig")],
                   "workspace_archive": archive, "workspace_sha256": workspace_hash,
                   "files": members},
            expected={"mode": "upstream-verifier", "checks": ["rule", "llm"],
                      "submission_mode": idx["submission_mode"], "files": idx["submission_paths"],
                      "reference_paths": gold, "verifier": root + "/tests/verifier.toml",
                      "rubric": root + "/tests/judge.yaml"},
        )
        rows.append(row)
    if len(rows) != 9:
        raise ValueError("发布清单应含 9 道 Office 题")
    return rows


def main():
    repo = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description="从引擎组原始 Office 9 题目录生成两套数据副本")
    parser.add_argument("source", type=Path, help="已解压的 wb-bench-office-v1.0-9tasks")
    parser.add_argument("--output", type=Path, default=repo / ".local-datasets" / "office9",
                        help="输出父目录，分别生成 full/ 和 selected/")
    args = parser.parse_args()
    source = find_source(args.source.resolve(strict=True))
    out = args.output.resolve()
    for protected in (source, repo / "full", repo / "selected"):
        for name in ("full", "selected"):
            target = (out / name).resolve()
            if target.is_relative_to(protected) or protected.is_relative_to(target):
                raise ValueError(f"输出目录与数据来源重叠: {target}")
    pinned = pinned_files(source, repo / "selected")
    office = office_records(repo, pinned)
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".office9-index-", dir=out) as temp:
        for name in ("full", "selected"):
            published = repo / name
            # Keep the original JSON bytes and line endings of all internal rows.
            records = (published / "catalog.jsonl").read_bytes().splitlines(keepends=True)
            internal = [line for line in records
                        if json.loads(line)["source"] != "workbuddy-official"]
            wb_bytes = b"".join((json.dumps(dict(r, order=len(internal) + i),
                                            ensure_ascii=False) + "\n").encode("utf-8")
                                for i, r in enumerate(office, start=1))
            base = b"".join(internal)
            if base and not base.endswith(b"\n"):
                base += b"\n"
            plans = internal_files(published)
            plans.update(pinned)
            for rel, data in [("catalog.jsonl", base + wb_bytes), ("workbuddy/catalog.jsonl", wb_bytes)]:
                path = Path(temp) / name / rel
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
                plans[rel] = (path, digest(path))
            materialize(out / name, plans)
            print(f"{name}: {len(internal)} 道内部用例 + {len(office)} 道 WorkBuddy Office")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, tarfile.TarError) as error:
        sys.exit(f"导入失败: {error}")
