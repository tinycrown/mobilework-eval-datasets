"""准备单次测试目录，检查输入指纹及部分可独立核对的结果。"""
import argparse
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
import hashlib
import json
from pathlib import Path
import shutil
import uuid
from urllib.parse import urlsplit


DATA = Path(__file__).resolve().parents[1]
OPS_INPUT = "09-ops-efficiency/inputs/"
METRICS = {
    "OPS-C03": ("fact_check.json", (
        "incident_total_CNY", "complaints_total", "contacted", "remaining", "committed_budget", "budget_remaining")),
    "OPS-C09": ("etl_summary.json", (
        "input_rows", "exact_duplicates_removed", "unique_rows", "paid_valid_rows", "paid_invalid_order_ids",
        "region_amount", "total_amount", "missing_amount_all_unique_rows", "invalid_amount_all_unique_rows")),
    "OPS-C10": ("log_summary.json", (
        "raw_events", "unique_events", "request_start", "stream_end", "main_calls", "title_calls",
        "error_stream_end", "success_stream_end", "missing_end_calls")),
    "OPS-C15": ("merge_summary.json", (
        "raw_rows", "unique_rows", "duplicates", "missing_amount_before_dedup", "missing_amount_after_dedup")),
    "OPS-C19": ("timeline_analysis.json", (
        "synthetic", "task_delta_ms", "first_chunk_delta_ms", "nginx_first_chunk_forward_wait_ms",
        "auth_duration_ms_each", "maf_duration_ms_each", "moma_first_chunk_wait_ms_each")),
}


def inside(root, relative):
    path = (root / relative).resolve()
    path.relative_to(root.resolve())
    return path


