import { renderDiagrams } from "./diagrams.js";

const base = new URL("./", document.baseURI);
const params = new URLSearchParams(location.search);
const transcript = document.querySelector("#transcript");
const chips = document.querySelector("#chips");
const message = document.querySelector("#message");
const send = document.querySelector("#send");
const cancel = document.querySelector("#cancel");
const status = document.querySelector("#status");
const traceBody = document.querySelector("#trace-body");
const scenarios = document.querySelector("#scenarios");

let config = null;
let locale = "en";
let worker = null;
let request = 0;
let active = 0;
let ready = false;
let consult = null;
let entryId = "";
let pendingProduct = "";
let turns = [];
let sessionGen = 0;
let activeScenario = null;
let presentTimer = 0;
let presentGen = 0;
const inflight = new Map();
const SECTIONS = ["demo", "architecture", "evaluation"];
let evalSample = null;

const t = () => config.ui[locale];

init();

async function init() {
  config = await (await fetch(new URL("demo-config.json", base))).json();
  locale = chosenLocale();
  entryId = chosenProduct();
  applyChrome();
  document.querySelector("#lang-en").addEventListener("click", () => setLocale("en"));
  document.querySelector("#lang-zh").addEventListener("click", () => setLocale("zh"));
  document.querySelector("#open-scenarios").addEventListener("click", () => scenarios.showModal());
  document.querySelector("#close-scenarios").addEventListener("click", () => scenarios.close());
  document.querySelector("#nav-demo").addEventListener("click", () => setSection("demo"));
  document.querySelector("#nav-architecture").addEventListener("click", () => setSection("architecture"));
  document.querySelector("#nav-evaluation").addEventListener("click", () => setSection("evaluation"));
  window.addEventListener("hashchange", () => showSection(sectionFromHash()));
  showSection(sectionFromHash());
  loadDiagrams();
  loadEvalSample();
  document.querySelector("#composer").addEventListener("submit", (event) => {
    event.preventDefault();
    submitUser();
  });
  message.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submitUser();
    }
  });
  cancel.addEventListener("click", () => {
    stopPresentation();
    if (active) inflight.delete(active);
    clearProgress();
    active = 0;
    cancel.hidden = true;
    send.disabled = !ready;
    status.textContent = t().cancelled;
    renderTranscript();
  });
  renderTranscript();
  renderTrace();
  bootWorker();
}

function chosenLocale() {
  const query = params.get("locale");
  if (query === "en" || query === "zh") return query;
  try {
    const stored = localStorage.getItem(config.locale_storage_key);
    if (stored === "en" || stored === "zh") return stored;
  } catch (error) {
    /* storage can be blocked; English stays the default */
  }
  return config.default_locale === "zh" ? "zh" : "en";
}

function chosenProduct() {
  const query = params.get("product");
  if (query && /^(?:prod-[a-z0-9-]+|syn-p-[0-9]+)$/.test(query)) return query;
  return config.default_product_id;
}

function setLocale(next) {
  locale = next;
  try {
    localStorage.setItem(config.locale_storage_key, next);
  } catch (error) {
    /* ignore */
  }
  applyChrome();
  renderTranscript();
  renderTrace();
}

function applyChrome() {
  const text = t();
  document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
  document.title = "Shopping Assistant";
  document.querySelector("#product-title").textContent = document.title;
  document.querySelector("#brand-name").textContent = locale === "zh" ? config.brand_zh : config.brand;
  document.querySelector("#guest").textContent = text.guest;
  document.querySelector("#banner").textContent = text.banner;
  document.querySelector("#langs").setAttribute("aria-label", text.language);
  document.querySelector("#lang-en").setAttribute("aria-pressed", locale === "en" ? "true" : "false");
  document.querySelector("#lang-zh").setAttribute("aria-pressed", locale === "zh" ? "true" : "false");
  document.querySelector("#open-scenarios").textContent = text.scenarios;
  document.querySelector("#scenarios-title").textContent = text.scenarios;
  document.querySelector("#close-scenarios").textContent = text.close_scenarios;
  document.querySelector("#trace-title").textContent = text.trace_title;
  document.querySelector("#trace-panel").setAttribute("aria-label", text.trace_title);
  document.querySelector("#message-label").textContent = text.message_label;
  message.placeholder = text.placeholder;
  message.maxLength = config.max_message_chars;
  const sectionNav = document.querySelector("#section-nav");
  sectionNav.setAttribute("aria-label", sectionNav.getAttribute(locale === "zh" ? "data-label-zh" : "data-label-en"));
  document.querySelector("#send").textContent = text.send;
  document.querySelector("#cancel").textContent = text.cancel;
  chips.setAttribute("aria-label", text.shortcuts);
  chips.replaceChildren();
  const prompts = activeScenario ? activeScenario.suggestions[locale] : (config.prompts[locale] || []).map((item) => item.text);
  for (const prompt of prompts) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = prompt;
    button.addEventListener("click", () => submitUser(prompt));
    chips.appendChild(button);
  }
  renderScenarios();
  if (ready && !active) status.textContent = text.ready;
}

