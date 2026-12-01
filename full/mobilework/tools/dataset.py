"""查看、校验和生成 MobileWork 数据集样本，仅使用 Python 标准库。"""

import argparse
import hashlib
import json
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def safe_path(relative):
    target = (ROOT / relative).resolve()
    target.relative_to(ROOT)
    return target


def records(path):
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def check(condition, message):
    if not condition:
        raise ValueError(message)


def verify(manifest):
    fixtures = {row["path"]: row for row in manifest["fixtures"]}
    recipes = {row["path"]: row for row in manifest["generated_fixtures"]}
    check(not (fixtures.keys() & recipes.keys()), "样本和生成配方有重名")
    used = set()
    ids = set()
    for module in manifest["modules"]:
        cases = records(safe_path(module["cases"]))
        check(len(cases) == module["case_count"], f"{module['id']} 用例数不匹配")
        for row in cases:
            case_id = row["case_id"]
            check(case_id not in ids, f"用例编号重复 {case_id}")
            check(row["module"] == module["id"], f"模块不匹配 {case_id}")
            check(bool(row["input"]["steps"] and row["expected"]["business"]), f"缺少业务断言 {case_id}")
            check(bool(row["trace"]["stages"] and row["trace"]["join_keys"]), f"缺少链路定义 {case_id}")
            check(all(path in fixtures or path in recipes for path in row["input"]["files"]), f"缺少样本 {case_id}")
            ids.add(case_id)
            extra = row["input"].get("injections", [])
            reference = row["expected"].get("reference")
            referenced = row["input"]["files"] + extra + ([reference] if reference else [])
            check(all(item in fixtures or item in recipes for item in referenced), f"缺少验收素材 {case_id}")
            used.update(referenced)
    check(used == fixtures.keys() | recipes.keys(), "样本清单与用例引用不一致")
    check(len(ids) == manifest["case_count"], "用例总数不匹配")
    for relative, item in fixtures.items():
        path = safe_path(relative)
        check(path.is_file(), f"缺少样本 {relative}")
        check(path.stat().st_size == item["bytes"] and digest(path) == item["sha256"], f"样本有变化 {relative}")
    for relative, item in recipes.items():
        path = safe_path(relative)
        if path.exists():
            check(path.is_file() and path.stat().st_size == item["bytes"], f"生成样本的大小错误 {relative}")
    print(f"已核对 {len(ids)} 条用例、{len(fixtures)} 份随包样本和 {len(recipes)} 个大文件配方。")


def make(manifest, case_id):
    recipe = next((row for row in manifest["generated_fixtures"] if row["case_id"] == case_id), None)
    check(recipe is not None and recipe["kind"] == "zeros", f"没有此用例的大文件配方 {case_id}")
    destination = safe_path(recipe["path"])
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists():
        check(destination.is_file() and destination.stat().st_size == recipe["bytes"],
              f"已有不同样本文件，保留原文件 {destination}")
    else:
        with destination.open("xb") as stream:
            stream.truncate(recipe["bytes"])
    check(destination.stat().st_size == recipe["bytes"], f"生成样本大小不符 {destination}")
    print(f"{destination}  {recipe['bytes']:,} B")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("verify", help="验证用例引用、样本和摘要")
    commands.add_parser("list", help="列出模块和大文件配方")
    make_parser = commands.add_parser("make", help="按用例生成一个大文件")
    make_parser.add_argument("case_id")
    args = parser.parse_args()
    try:
        manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
        if args.command == "verify":
            verify(manifest)
        elif args.command == "make":
            make(manifest, args.case_id)
        else:
            for module in manifest["modules"]:
                print(f"{module['id']}  {module['name']}  {module['case_count']} 条")
            for recipe in manifest["generated_fixtures"]:
                print(f"{recipe['case_id']}  {recipe['bytes']:,} B  {recipe['path']}")
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
