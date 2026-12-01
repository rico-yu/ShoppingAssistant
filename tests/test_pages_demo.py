"""Pages demo projection, static build, and parser prompts."""

from __future__ import annotations

import json
import re
import shutil
import tempfile
import unittest
from html.parser import HTMLParser
from pathlib import Path

from shopassist.pages.build import build_site
from shopassist.pages_demo import DemoApp, comparable, project_turn
from shopassist.parsing import detect_intent
from shopassist.sandbox import SessionSandbox
from shopassist.session_runner import AgentSession
from shopassist.settings import load_settings

ROOT = Path(__file__).resolve().parents[1]
TURNS = (
    "find drinkware under 20",
    "change the budget to 13",
    "compare Matte ceramic mug 350 ml and Blue stoneware mug 350 ml",
    "tracking TRK-OK",
    "tracking TRK-NO-SUCH",
)


class PagesProjectionTest(unittest.TestCase):
    def test_prompts_match_the_parser(self):
        config = json.loads((ROOT / "shopassist" / "pages" / "demo_config.json").read_text(encoding="utf-8"))
        for locale, prompts in config["prompts"].items():
            for prompt in prompts:
                self.assertEqual(detect_intent(prompt["text"]), prompt["intent"], locale)
        self.assertEqual(config["brand"], "Demo Flagship Store")
        self.assertEqual(config["brand_zh"], "演示旗舰店")
        self.assertEqual(config["default_product_id"], "prod-shoes-court")
        self.assertNotIn("guided", config)
        self.assertNotIn("澄清", json.dumps(config["ui"]["zh"]["title"], ensure_ascii=False))
        from shopassist.builtin_data import PRODUCTS

        catalog_ids = {row["product_id"] for row in PRODUCTS}
        self.assertIn("prod-shoes-court", catalog_ids)
        seen = set()
        for scenario in config["scenarios"]:
            self.assertNotIn(scenario["id"], seen)
            seen.add(scenario["id"])
            self.assertGreaterEqual(len(scenario["product_ids"]), 1)
            self.assertEqual(len(scenario["product_ids"]), len(set(scenario["product_ids"])))
            for locale, text in scenario["samples"].items():
                self.assertEqual(detect_intent(text), scenario["intent"], text)
            for product_id in scenario["product_ids"]:
                self.assertIn(product_id, catalog_ids)
                relative = config["images"][product_id]
                blob = (ROOT / "shopassist" / "pages" / "static" / relative).read_bytes()
                self.assertGreater(len(blob), 1000)
                self.assertTrue(blob.startswith(b"\xff\xd8\xff"), relative)
        html = (ROOT / "shopassist" / "pages" / "static" / "index.html").read_text(encoding="utf-8")
        script = (ROOT / "shopassist" / "pages" / "static" / "app.js").read_text(encoding="utf-8")
        for banned in ('id="skip"', 'id="reset"', 'id="open-trace"', 'id="replay"', 'id="own-chat"', ">New chat<", ">Skip<", ">Trace<"):
            self.assertNotIn(banned, html)
        self.assertIn('id="trace-panel"', html)
        self.assertIn("Demo Flagship Store", html)
        self.assertNotIn("startGuide", script)
        self.assertNotIn("sessionStorage", script)
        self.assertNotIn("autoplay", script)
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        for item in config["differences"]:
            self.assertIn(item["en"], readme)
        self.assertIsNone(re.search(r"[\u3400-\u9fff\uf900-\ufaff]", readme))

    def test_in_process_matches_mcp_for_the_demo_turns(self):
        settings = load_settings(defaults_only=True)
        demo = DemoApp()
        box = SessionSandbox.start()
        try:
            session = AgentSession(box, session_id="pages-parity", mode="mock", settings=settings)
            for text in TURNS:
                projected = demo.turn(text)
                self.assertIsInstance(projected["duration_ms"], float)
                self.assertGreaterEqual(projected["duration_ms"], 0)
                left = comparable(projected)
                right = comparable(project_turn(session.user_message(text), request_id="x", duration_ms=0))
                self.assertEqual(left["reply_text"], right["reply_text"])
                self.assertEqual(left["route"], right["route"])
                self.assertEqual(left["terminal"], right["terminal"])
                self.assertEqual(left["skills"], right["skills"])
                self.assertEqual([tool["tool"] for tool in left["tools"]], [tool["tool"] for tool in right["tools"]])
                self.assertFalse(left["model_called"])
                self.assertFalse(left["mcp_process"])
        finally:
            demo.close()
            box.close()

    def test_static_build_uses_the_project_base_and_hashing_index(self):
        output = Path(tempfile.mkdtemp(prefix="pages-site-"))
        try:
            build_site(output, "/ShoppingAssistant/", download=False)
            html = (output / "index.html").read_text(encoding="utf-8")
            self.assertIn('<base href="/ShoppingAssistant/">', html)
            self.assertNotIn("__SHOPASSIST_BASE__", html)
            manifest = json.loads((output / "kb-index" / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(manifest["encoder_kind"], "hashing_lexical_baseline")
            self.assertFalse(manifest["semantic"])
            self.assertEqual(manifest["policy_documents"], 50)
            self.assertEqual(manifest["product_records"], 1000)
            blob = "\n".join(
                path.read_text(encoding="utf-8", errors="ignore")
                for path in output.rglob("*")
                if path.suffix in {".html", ".js", ".css", ".json"} and path.name != "runtime.json"
            )
            self.assertNotIn("cdn.jsdelivr.net", blob)
            self.assertNotIn("http://127.0.0.1", blob)
            self.assertNotIn("https://127.0.0.1", blob)
            self.assertNotIn('type="password"', blob)
            self.assertNotIn("enable_model", blob)
            self.assertNotIn("apiKey", blob)
            self.assertNotIn("js_model_fetch", blob)
            page_js = (output / "app.js").read_text(encoding="utf-8")
            self.assertNotIn("model-key", page_js)
            self.assertEqual(page_js.count("localStorage.setItem"), 1)
            self.assertIn("locale_storage_key", page_js)
            self.assertNotIn("sessionStorage", page_js)
            self.assertNotIn("indexedDB", page_js)
            self.assertTrue((output / ".nojekyll").is_file())
            self.assertTrue((output / "products" / "prod-shoes-court.jpg").is_file())
            demo = json.loads((output / "demo-config.json").read_text(encoding="utf-8"))
            self.assertEqual(demo["default_product_id"], "prod-shoes-court")
            self.assertNotIn("https://", html)
            self.assertNotIn("http://", html)
            self.assertIn('id="panel-demo"', html)
            self.assertIn('id="panel-architecture"', html)
            self.assertIn('id="panel-evaluation"', html)
            self.assertIn('id="nav-architecture"', html)
            self.assertIn('id="nav-evaluation"', html)
            sample = json.loads((output / "eval-sample.json").read_text(encoding="utf-8"))
            self.assertEqual(sample["label"], "mock_synthetic_demo")
            self.assertEqual(sample["counts"]["passed"], sample["counts"]["cases"])
            self.assertIsNone(sample["judge"]["score"])
            self.assertIsNone(sample["production_kpi"])
            self.assertEqual(list(output.glob("*.html")), [output / "index.html"])
        finally:
            shutil.rmtree(output, ignore_errors=True)


class ProductEntryTest(unittest.TestCase):
    def test_consult_follow_up_switch_and_unknown(self):
        app = DemoApp()
        try:
            sand = app.consult("prod-mug-sand")
            self.assertTrue(sand["ok"])
            self.assertEqual(sand["card"]["fields"]["price"], 12)
            self.assertEqual(sand["card"]["fields"]["stock"], 20)
            self.assertNotIn("price", sand["tool"]["arguments"])
            asked = app.turn("这个商品多少钱？")
            self.assertEqual(asked["consulted_product_id"], "prod-mug-sand")
            self.assertEqual(asked["cards"][0]["fields"]["price"], 12)
            stock = app.turn("Is this item in stock?")
            self.assertEqual(stock["cards"][0]["fields"]["stock"], 20)
            blue = app.turn("How much is the Blue stoneware mug 350 ml?")
            self.assertEqual(blue["consulted_product_id"], "prod-mug-blue")
            again = app.turn("这个商品多少钱？")
            self.assertEqual(again["cards"][0]["fields"]["price"], 14)
            self.assertNotEqual(again["cards"][0]["product_id"], "prod-mug-sand")
            returns = app.turn("退货时限是多久？")
            self.assertIn({"field": "window_days", "value": 30, "product_id": None, "doc_id": "kb-returns-v3"}, returns["facts"])
            fresh = app.reset("prod-mug-sand")
            self.assertEqual(fresh["consult"]["card"]["product_id"], "prod-mug-sand")
            self.assertEqual(app.turn("How much is this item?")["cards"][0]["fields"]["price"], 12)
            self.assertFalse(app.consult("prod-not-real")["ok"])
            self.assertFalse(app.consult("../secret")["ok"])
            shoes = app.consult("prod-shoes-court")
            self.assertTrue(shoes["ok"])
            self.assertEqual(shoes["card"]["name"], "Canvas court shoes")
            self.assertEqual(shoes["card"]["fields"]["price"], 48)
            self.assertEqual(shoes["card"]["fields"]["stock"], 16)
            self.assertEqual(shoes["card"]["fields"]["category"], "footwear")
            self.assertNotIn("price", shoes["tool"]["arguments"])
            asked_shoes = app.turn("How much is this item?")
            self.assertEqual(asked_shoes["consulted_product_id"], "prod-shoes-court")
            self.assertEqual(asked_shoes["cards"][0]["fields"]["price"], 48)
            self.assertEqual(asked_shoes["cards"][0]["fields"]["stock"], 16)
            self.assertEqual(asked_shoes["display_cards"], [])
            phases = [(item["agent"], item["phase"]) for item in asked_shoes["model_invocations"]]
            self.assertEqual(phases[0], ("ca", "route"))
            self.assertEqual(phases[-1], ("ca", "answer"))
            self.assertEqual(asked_shoes["model_invocations"][0]["output"]["skill_id"], "product_quote")
            self.assertTrue(all(item["simulated"] and item["network"] is False for item in asked_shoes["model_invocations"]))
            self.assertFalse(asked_shoes["model_called"])
            self.assertTrue(asked_shoes["presentation"])
            self.assertTrue(any(step.get("kind") == "grounded" for step in asked_shoes["presentation"]))
            blue = app.turn("How much is the Blue stoneware mug 350 ml?")
            self.assertEqual([card["product_id"] for card in blue["display_cards"]], ["prod-mug-blue"])
            again = app.turn("How much is this item?")
            self.assertEqual(again["consulted_product_id"], "prod-mug-blue")
            self.assertEqual(again["display_cards"], [])
            search = app.turn("find drinkware under 20")
            self.assertEqual(search["model_invocations"][0]["output"]["route"], "complex_handoff")
            self.assertEqual(sum(1 for item in search["model_invocations"] if item["agent"] == "pa" and item["phase"] == "plan"), 1)
            self.assertEqual(search["model_invocations"][-1]["phase"], "answer")
            self.assertEqual(
                [card["product_id"] for card in search["display_cards"]],
                ["prod-btl-steel", "prod-mug-blue", "prod-mug-sand"],
            )
            compared = app.turn("compare Matte ceramic mug 350 ml and Blue stoneware mug 350 ml")
            self.assertEqual(
                [card["product_id"] for card in compared["display_cards"]],
                ["prod-mug-blue", "prod-mug-sand"],
            )
        finally:
            app.close()

    def test_scenario_copy_and_suggestions_differ(self):
        config = json.loads((ROOT / "shopassist" / "pages" / "demo_config.json").read_text(encoding="utf-8"))
        welcomes = [scenario["welcome"]["en"] for scenario in config["scenarios"]]
        self.assertEqual(len(welcomes), len(set(welcomes)))
        suggestions = [tuple(scenario["suggestions"]["en"]) for scenario in config["scenarios"]]
        self.assertEqual(len(suggestions), len(set(suggestions)))
        self.assertNotEqual(
            next(item for item in config["scenarios"] if item["id"] == "shipment_known")["context_note"]["en"],
            next(item for item in config["scenarios"] if item["id"] == "shipment_missing")["context_note"]["en"],
        )
        for scenario in config["scenarios"]:
            for locale, lines in scenario["suggestions"].items():
                for line in lines:
                    self.assertNotEqual(detect_intent(line), "unknown", line)
            self.assertEqual(len(scenario["suggestions"]["en"]), len(set(scenario["suggestions"]["en"])))

    def test_unrecognized_text_is_not_a_catalog_miss(self):
        from shopassist.reply_render import DEMO_UNSUPPORTED_EN

        app = DemoApp()
        try:
            app.consult("prod-shoes-court")
            english = app.turn("asdf qwerty not a shopping question")
            chinese = app.turn("随便聊聊今天")
            self.assertEqual(english["route_reason_code"], "unrecognized")
            self.assertEqual(chinese["route_reason_code"], "unrecognized")
            self.assertEqual(english["reply_text"], DEMO_UNSUPPORTED_EN)
            self.assertNotIn("48", english["reply_text"])
            self.assertEqual(app.turn("这个商品多少钱？")["cards"][0]["fields"]["price"], 48)
            missing = app.turn("How much is it?")
            self.assertNotEqual(missing["route_reason_code"], "unrecognized")
            self.assertEqual(english["terminal"]["reason_code"], "unrecognized")
            self.assertNotIn("price", english["reply_text"].lower())
        finally:
            app.close()

    def test_example_questions_match_advertised_model_calls(self):
        config = json.loads((ROOT / "shopassist" / "pages" / "demo_config.json").read_text(encoding="utf-8"))
        classes = set()
        app = DemoApp()
        try:
            for scenario in config["scenarios"]:
                app.consult(scenario["product_ids"][0])
                for locale in ("en", "zh"):
                    turn = app.turn(scenario["samples"][locale])
                    invocations = turn["model_invocations"]
                    ca = sum(1 for item in invocations if item["agent"] == "ca")
                    pa = sum(1 for item in invocations if item["agent"] == "pa")
                    self.assertEqual(ca, scenario["calls"]["ca"], scenario["id"] + locale)
                    self.assertEqual(pa, scenario["calls"]["pa"], scenario["id"] + locale)
                    self.assertEqual(ca + pa, len(invocations))
                    self.assertTrue(all(item["simulated"] and item["network"] is False for item in invocations))
                    classes.add((ca, pa))
                    if pa:
                        self.assertEqual([item["phase"] for item in invocations if item["agent"] == "pa"], ["plan"])
            self.assertIn((0, 0), classes)
            self.assertIn((2, 0), classes)
            self.assertIn((2, 1), classes)
            self.assertFalse(any(pa > 1 for _ca, pa in classes))
        finally:
            app.close()


class ArchitectureEvaluationPageTest(unittest.TestCase):
    def _assert_header_row(self, html: str, script: str, css: str) -> None:
        dom = _Dom()
        dom.feed(html)
        header = dom.nodes["product-title"]["parent"]
        self.assertEqual(header["tag"], "header")
        self.assertIn("app-header", header["class"].split())
        self.assertIs(dom.nodes["section-nav"]["parent"], header)
        self.assertIs(dom.nodes["langs"]["parent"], header)
        self.assertEqual(
            [item for item in dom.order if item in {"product-title", "section-nav", "langs"}],
            ["product-title", "section-nav", "langs"],
        )
        self.assertEqual("".join(dom.texts["product-title"]).strip(), "Shopping Assistant")
        self.assertIn("<title>Shopping Assistant</title>", html)
        self.assertLess(dom.order.index("langs"), dom.order.index("panel-demo"))
        self.assertLess(dom.order.index("panel-demo"), dom.order.index("brand-name"))
        self.assertLess(dom.order.index("brand-name"), dom.order.index("banner"))
        self.assertLess(dom.order.index("banner"), dom.order.index("open-scenarios"))
        self.assertLess(dom.order.index("open-scenarios"), dom.order.index("transcript"))
        self.assertLess(dom.order.index("transcript"), dom.order.index("chips"))
        for element_id in ("brand-name", "guest", "banner", "open-scenarios", "chips", "transcript", "trace-panel"):
            ancestors = dom.nodes[element_id]["ancestors"]
            self.assertTrue(any(item["id"] == "panel-demo" for item in ancestors), element_id)
            self.assertFalse(any(item is header for item in ancestors), element_id)
        for element_id in ("product-title", "section-nav", "langs"):
            self.assertFalse(any(item["id"] == "panel-demo" for item in dom.nodes[element_id]["ancestors"]), element_id)
            self.assertFalse(any("store-bar" in item.get("class", "").split() for item in dom.nodes[element_id]["ancestors"]))
        self.assertIn('document.title = "Shopping Assistant"', script)
        self.assertIn("config.brand", script)
        self.assertNotIn('"#brand-name").textContent = document.title', script)
        header_rule = _css_rule(css, ".app-header")
        nav_rule = _css_rule(css, ".section-nav")
        self.assertIn("display: flex", header_rule)
        self.assertIn("flex-wrap: nowrap", header_rule)
        self.assertNotIn("border-bottom", nav_rule)
        self.assertNotIn("border-top", nav_rule)
        self.assertIn("flex-wrap: nowrap", nav_rule)
        narrow = css.split("@media (max-width: 720px)", 1)[1]
        self.assertIn('grid-template-areas: "title langs" "nav nav"', narrow)
        self.assertNotRegex(css, r"\.section-nav\s*\{[^}]*border-bottom")
        self.assertNotIn(".banner { display: none", css)

    def test_sections_are_one_page_and_bilingual(self):
        html = (ROOT / "shopassist" / "pages" / "static" / "index.html").read_text(encoding="utf-8")
        script = (ROOT / "shopassist" / "pages" / "static" / "app.js").read_text(encoding="utf-8")
        css = (ROOT / "shopassist" / "pages" / "static" / "app.css").read_text(encoding="utf-8")
        self.assertIn('id="panel-demo"', html)
        self.assertIn('id="transcript"', html)
        self.assertLess(html.index('id="transcript"'), html.index('id="panel-architecture"'))
        self.assertRegex(html, r'id="panel-architecture"[^>]*\shidden')
        self.assertRegex(html, r'id="panel-evaluation"[^>]*\shidden')
        self.assertNotRegex(html, r'id="panel-demo"[^>]*\shidden')
        self.assertNotIn("architecture.html", html)
        self.assertNotIn("evaluation.html", html)
        for english, chinese in (
            ("Architecture", "架构"),
            ("Evaluation", "评测"),
            ("Background and design philosophy", "背景与设计原则"),
            ("What material is this shoe?", "这双鞋是什么材质？"),
            ("Is this shoe in stock?", "这双鞋有货吗？"),
            ("under $30", "$30"),
            ("under $40", "$40"),
            ("$50", "$50"),
            ("Layered retrieval", "分层检索"),
            ("Layered memory", "分层记忆"),
            ("one-shot", "一次性"),
            ("A timeout is not a business answer", "超时不是业务答案"),
            ("arrive tomorrow", "明天能不能到"),
            ("Model routing", "模型路由"),
            ("Fewer model calls", "减少大模型调用"),
            ("Context optimization", "上下文优化"),
            ("Tool-call optimization", "工具调用优化"),
            ("Circuit breaking and fallback", "熔断和降级"),
            ("LoRA", "LoRA"),
            ("DPO", "DPO"),
            ("Qwen", "Qwen"),
            ("development", "development"),
            ("regression", "regression"),
            ("online_sample", "online_sample"),
            ("judge_required", "judge_required"),
            ("schema_pass", "schema_pass"),
            ("production_kpi", "production_kpi"),
            ("example_only", "example_only"),
            ("mem-long-correction", "mem-long-correction"),
            ("Deterministic demo", "确定性演示"),
        ):
            self.assertIn(english, html, english)
            self.assertIn(chinese, html, chinese)
        self.assertIn("hashchange", script)
        self.assertIn("panel.hidden", script)
        self.assertNotIn("sessionStorage", script)
        self.assertNotIn("worker.terminate", script)
        self.assertEqual(script.count("localStorage.setItem"), 1)
        body = _function_body(script, "showSection")
        self.assertIn("hidden", body)
        self.assertIn("scenarios.close", body)
        self.assertNotIn("renderTranscript", body)
        self.assertNotIn("worker", body)
        self.assertNotIn("turns", body)
        self.assertIn("html[lang=\"zh-CN\"] .lang-zh", css)
        self.assertIn("[hidden] { display: none !important; }", css)
        self._assert_header_row(html, script, css)
        diagrams = json.loads((ROOT / "shopassist" / "pages" / "static" / "diagrams.json").read_text(encoding="utf-8"))
        slots = set(re.findall(r'data-diagram="([^"]+)"', html))
        ids = {diagram["id"] for diagram in diagrams["diagrams"]}
        self.assertEqual(slots, ids)
        self.assertGreaterEqual(len(ids), 8)
        blob = json.dumps(diagrams, ensure_ascii=False)
        for text in ("顾客这一轮", "Shopper turn", "$30", "$40", "$50", "LoRA SFT", "online_sample", "超时"):
            self.assertIn(text, blob, text)
        _assert_diagrams_fit(diagrams)

    def test_mock_sample_does_not_invent_live_or_trained_scores(self):
        from shopassist.pages.build import build_eval_sample

        sample = build_eval_sample()
        self.assertEqual(sample["label"], "mock_synthetic_demo")
        self.assertEqual(sample["evaluation_kind"], "mock_demo")
        self.assertEqual(sample["mode"], "mock")
        self.assertEqual(sample["counts"], {"cases": 38, "passed": 38, "regression_cases": 14, "regression_passed": 14})
        self.assertIsNone(sample["judge"]["score"])
        self.assertFalse(sample["judge"]["available"])
        self.assertIsNone(sample["production_kpi"])
        self.assertIsNone(sample["online_metrics"])
        self.assertFalse(sample["production_release"])
        self.assertFalse(sample["gpu_training_verified"])
        self.assertEqual(sample["online_sample_count"], 0)
        self.assertEqual(sample["online_fixture_records"], 0)
        self.assertEqual(sample["deidentified_fixture_records"], 0)
        self.assertEqual(sample["promotion_example_decision"], "example_only")
        self.assertIsNone(sample["release_gates"]["latency_budget_ms"])
        self.assertIsNone(sample["release_gates"]["token_budget"])
        self.assertIsNone(sample["release_gates"]["cost_budget"])
        self.assertFalse(sample["demo_gates"][-1]["enabled"])
        self.assertEqual(sample["demo_gates"][-1]["id"], "judge_required")
        self.assertTrue(all(row["passed"] is True and row["token_usage"] is None for row in sample["rows"]))
        self.assertEqual({row["token_usage_reason"] for row in sample["rows"]}, {"unavailable_for_mock"})
        self.assertIn("simple_skill", sample["rows"][4]["expected_routes"])
        catalog_ids = {row["case_id"] for row in sample["catalog_only"]}
        self.assertIn("mem-long-correction", catalog_ids)
        memory = next(row for row in sample["catalog_only"] if row["case_id"] == "mem-long-correction")
        self.assertEqual(memory["score_status"], "not_in_mock_baseline")
        self.assertIn("confirmed.budget == 13", memory["expected_predicates"])
        self.assertNotIn("online_sample", sample["membership_counts"])
        self.assertTrue(sample["counts_are_not_additive"])
        self.assertGreater(sample["unique_case_count"], sample["counts"]["cases"])


class _Dom(HTMLParser):
    _VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack = []
        self.nodes = {}
        self.order = []
        self.texts = {}
        self._capture = None

    def handle_starttag(self, tag, attrs):
        attr = dict(attrs)
        node = {"tag": tag, "id": attr.get("id") or "", "class": attr.get("class") or ""}
        if node["id"]:
            self.nodes[node["id"]] = {
                "tag": tag,
                "id": node["id"],
                "class": node["class"],
                "parent": self.stack[-1] if self.stack else None,
                "ancestors": list(self.stack),
            }
            self.order.append(node["id"])
            self.texts.setdefault(node["id"], [])
            self._capture = node["id"]
        if tag not in self._VOID:
            self.stack.append(node)

    def handle_endtag(self, tag):
        if self._capture and self.stack and self.stack[-1].get("id") == self._capture:
            self._capture = None
        if self.stack and self.stack[-1]["tag"] == tag:
            self.stack.pop()

    def handle_data(self, data):
        if self._capture:
            self.texts[self._capture].append(data)


def _css_rule(css: str, selector: str) -> str:
    match = re.search(re.escape(selector) + r"\s*\{([^}]*)\}", css)
    if not match:
        raise AssertionError(selector)
    return match.group(1)


def _function_body(script: str, name: str) -> str:
    marker = f"function {name}("
    start = script.find(marker)
    if start < 0:
        raise AssertionError(name)
    open_brace = script.find("{", start)
    depth = 0
    for index in range(open_brace, len(script)):
        if script[index] == "{":
            depth += 1
        elif script[index] == "}":
            depth -= 1
            if depth == 0:
                return script[open_brace : index + 1]
    raise AssertionError(name)


def _assert_diagrams_fit(spec: dict) -> None:
    import unicodedata

    def width(text: str) -> float:
        total = 0.0
        for char in text:
            total += 12.0 if unicodedata.east_asian_width(char) in {"W", "F"} else 6.4
        return total

    def separated(left: dict, right: dict) -> bool:
        return (
            left["x"] + left["w"] <= right["x"]
            or right["x"] + right["w"] <= left["x"]
            or left["y"] + left["h"] <= right["y"]
            or right["y"] + right["h"] <= left["y"]
        )

    for diagram in spec["diagrams"]:
        _, _, view_w, view_h = (float(part) for part in diagram["viewBox"].split())
        nodes = diagram.get("nodes") or []
        known = {node["id"] for node in nodes}
        for kind in ("nodes", "frames"):
            for node in diagram.get(kind) or []:
                if node["x"] < 0 or node["y"] < 0 or node["x"] + node["w"] > view_w + 0.1 or node["y"] + node["h"] > view_h + 0.1:
                    raise AssertionError(diagram["id"] + " outside")
                for line in str(node.get("en") or "").split("\n") + str(node.get("zh") or "").split("\n"):
                    if width(line) > node["w"] - 18:
                        raise AssertionError(diagram["id"] + " " + line)
        for index, left in enumerate(nodes):
            for right in nodes[index + 1 :]:
                if not separated(left, right):
                    raise AssertionError(diagram["id"] + " " + left["id"] + " " + right["id"])
        for edge in diagram.get("edges") or []:
            if edge["from"] not in known or edge["to"] not in known:
                raise AssertionError(diagram["id"])


if __name__ == "__main__":
    unittest.main()