function renderScenarios() {
  const list = document.querySelector("#scenario-list");
  list.replaceChildren();
  const note = document.createElement("p");
  note.className = "note";
  note.textContent = t().call_note;
  list.appendChild(note);
  for (const scenario of config.scenarios) {
    const block = document.createElement("article");
    block.className = "scenario";
    block.dataset.scenario = scenario.id;
    const photos = document.createElement("div");
    photos.className = "scenario-photos";
    for (const productId of scenario.product_ids) {
      const img = productImage(productId, productId);
      if (img) photos.appendChild(img);
    }
    const copy = document.createElement("div");
    copy.className = "scenario-copy";
    const title = document.createElement("h3");
    title.textContent = scenario.purpose[locale];
    const sample = document.createElement("p");
    sample.className = "sample";
    sample.textContent = scenario.samples[locale];
    const counts = document.createElement("p");
    counts.className = "note call-count";
    counts.textContent = fill(t().call_count, {
      ca: scenario.calls.ca,
      pa: scenario.calls.pa,
      total: scenario.calls.ca + scenario.calls.pa,
    });
    const limits = document.createElement("p");
    limits.className = "note";
    limits.textContent = scenario.limits[locale];
    copy.append(title, sample, counts, limits);
    const enter = document.createElement("button");
    enter.type = "button";
    enter.className = "enter";
    enter.textContent = t().enter;
    enter.addEventListener("click", () => enterScenario(scenario));
    block.append(photos, copy, enter);
    list.appendChild(block);
  }
}

function enterScenario(scenario) {
  if (location.hash === "#architecture" || location.hash === "#evaluation") setSection("demo");
  const productId = scenario.product_ids[0];
  stopPresentation();
  sessionGen += 1;
  activeScenario = scenario;
  turns = [];
  consult = null;
  pendingProduct = productId;
  message.value = "";
  inflight.clear();
  active = 0;
  cancel.hidden = true;
  clearProgress();
  scenarios.close();
  applyChrome();
  renderTranscript();
  renderTrace();
  if (!ready) {
    status.textContent = t().boot_runtime;
    return;
  }
  status.textContent = t().working;
  postSession(productId, sessionGen, "reset");
}

function onWorker(event) {
  const data = event.data || {};
  if (data.type === "boot") {
    const text = t();
    status.textContent = data.stage === "sqlite" ? text.boot_sqlite : data.stage === "runtime" ? text.boot_runtime : text.boot_pyodide;
    return;
  }
  if (data.type === "ready") {
    ready = true;
    const productId = pendingProduct || entryId;
    pendingProduct = "";
    postSession(productId, sessionGen, "consult");
    return;
  }
  if (data.type === "consult" || data.type === "reset") {
    const meta = inflight.get(data.id);
    inflight.delete(data.id);
    if (!meta || meta.gen !== sessionGen) return;
    finishWait();
    const body = data.payload || {};
    const result = data.type === "reset" ? body.consult : body;
    turns = [];
    if (!result || !result.ok) {
      consult = null;
      renderTranscript();
      renderTrace();
      showNote(t().unknown_product);
      status.textContent = t().ready;
      return;
    }
    consult = result;
    if (!activeScenario && result.product_id) {
      activeScenario = config.scenarios.find((item) => item.id === "consult_price" && item.product_ids[0] === result.product_id) || null;
      applyChrome();
    }
    renderTranscript();
    renderTrace();
    status.textContent = t().ready;
    return;
  }
  if (data.type === "result") {
    const meta = inflight.get(data.id);
    inflight.delete(data.id);
    if (!meta || meta.gen !== sessionGen) return;
    if (!data.turn || data.turn.ok === false) {
      clearProgress();
      finishWait();
      showNote(t().runtime_error);
      return;
    }
    beginPresentation(meta, data.turn);
    return;
  }
  if (data.type === "error") {
    const meta = inflight.get(data.id);
    inflight.delete(data.id);
    if (meta && meta.gen !== sessionGen) return;
    clearProgress();
    finishWait();
    showNote(t().runtime_error);
  }
}