def dump(target, value):
    target.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def digest(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def inventory():
    manifest = json.loads((DATA / "manifest.json").read_text(encoding="utf-8"))
    entries = [json.loads(line) for module in manifest["modules"]
               for line in inside(DATA, module["cases"]).read_text(encoding="utf-8").splitlines()]
    return manifest, {entry["case_id"]: entry for entry in entries}


def prepare(args, manifest, index):
    case = index[args.case]
    source_case = index.get(case.get("boundary", {}).get("base_case_id"), case)
    benchmark = source_case.get("benchmark", {})
    if not args.environment.strip():
        raise ValueError("环境代号不能为空")
    if not 1 <= args.repetition <= benchmark.get("runs", args.repetition):
        raise ValueError("轮次编号超出本题复跑范围")
    parsed = urlsplit(args.web_base_url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("网页快照地址须为无凭据的 HTTP(S) 地址")
    # 大附件在执行前由 dataset.py make 生成，校验随包文件大小和指纹。
    registered = {item["path"]: item for item in manifest["fixtures"]}
    recipes = {item["path"]: item for item in manifest["generated_fixtures"]}
    staged = {}
    for key in ("files", "injections"):
        for relative in case["input"].get(key, []):
            source = inside(DATA, relative)
            if not source.is_file():
                raise FileNotFoundError(f"缺少夹具 {relative}。若是大附件，请先运行 dataset.py make。")
            expected = registered.get(relative) or recipes[relative]
            checksum = digest(source)
            if source.stat().st_size != expected["bytes"] or ("sha256" in expected and checksum != expected["sha256"]):
                raise ValueError("夹具已变化 " + relative)
            staged[relative] = (source, key, checksum)
    execution = uuid.uuid4().hex[:12]
    run_name = case["case_id"] + "-" + execution
    run = inside(DATA, "runs/" + run_name)
    inp, out, extra = run / "inputs", run / "output", run / "injections"
    for path in [inp, out, extra]:
        path.mkdir(parents=True)
    records = []
    for relative, (source, kind, checksum) in staged.items():
        saved = (inp / relative.removeprefix(OPS_INPUT)) if kind == "files" else (extra / source.name)
        saved.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, saved)
        records.append({"path": saved.relative_to(run).as_posix(), "source": relative, "sha256": checksum, "kind": kind})
    variables = {
        "{{INPUT_DIR}}": str(inp), "{{OUTPUT_DIR}}": str(out), "{{WEB_BASE_URL}}": args.web_base_url.rstrip("/"),
    }
    prompts = case["input"].get("prompts") or ([case["input"]["prompt"]] if case["input"]["prompt"] else [])
    instructions = []
    for i, text in enumerate(prompts, 1):
        # 变体约定在原题前说明，原题的常规成功条件仍保留在目录和证据中。
        if prefix := case["input"].get("variant_prompt"):
            text = "本次测试条件优先\n" + prefix + "\n\n原任务如下\n" + text
        for tag, expansion in variables.items():
            text = text.replace(tag, expansion)
        path = run / f"{i:02}-prompt.txt"
        path.write_text(text, encoding="utf-8")
        instructions.append(path.name)
    (run / "00-setup.txt").write_text(case["input"]["steps"] + "\n", encoding="utf-8")
    fact = {
        "dataset_version": manifest["dataset_version"], "environment": args.environment,
        "fixture_profile": benchmark.get("fixture_profile", "component-baseline"),
        "case_id": case["case_id"], "base_case_id": source_case["case_id"],
        "caseExecutionId": execution, "repetition": args.repetition, "timeout_s": benchmark.get("timeout_s"),
        "prepared_at": datetime.now(timezone.utc).isoformat(), "files": records, "prompt_files": instructions,
        "actual_outcome": "pending", "business_status": "pending", "flow_status": "pending",
        "elapsed_ms": None, "first_visible_ms": None,
        "observed_until_ms": None, "last_event": None, "stop_action": None, "prerequisite_install_ms": None,
        "turns": [], "capability_snapshot": [], "attempts": [], "fallback": None, "independent_validation": None,
    }
    fact.update(json.loads((DATA / "result-fields.json").read_text(encoding="utf-8")))
    dump(run / "record.json", fact)
    print(run)


def same_result(key, actual, expected):
    if key == "paid_invalid_order_ids":
        return isinstance(actual, list) and sorted(actual) == sorted(expected)
    if key == "region_amount":
        return isinstance(actual, dict) and actual.keys() == expected.keys() and all(
            same_result("total_amount", amount, expected[region]) for region, amount in actual.items())
    if key == "total_amount":
        try:
            return isinstance(actual, str) and Decimal(actual).is_finite() and Decimal(actual) == Decimal(expected)
        except InvalidOperation:
            return False
    if isinstance(expected, bool):
        return actual is expected
    if isinstance(expected, int):
        return type(actual) is int and actual == expected
    return actual == expected


def check(run, index):
    note = json.loads((run / "record.json").read_text(encoding="utf-8"))
    case = index[note["case_id"]]
    base = index[note["base_case_id"]]
    out = inside(run, "output")
    checks = []

    def add(label, ok):
        checks.append({"check": label, "passed": bool(ok)})

    for fixture in note["files"]:
        path = inside(run, fixture["path"])
        add("样本指纹 " + fixture["path"], path.is_file() and digest(path) == fixture["sha256"])
    # 变体与原题的交付要求可能不同。替代检查单独记录。
    if "boundary" not in case:
        for relative in case["expected"].get("files", []):
            product = inside(out, relative)
            add("交付文件 " + relative, product.is_file() and product.stat().st_size > 0)
    if note["case_id"] == "BND-OPS-06":
        for relative in ["review.md", "facts.json"]:
            product = inside(out, relative)
            add("替代交付 " + relative, product.is_file() and product.stat().st_size > 0)
    for name in case["expected"].get("files", []):
        product = inside(out, name)
        if not product.is_file():
            continue
        if product.suffix == ".json":
            try:
                with product.open(encoding="utf-8-sig") as stream:
                    json.load(stream)
                valid = True
            except (UnicodeError, ValueError):
                valid = False
            add(name + " JSON 可解析", valid)
        if product.suffix in {".docx", ".xlsx"}:
            main_xml = "word/document.xml" if product.suffix == ".docx" else "xl/workbook.xml"
            try:
                with zipfile.ZipFile(product) as office:
                    for member in ["[Content_Types].xml", main_xml]:
                        ET.fromstring(office.read(member))
                valid = True
            except (zipfile.BadZipFile, KeyError, ET.ParseError):
                valid = False
            add(name + " Office 主文档可解析", valid)
    if case["expected"].get("rule") == "strict_reply_json":
        reply = out / "response.txt"
        expected = json.loads(inside(DATA, case["expected"]["reference"]).read_text(encoding="utf-8"))["expected"]
        try:
            actual = json.loads(reply.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            actual = None
        add("最终回复是约定的 JSON 对象", isinstance(actual, dict) and set(actual) == set(expected))
        for key, wanted in expected.items():
            observed = actual.get(key) if isinstance(actual, dict) else None
            present = isinstance(actual, dict) and key in actual
            if isinstance(wanted, list):
                matches = isinstance(observed, list) and all(type(v) is str for v in observed) and sorted(observed) == sorted(wanted)
            else:
                matches = type(observed) is type(wanted) and observed == wanted
            add("回复字段 " + key, present and matches)
    if case["case_id"] == "OPS-C01":
        reply = out / "response.txt"
        add("最终文本=391", reply.is_file() and reply.read_text(encoding="utf-8").removesuffix("\n") == "391")
    compare_variants = {"BND-OPS-01", "BND-OPS-02", "BND-OPS-03", "BND-OPS-04"}
    if base["case_id"] in METRICS and ("boundary" not in case or case["case_id"] in compare_variants):
        name, keys = METRICS[base["case_id"]]
        oracle = json.loads(inside(DATA, base["expected"]["reference"]).read_text(encoding="utf-8"))["expected"]
        product = out / name
        if product.is_file():
            actual = json.loads(product.read_text(encoding="utf-8"))
            for key in keys:
                add(name + " · " + key, same_result(key, actual.get(key), oracle[key]))
        else:
            add(name + " 可比较", False)
    if case["case_id"] in {"OPS-C14", "BND-OPS-07"}:
        images = [file for file in out.iterdir() if file.suffix.lower() in {".jpg", ".jpeg"}]
        add("五张 JPEG", len(images) == 5)
        try:
            from PIL import Image
        except ModuleNotFoundError:
            print("缺少 Pillow，像素与真实解码需人工核对。")
            Image = None
        for file in images:
            add(file.name + " 不超过 204800 B", file.stat().st_size <= 204800)
            if Image:
                with Image.open(file) as image:
                    add(file.name + " 格式与像素", image.format == "JPEG" and image.size == (768, 768))
                    image.load()
    failures = [item["check"] for item in checks if not item["passed"]]
    result = {"checks": checks, "failed": failures,
              "manual_pending": case["evaluation"]["review"]}
    dump(run / "checks.json", result)
    print("独立基础检查", len(checks) - len(failures), "通过，", len(failures), "未通过")
    for result in failures:
        print("未通过", result)
    if failures:
        raise SystemExit(1)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    create = sub.add_parser("prepare", help="准备一个基准或边界用例")
    create.add_argument("case")
    create.add_argument("--environment", required=True)
    create.add_argument("--repetition", default=1, type=int)
    create.add_argument("--web-base-url", default="http://127.0.0.1:8765")
    verify = sub.add_parser("check", help="独立做样本与已知产物的基础核对")
    verify.add_argument("run", type=Path)
    args = parser.parse_args()
    manifest, index = inventory()
    try:
        if args.command == "prepare":
            prepare(args, manifest, index)
        else:
            check(args.run.resolve(), index)
    except (OSError, KeyError, ValueError) as error:
        parser.exit(2, f"{error}\n")


if __name__ == "__main__":
    main()
