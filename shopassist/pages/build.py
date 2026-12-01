"""Build the static GitHub Pages site.

The site contains the page, a pinned Pyodide runtime, the shopassist package,
and a prebuilt hashing index. It does not download a model while the page runs.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import urllib.request
from pathlib import Path

from shopassist.embeddings import load_encoder
from shopassist.kbgen import generate_policies, generate_products
from shopassist.settings import load_settings
from shopassist.vector_index import build_index

ROOT = Path(__file__).resolve().parents[2]
STATIC = Path(__file__).resolve().parent / "static"
PIN_PATH = Path(__file__).resolve().parent / "pyodide_pin.json"
PACKAGE = ROOT / "shopassist"


def build_site(output: Path, base: str, *, pyodide_cache: Path | None = None, download: bool = True) -> None:
    if not base.endswith("/"):
        base += "/"
    if output.exists():
        shutil.rmtree(output)
    output.mkdir(parents=True)
    for item in STATIC.iterdir():
        target = output / item.name
        if item.is_dir():
            shutil.copytree(item, target)
        else:
            shutil.copy2(item, target)
    html = (output / "index.html").read_text(encoding="utf-8")
    html = html.replace("__SHOPASSIST_BASE__", base)
    (output / "index.html").write_text(html, encoding="utf-8")
    shutil.copy2(Path(__file__).resolve().parent / "demo_config.json", output / "demo-config.json")
    (output / ".nojekyll").write_text("", encoding="utf-8")
    runtime = {"files": {}}
    for path in sorted(PACKAGE.rglob("*")):
        if "__pycache__" in path.parts or "static" in path.parts:
            continue
        if path.name == "pyodide_pin.json":
            continue
        if path.suffix not in {".py", ".json"}:
            continue
        runtime["files"][path.relative_to(ROOT).as_posix()] = path.read_text(encoding="utf-8")
    (output / "runtime.json").write_text(json.dumps(runtime, ensure_ascii=False), encoding="utf-8")
    _write_index(output / "kb-index")
    write_eval_sample(output)
    if pyodide_cache is not None or download:
        _copy_pyodide(output / "vendor" / "pyodide", pyodide_cache, download)


def _write_index(directory: Path) -> None:
    settings = load_settings(defaults_only=True)
    knowledge = settings["knowledge"]
    encoder = load_encoder(knowledge)
    build_index(
        generate_policies(knowledge["policy_count"], knowledge["seed"]),
        generate_products(knowledge["product_count"], knowledge["seed"]),
        encoder,
        directory,
        chunk_chars=knowledge["chunk_chars"],
        index_version=knowledge["index_version"],
    )


def _copy_pyodide(destination: Path, cache: Path | None, download: bool) -> None:
    pin = json.loads(PIN_PATH.read_text(encoding="utf-8"))
    cache = cache or Path("/tmp") / f"pyodide-{pin['version']}"
    cache.mkdir(parents=True, exist_ok=True)
    destination.mkdir(parents=True, exist_ok=True)
    for name, spec in pin["files"].items():
        source = cache / name
        if not source.is_file():
            if not download:
                raise FileNotFoundError(name)
            url = pin["base_url"] + name
            urllib.request.urlretrieve(url, source)
        digest = hashlib.sha256(source.read_bytes()).hexdigest()
        if digest != spec["sha256"] or source.stat().st_size != spec["size"]:
            raise RuntimeError("pyodide_pin_mismatch:" + name)
        shutil.copy2(source, destination / name)


def build_eval_sample() -> dict:
    """Checked-in mock baseline joined to the eval catalog. No live scores."""
    baseline = json.loads((ROOT / "baselines" / "mock_demo_v1.json").read_text(encoding="utf-8"))
    gates = json.loads((ROOT / "configs" / "gates_demo.json").read_text(encoding="utf-8"))
    release = json.loads((ROOT / "configs" / "release_gates.json").read_text(encoding="utf-8"))
    promotion = json.loads((ROOT / "data" / "eval" / "promotion.example.json").read_text(encoding="utf-8"))
    online = json.loads((ROOT / "data" / "eval" / "online_samples.example.json").read_text(encoding="utf-8"))
    deidentified = json.loads((ROOT / "data" / "eval" / "deidentified_samples.example.json").read_text(encoding="utf-8"))
    from shopassist.cards import all_cards
    from shopassist.eval.catalog import build_catalog, coverage_matrix

    catalog = build_catalog()
    by_id = {case["case_id"]: case for case in catalog}
    routes = {card["card_id"]: list((card.get("expected") or {}).get("routes") or []) for card in all_cards()}
    rows = []
    for item in baseline["cases"]:
        case = by_id.get(item["case_id"])
        rows.append(
            {
                "case_id": item["case_id"],
                "split": item["split"],
                "suites": list(case["suites"]) if case else [],
                "scenario_id": item["scenario_id"],
                "expected_routes": routes.get(item["case_id"], []),
                "synthetic_demo": bool(case.get("synthetic_demo")) if case else False,
                "passed": item["passed"],
                "tool_call_count": item["tool_call_count"],
                "unnecessary_planner": item["unnecessary_planner"],
                "unsupported_claim_count": item["unsupported_claim_count"],
                "hard_constraint_violations": item["hard_constraint_violations"],
                "schema_ok": item["schema_ok"],
                "memory_consistent": item["memory_consistent"],
                "token_usage": item["token_usage"],
                "token_usage_reason": item["token_usage_reason"],
            }
        )
    baseline_ids = {item["case_id"] for item in baseline["cases"]}
    catalog_only = []
    for case in catalog:
        if case["case_id"] in baseline_ids:
            continue
        catalog_only.append(
            {
                "case_id": case["case_id"],
                "split": case["split"],
                "suites": list(case["suites"]),
                "critical": case["critical"],
                "expected_predicates": list(case.get("expected_predicates") or []),
                "score_status": "not_in_mock_baseline",
            }
        )
    matrix = coverage_matrix(catalog)
    by_split: dict[str, dict[str, int]] = {}
    for row in rows:
        bucket = by_split.setdefault(row["split"], {"cases": 0, "passed": 0})
        bucket["cases"] += 1
        if row["passed"] is True:
            bucket["passed"] += 1
    return {
        "label": "mock_synthetic_demo",
        "source": "baselines/mock_demo_v1.json",
        "evaluation_kind": baseline["evaluation_kind"],
        "mode": baseline["mode"],
        "threshold_profile": baseline["threshold_profile"],
        "gpu_training_verified": baseline["gpu_training_verified"],
        "counts": baseline["counts"],
        "judge": {
            "available": baseline["judge"]["available"],
            "score": baseline["judge"]["score"],
            "reason": baseline["judge"]["reason"],
            "skipped_explicit": baseline["judge"]["skipped_explicit"],
            "rubric_ids": [item["id"] for item in baseline["judge"]["rubric"]],
        },
        "production_kpi": None,
        "online_metrics": None,
        "production_release": False,
        "online_fixture_records": len(online.get("records") or []),
        "deidentified_fixture_records": len(deidentified.get("records") or []),
        "online_sample_count": matrix["online_sample_count"],
        "production_sample_count": matrix["production_sample_count"],
        "catalog_version": matrix["catalog_version"],
        "unique_case_count": matrix["unique_case_count"],
        "membership_counts": matrix["membership_counts"],
        "counts_are_not_additive": True,
        "synthetic_demo_count": matrix["synthetic_demo_count"],
        "demo_gate_profile": gates["threshold_profile"],
        "demo_gates": [
            {
                "id": gate["id"],
                "metric": gate["metric"],
                "enabled": gate["enabled"],
                "critical": gate["critical"],
            }
            for gate in gates["gates"]
        ],
        "release_gates": {
            "allowed_pass_rate_drop": release["allowed_pass_rate_drop"],
            "core_regression_min_pass_rate": release["core_regression_min_pass_rate"],
            "latency_budget_ms": release["latency_budget_ms"],
            "token_budget": release["token_budget"],
            "cost_budget": release["cost_budget"],
            "note": release["note"],
        },
        "promotion_example_decision": promotion["decision"],
        "by_split": by_split,
        "scenarios": baseline["scenarios"],
        "rows": rows,
        "catalog_only": catalog_only,
    }


def write_eval_sample(directory: Path) -> dict:
    payload = build_eval_sample()
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "eval-sample.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return payload


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build the static shopping demo")
    parser.add_argument("--output", default="site")
    parser.add_argument("--base", default="/ShoppingAssistant/")
    parser.add_argument("--pyodide-cache", default="")
    parser.add_argument("--skip-pyodide", action="store_true")
    args = parser.parse_args(argv)
    cache = Path(args.pyodide_cache) if args.pyodide_cache else None
    build_site(Path(args.output), args.base, pyodide_cache=cache, download=not args.skip_pyodide)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