function postSession(productId, gen, kind) {
  request += 1;
  active = request;
  inflight.set(active, { kind, gen, productId });
  send.disabled = true;
  cancel.hidden = false;
  status.textContent = t().working;
  worker.postMessage({ type: kind, id: active, product_id: productId });
}

function submitUser(text) {
  const value = (text ?? message.value).trim();
  if (!ready || !value || active) return;
  message.value = "";
  request += 1;
  active = request;
  inflight.set(active, { kind: "turn", gen: sessionGen, text: value });
  send.disabled = true;
  cancel.hidden = false;
  status.textContent = t().working;
  worker.postMessage({ type: "turn", id: active, text: value });
}

function finishWait() {
  active = 0;
  send.disabled = !ready;
  cancel.hidden = true;
}

function renderTranscript() {
  transcript.replaceChildren();
  if (consult && consult.card) {
    const block = document.createElement("article");
    block.className = "bubble assistant";
    const stack = document.createElement("div");
    stack.className = "stack";
    stack.appendChild(welcomeGallery());
    const welcome = document.createElement("div");
    welcome.className = "text";
    welcome.dataset.role = "welcome";
    welcome.textContent = activeScenario ? activeScenario.welcome[locale] : t().welcome;
    if (activeScenario && activeScenario.context_note) {
      const context = document.createElement("p");
      context.className = "note";
      context.dataset.role = "context";
      context.textContent = activeScenario.context_note[locale];
      stack.appendChild(context);
    }
    const note = document.createElement("p");
    note.className = "note";
    note.textContent = t().no_checkout;
    stack.append(welcome, note);
    block.appendChild(stack);
    transcript.appendChild(block);
  }
  for (const item of turns) transcript.appendChild(turnBlock(item));
  transcript.scrollTop = transcript.scrollHeight;
}

function turnBlock(item) {
  const wrap = document.createElement("div");
  wrap.className = "exchange";
  const user = document.createElement("article");
  user.className = "bubble user";
  const said = document.createElement("div");
  said.className = "text";
  said.textContent = item.user;
  user.appendChild(said);
  if (item.pending) {
    wrap.appendChild(user);
    return wrap;
  }
  const assistant = document.createElement("article");
  assistant.className = "bubble assistant";
  const stack = document.createElement("div");
  stack.className = "stack";
  const reply = document.createElement("div");
  reply.className = "text reply";
  const full = displayReply(item.turn);
  reply.textContent = typeof item.revealed === "string" ? item.revealed : full;
  stack.appendChild(reply);
  if (item.revealed == null) {
    for (const card of item.turn.display_cards || []) {
      if (card.fields && card.fields.price != null) stack.appendChild(productCard(card));
    }
  }
  assistant.appendChild(stack);
  wrap.append(user, assistant);
  return wrap;
}

function displayReply(turn) {
  const text = t();
  if (turn.route_reason_code === "unrecognized") return text.unsupported_demo;
  if (turn.route === "clarification" && turn.reply_text) return turn.reply_text;
  if ((turn.cards || []).filter((card) => card.fields && card.fields.price != null).length > 1) return text.several;
  const price = (turn.cards || []).find((card) => card.fields && card.fields.price != null);
  if (price) return fill(text.price_line, { price: price.fields.price, currency: money(price.currency || "USD"), stock: price.fields.stock });
  const days = (turn.facts || []).find((fact) => fact.field === "window_days");
  if (days) return fill(text.returns_line, { days: days.value });
  const knowledge = (turn.skills || []).some((item) => item.skill_id === "knowledge_retrieve");
  const policyFacts = (turn.facts || []).filter((fact) => fact.field && fact.field !== "window_days");
  if (knowledge && policyFacts.length) {
    const rendered = policyFacts.map((fact) => `${fact.field}=${fact.value} (${fact.doc_id || ""})`).join("; ");
    return fill(text.knowledge_line, { facts: rendered });
  }
  if (turn.shipment && text.shipment[turn.shipment.availability]) {
    const facts = turn.shipment.facts || {};
    const extra = ["tracking_number", "logistics_status", "eta"].filter((key) => facts[key]).map((key) => `${key} ${facts[key]}`).join(", ");
    return extra ? `${text.shipment[turn.shipment.availability]} ${extra}` : text.shipment[turn.shipment.availability];
  }
  if ((turn.limitations || []).some((item) => item.code === "no_match" || item.code === "retrieval_miss")) return text.no_match;
  return text.unsupported;
}

function productCard(card) {
  const node = document.createElement("article");
  node.className = "product-card";
  const img = productImage(card.product_id, card.name || card.product_id);
  if (img) node.appendChild(img);
  const copy = document.createElement("div");
  const name = document.createElement("strong");
  name.textContent = card.name || card.product_id;
  const id = document.createElement("div");
  id.className = "note";
  id.textContent = card.product_id;
  const price = document.createElement("div");
  price.className = "price";
  price.textContent = `${card.fields.price} ${money(card.currency || "USD")}`;
  const meta = document.createElement("div");
  meta.className = "note";
  meta.textContent = ["stock", "color", "size", "material"].filter((key) => card.fields[key] != null && card.fields[key] !== "").map((key) => `${t().fields[key]} ${card.fields[key]}`).join(" · ");
  copy.append(name, id, price, meta);
  node.appendChild(copy);
  return node;
}

function productImage(productId, name) {
  const rel = config.images && config.images[productId];
  if (!rel) return null;
  const img = document.createElement("img");
  img.className = "product-photo";
  img.alt = name || productId;
  img.src = new URL(rel, base).href;
  return img;
}

function renderTrace() {
  traceBody.replaceChildren();
  if (!turns.length) {
    traceBody.appendChild(note(t().trace_empty));
    return;
  }
  for (const item of turns) {
    const block = document.createElement("section");
    block.className = "trace-turn";
    const title = document.createElement("h3");
    title.textContent = item.user;
    block.appendChild(title);
    block.appendChild(traceNodes(item.turn));
    traceBody.appendChild(block);
  }
}

function traceNodes(turn) {
  const root = document.createElement("div");
  addRow(root, t().request, turn.request_id);
  addRow(root, t().duration, `${turn.duration_ms} ${t().duration_suffix}`);
  addRow(root, t().route, `${t().routes[turn.route] || turn.route} · ${turn.route_reason_code || ""}`);
  addRow(root, t().planner, turn.planner_invoked ? t().planner_yes : t().planner_no);
  addRow(root, t().terminal, `${t().terminals[turn.terminal && turn.terminal.status] || ""} · ${(turn.terminal && turn.terminal.reason_code) || ""}`);
  const invocations = turn.model_invocations || [];
  const caCount = invocations.filter((item) => item.agent === "ca").length;
  const paCount = invocations.filter((item) => item.agent === "pa").length;
  const networkCount = invocations.filter((item) => item.network).length;
  addRow(root, t().sim_ca, String(caCount), "sim-ca");
  addRow(root, t().sim_pa, String(paCount), "sim-pa");
  addRow(root, t().sim_total, String(caCount + paCount), "sim-total");
  addRow(root, t().sim_network, String(networkCount), "sim-network");
  if (turn.rule) addRow(root, t().rule, `${turn.rule.kind} · ${turn.rule.intent || ""}`, "rule");
  addRow(root, t().tool_count, String(turn.tool_count != null ? turn.tool_count : (turn.tools || []).length), "tool-count");
  addRow(root, t().retry_count, String(turn.retry_count || 0), "retry-count");
  addRow(root, t().model, turn.simulated_model ? t().model_simulated : (turn.model_called ? "called" : t().model_no));
  invocations.forEach((call, index) => {
    const line = document.createElement("p");
    line.className = "model-call";
    line.textContent = `${index + 1}. ${call.agent} ${call.phase} · ${call.adapter || ""} · ${call.network ? "network" : "simulated · no network"}`;
    root.appendChild(line);
  });
  addRow(root, t().gate, fill(t().gate_line, {
    allowed: turn.evidence_gate ? turn.evidence_gate.allowed_count : 0,
    blocked: turn.evidence_gate && turn.evidence_gate.blocked ? turn.evidence_gate.blocked.length : 0,
  }));
  for (const skill of turn.skills || []) {
    const line = document.createElement("p");
    line.textContent = `${t().skill} ${skill.skill_id} · ${skill.status}`;
    root.appendChild(line);
  }
  for (const tool of turn.tools || []) {
    const line = document.createElement("p");
    line.textContent = `${tool.tool} · ${tool.status} · ${t().tool_note}`;
    root.appendChild(line);
  }
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = t().details;
  const pre = document.createElement("pre");
  pre.textContent = JSON.stringify({ tools: turn.tools, evidence_gate: turn.evidence_gate, engine: turn.reply_text }, null, 2);
  details.append(summary, pre);
  root.appendChild(details);
  return root;
}

function showNote(text) {
  const node = document.createElement("p");
  node.className = "note";
  node.dataset.role = "notice";
  node.textContent = text;
  transcript.appendChild(node);
}

function addRow(root, label, value, key) {
  const row = document.createElement("div");
  row.className = "row";
  if (key) row.dataset.trace = key;
  const name = document.createElement("span");
  name.textContent = label;
  const val = document.createElement("b");
  val.textContent = value == null ? "" : String(value);
  row.append(name, val);
  root.appendChild(row);
}

function note(text) {
  const node = document.createElement("p");
  node.className = "note";
  node.textContent = text;
  return node;
}

function welcomeGallery() {
  const wrap = document.createElement("div");
  wrap.className = "welcome-products";
  if (consult.card) wrap.appendChild(productCard(consult.card));
  return wrap;
}

function beginPresentation(meta, turn) {
  const gen = meta.gen;
  stopPresentation();
  presentGen = gen;
  const steps = turn.presentation || [];
  let index = 0;
  const motion = reducedMotion();
  const stepMs = motion ? 0 : Number(config.stream.step_ms) || 0;
  turns.push({ user: meta.text, turn, revealed: "", pending: true });
  renderTranscript();
  renderTrace();
  const streamLabel = t().stream_label;
  showProgress(steps.length ? `${streamLabel} ${progressText(steps[0])}` : streamLabel);
  index = steps.length ? 1 : 0;
  const tick = () => {
    if (gen !== sessionGen || gen !== presentGen) return;
    if (index < steps.length) {
      showProgress(`${streamLabel} ${progressText(steps[index])}`);
      index += 1;
      presentTimer = window.setTimeout(tick, stepMs);
      return;
    }
    streamReply(gen, meta, turn);
  };
  presentTimer = window.setTimeout(tick, stepMs);
}

function streamReply(gen, meta, turn) {
  if (gen !== sessionGen || gen !== presentGen) return;
  const answer = displayReply(turn);
  const item = turns[turns.length - 1];
  if (!item || item.user !== meta.text) return;
  item.pending = false;
  item.revealed = "";
  const motion = reducedMotion();
  const size = motion ? Math.max(answer.length, 1) : Math.max(1, Number(config.stream.chunk_chars) || 24);
  const gap = motion ? 0 : Number(config.stream.chunk_ms) || 0;
  let cursor = 0;
  const pump = () => {
    if (gen !== sessionGen || gen !== presentGen) return;
    cursor = Math.min(answer.length, cursor + size);
    item.revealed = cursor >= answer.length ? null : answer.slice(0, cursor);
    if (item.revealed == null) {
      clearProgress();
      presentTimer = 0;
      renderTranscript();
      renderTrace();
      status.textContent = t().done;
      finishWait();
      return;
    }
    const node = transcript.querySelector(".exchange:last-of-type .reply");
    if (node) node.textContent = item.revealed;
    presentTimer = window.setTimeout(pump, gap);
  };
  pump();
}

function showProgress(text) {
  let node = transcript.querySelector(".progress-live");
  if (!node) {
    node = document.createElement("p");
    node.className = "progress-live";
    node.setAttribute("role", "status");
    transcript.appendChild(node);
  }
  node.textContent = text;
}

function clearProgress() {
  const node = transcript.querySelector(".progress-live");
  if (node) node.remove();
}

function stopPresentation() {
  if (turns.length && (turns[turns.length - 1].pending || typeof turns[turns.length - 1].revealed === "string")) turns.pop();
  presentGen += 1;
  if (presentTimer) window.clearTimeout(presentTimer);
  presentTimer = 0;
}

function reducedMotion() {
  return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function progressText(step) {
  if (!step) return t().sim_running;
  if (step.kind === "grounded") {
    const bits = (step.facts || []).map((fact) => `${fact.field}=${fact.value}`).join(", ");
    return `${t().validated_facts} ${bits}`;
  }
  if (step.agent === "ca" && step.route === "complex_handoff") return t().sim_ca_handoff;
  if (step.agent === "ca" && step.skill_id) return fill(t().sim_ca_tool, { skill: step.skill_id });
  if (step.agent === "pa") return fill(t().sim_pa, { phase: step.phase || "", skill: step.skill_id || "" }).replace(/\s+/g, " ").trim();
  return t().sim_running;
}

function bootWorker() {
  worker = new Worker(new URL("worker.js", base), { type: "module" });
  worker.onmessage = onWorker;
  worker.postMessage({ type: "boot", indexURL: new URL("vendor/pyodide/", base).href });
}

function fill(template, values) {
  return String(template).replace(/\{(\w+)\}/g, (_, key) => values[key] == null ? "" : String(values[key]));
}

function money(currency) {
  if (locale === "zh" && currency === "USD") return "美元";
  return currency || "";
}

function knownSection(name) {
  return SECTIONS.includes(name) ? name : "demo";
}

function sectionFromHash() {
  return knownSection(String(location.hash || "").replace(/^#/, ""));
}

function showSection(name) {
  const next = knownSection(name);
  for (const id of SECTIONS) {
    const panel = document.querySelector("#panel-" + id);
    const tab = document.querySelector("#nav-" + id);
    const on = id === next;
    if (panel) panel.hidden = !on;
    if (tab) tab.setAttribute("aria-selected", on ? "true" : "false");
    if (tab) tab.tabIndex = on ? 0 : -1;
  }
  if (next !== "demo" && scenarios.open) scenarios.close();
}

function setSection(name) {
  const next = knownSection(name);
  showSection(next);
  if (location.hash !== "#" + next) location.hash = next;
}

function bilingual(en, zh) {
  const fragment = document.createDocumentFragment();
  const english = document.createElement("span");
  english.className = "lang-en";
  english.textContent = en;
  const chinese = document.createElement("span");
  chinese.className = "lang-zh";
  chinese.textContent = zh;
  fragment.append(english, chinese);
  return fragment;
}

async function loadDiagrams() {
  try {
    const response = await fetch(new URL("diagrams.json", base));
    if (!response.ok) throw new Error("missing");
    renderDiagrams(await response.json());
  } catch (error) {
    for (const slot of document.querySelectorAll("[data-diagram]")) {
      const note = document.createElement("p");
      note.className = "note";
      note.appendChild(bilingual("Diagram did not load.", "图没有载入。"));
      slot.replaceChildren(note);
    }
  }
}

async function loadEvalSample() {
  try {
    const response = await fetch(new URL("eval-sample.json", base));
    if (!response.ok) throw new Error("missing");
    evalSample = await response.json();
  } catch (error) {
    evalSample = null;
  }
  renderEvalSample();
}

function renderEvalSample() {
  const root = document.querySelector("#eval-dynamic");
  if (!root) return;
  root.replaceChildren();
  if (!evalSample) {
    const note = document.createElement("p");
    note.className = "note";
    note.appendChild(bilingual(
      "The checked-in mock sample did not load. The standards above still stand. No live score is implied.",
      "已入库的模拟样本没有载入。上面的标准仍然有效。这不表示有线上分数。"
    ));
    root.appendChild(note);
    return;
  }
  const sample = evalSample;
  const grid = document.createElement("div");
  grid.className = "metric-grid";
  grid.append(
    metric("mock-pass", `${sample.counts.passed} / ${sample.counts.cases}`, "Mock baseline pass", "模拟基线通过"),
    metric("regression-pass", `${sample.counts.regression_passed} / ${sample.counts.regression_cases}`, "Regression rows in that baseline", "其中回归流程划分"),
    metric("judge-score", String(sample.judge.score), "judge.score", "judge.score"),
    metric("tokens", String(sample.rows[0] ? sample.rows[0].token_usage : null), "token_usage", "token_usage"),
    metric("online-sample", String(sample.online_sample_count), "online_sample cases", "online_sample 用例"),
    metric("production-kpi", String(sample.production_kpi), "production_kpi", "production_kpi"),
    metric("gpu", String(sample.gpu_training_verified), "gpu_training_verified", "gpu_training_verified"),
    metric("release", String(sample.production_release), "production_release", "production_release")
  );
  root.appendChild(grid);
  const source = document.createElement("p");
  source.appendChild(bilingual(
    `Source ${sample.source}. evaluation_kind ${sample.evaluation_kind}. mode ${sample.mode}. profile ${sample.threshold_profile}. Judge reason ${sample.judge.reason}. Rubric ids ${sample.judge.rubric_ids.join(", ")}. Token reason ${sample.rows[0].token_usage_reason}. Online fixture records ${sample.online_fixture_records}. Deidentified fixture records ${sample.deidentified_fixture_records}. Promotion decision ${sample.promotion_example_decision}.`,
    `来源 ${sample.source}。evaluation_kind ${sample.evaluation_kind}。模式 ${sample.mode}。档位 ${sample.threshold_profile}。评判原因 ${sample.judge.reason}。清单编号 ${sample.judge.rubric_ids.join(", ")}。Token 原因 ${sample.rows[0].token_usage_reason}。线上示例记录 ${sample.online_fixture_records}。脱敏示例记录 ${sample.deidentified_fixture_records}。晋升决策 ${sample.promotion_example_decision}。`
  ));
  root.appendChild(source);
  root.appendChild(heading("Demo gates from the checked-in file", "已入库文件里的演示门禁"));
  root.appendChild(makeTable(
    [["id", "id"], ["metric", "metric"], ["enabled", "enabled"], ["critical", "critical"]],
    sample.demo_gates,
    (gate) => rowOf([gate.id, gate.metric, gate.enabled, gate.critical])
  ));
  root.appendChild(heading("Release-gate budgets", "发布门禁预算"));
  const release = sample.release_gates;
  root.appendChild(makeTable(
    [["field", "字段"], ["value", "值"]],
    ["allowed_pass_rate_drop", "core_regression_min_pass_rate", "latency_budget_ms", "token_budget", "cost_budget"].map((key) => ({ field: key, value: release[key] })),
    (item) => rowOf([item.field, item.value])
  ));
  const releaseNote = document.createElement("p");
  releaseNote.className = "note";
  releaseNote.appendChild(bilingual("Source note from configs/release_gates.json: ", "configs/release_gates.json 的原文： "));
  const quoted = document.createElement("span");
  quoted.textContent = release.note;
  releaseNote.appendChild(quoted);
  root.appendChild(releaseNote);
  root.appendChild(heading("Pipeline split inside the mock baseline", "模拟基线里的流程划分"));
  const splits = Object.keys(sample.by_split).sort();
  root.appendChild(makeTable(
    [["split", "split"], ["cases", "用例"], ["passed", "通过"]],
    splits.map((name) => ({ split: name, ...sample.by_split[name] })),
    (item) => rowOf([item.split, item.cases, item.passed])
  ));
  root.appendChild(heading("Suite membership is not additive", "套件成员数不能相加"));
  const membership = sample.membership_counts || {};
  root.appendChild(makeTable(
    [["suite", "套件"], ["memberships", "成员数"]],
    ["development", "regression", "online_sample"].map((name) => ({ suite: name, memberships: membership[name] == null ? 0 : membership[name] })),
    (item) => rowOf([item.suite, item.memberships])
  ));
  const overlap = document.createElement("p");
  overlap.className = "note";
  overlap.appendChild(bilingual(
    `Unique catalog cases ${sample.unique_case_count}. Synthetic demos ${sample.synthetic_demo_count}. online_sample_count ${sample.online_sample_count}. production_sample_count ${sample.production_sample_count}. Catalog ${sample.catalog_version}.`,
    `目录中的独立用例 ${sample.unique_case_count}。合成演示 ${sample.synthetic_demo_count}。online_sample_count ${sample.online_sample_count}。production_sample_count ${sample.production_sample_count}。目录 ${sample.catalog_version}。`
  ));
  root.appendChild(overlap);
  root.appendChild(heading("Scenario rollup in the mock baseline", "模拟基线中的场景汇总"));
  const scenarioNames = Object.keys(sample.scenarios).sort();
  root.appendChild(makeTable(
    [["scenario_id", "scenario_id"], ["cases", "用例"], ["passed", "通过"], ["unsupported_claim_count", "unsupported_claim_count"]],
    scenarioNames.map((name) => ({ scenario_id: name, ...sample.scenarios[name] })),
    (item) => rowOf([item.scenario_id, item.cases, item.passed, item.unsupported_claim_count])
  ));
  root.appendChild(heading("Mock baseline rows", "模拟基线明细"));
  root.appendChild(makeTable(
    [
      ["case_id", "case_id"],
      ["split", "split"],
      ["suites", "suites"],
      ["scenario_id", "scenario_id"],
      ["expected route", "期望路由"],
      ["synthetic_demo", "synthetic_demo"],
      ["mock pass", "模拟通过"],
      ["tool calls", "工具调用"],
      ["unnecessary_planner", "unnecessary_planner"],
      ["unsupported claims", "无证据表述"],
      ["hard violations", "硬约束违规"],
      ["tokens", "token"],
    ],
    sample.rows,
    (item) => {
      const tr = document.createElement("tr");
      tr.append(
        textCell(item.case_id),
        textCell(item.split),
        textCell((item.suites || []).join(", ")),
        textCell(item.scenario_id),
        textCell((item.expected_routes || []).join(" → ")),
        textCell(item.synthetic_demo),
        passCell(item.passed),
        textCell(item.tool_call_count),
        textCell(item.unnecessary_planner),
        textCell(item.unsupported_claim_count),
        textCell(item.hard_constraint_violations),
        textCell(item.token_usage)
      );
      return tr;
    }
  ));
  root.appendChild(heading("Catalog cases with no mock-baseline score", "目录中没有模拟基线分数的用例"));
  root.appendChild(makeTable(
    [
      ["case_id", "case_id"],
      ["split", "split"],
      ["suites", "suites"],
      ["critical", "critical"],
      ["expected predicates", "期望谓词"],
      ["score", "分数"],
    ],
    sample.catalog_only,
    (item) => rowOf([
      item.case_id,
      item.split,
      (item.suites || []).join(", "),
      item.critical,
      (item.expected_predicates || []).join("; "),
      item.score_status,
    ])
  ));
}

function metric(key, value, en, zh) {
  const node = document.createElement("div");
  node.className = "metric";
  node.dataset.metric = key;
  const strong = document.createElement("b");
  strong.textContent = value;
  const label = document.createElement("div");
  label.appendChild(bilingual(en, zh));
  node.append(strong, label);
  return node;
}

function heading(en, zh) {
  const node = document.createElement("h4");
  node.appendChild(bilingual(en, zh));
  return node;
}

function makeTable(headers, records, fillRow) {
  const wrap = document.createElement("div");
  wrap.className = "table-scroll";
  const table = document.createElement("table");
  table.className = "sample";
  const head = document.createElement("thead");
  const hr = document.createElement("tr");
  for (const [en, zh] of headers) {
    const th = document.createElement("th");
    th.scope = "col";
    th.appendChild(bilingual(en, zh));
    hr.appendChild(th);
  }
  head.appendChild(hr);
  const body = document.createElement("tbody");
  for (const record of records) body.appendChild(fillRow(record));
  table.append(head, body);
  wrap.appendChild(table);
  return wrap;
}

function rowOf(values) {
  const tr = document.createElement("tr");
  for (const value of values) tr.appendChild(textCell(value));
  return tr;
}

function textCell(value) {
  const td = document.createElement("td");
  td.textContent = value == null ? "null" : String(value);
  return td;
}

function passCell(value) {
  const td = document.createElement("td");
  if (value === true) td.appendChild(bilingual("pass", "通过"));
  else if (value === false) td.appendChild(bilingual("fail", "未通过"));
  else td.appendChild(bilingual("no score", "无分数"));
  return td;
}
