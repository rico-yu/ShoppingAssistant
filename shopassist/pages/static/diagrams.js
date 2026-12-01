const SVG_NS = "http://www.w3.org/2000/svg";

export function renderDiagrams(spec) {
  for (const diagram of spec.diagrams || []) {
    const slot = document.querySelector(`[data-diagram="${diagram.id}"]`);
    if (!slot) continue;
    slot.replaceChildren(drawDiagram(diagram));
  }
}

function drawDiagram(diagram) {
  const svg = el("svg");
  svg.setAttribute("class", "diagram");
  svg.setAttribute("viewBox", diagram.viewBox);
  svg.setAttribute("role", "img");
  const markerId = "arrow-" + diagram.id;
  svg.appendChild(defs(markerId));
  for (const frame of diagram.frames || []) drawFrame(svg, frame);
  const nodes = new Map((diagram.nodes || []).map((node) => [node.id, node]));
  for (const edge of diagram.edges || []) {
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    if (!from || !to) continue;
    svg.appendChild(drawEdge(from, to, edge.via, markerId));
  }
  for (const node of diagram.nodes || []) drawNode(svg, node);
  return svg;
}

function defs(markerId) {
  const defsNode = el("defs");
  const marker = el("marker");
  marker.setAttribute("id", markerId);
  marker.setAttribute("viewBox", "0 0 8 8");
  marker.setAttribute("markerWidth", "8");
  marker.setAttribute("markerHeight", "8");
  marker.setAttribute("refX", "7");
  marker.setAttribute("refY", "4");
  marker.setAttribute("orient", "auto");
  const path = el("path");
  path.setAttribute("d", "M0,0 L8,4 L0,8 Z");
  path.setAttribute("fill", "#0e6e6b");
  marker.appendChild(path);
  defsNode.appendChild(marker);
  return defsNode;
}

function drawFrame(svg, frame) {
  const rect = el("rect");
  rect.setAttribute("class", "frame");
  rect.setAttribute("x", frame.x);
  rect.setAttribute("y", frame.y);
  rect.setAttribute("width", frame.w);
  rect.setAttribute("height", frame.h);
  rect.setAttribute("rx", "14");
  svg.appendChild(rect);
  svg.appendChild(textBlock(frame.x, frame.y + 4, frame.w, 28, frame.en, "frame-title lang-en"));
  svg.appendChild(textBlock(frame.x, frame.y + 4, frame.w, 28, frame.zh, "frame-title lang-zh"));
}

function drawNode(svg, node) {
  const rect = el("rect");
  rect.setAttribute("class", "node tone-" + (node.tone || "plain"));
  rect.setAttribute("x", node.x);
  rect.setAttribute("y", node.y);
  rect.setAttribute("width", node.w);
  rect.setAttribute("height", node.h);
  rect.setAttribute("rx", "10");
  svg.appendChild(rect);
  const label = node.tone === "strong" ? "label on-strong" : "label";
  svg.appendChild(textBlock(node.x, node.y, node.w, node.h, node.en, label + " lang-en"));
  svg.appendChild(textBlock(node.x, node.y, node.w, node.h, node.zh, label + " lang-zh"));
}

function drawEdge(from, to, via, markerId) {
  const path = el("path");
  path.setAttribute("class", "edge");
  path.setAttribute("d", edgePath(from, to, via));
  path.setAttribute("marker-end", `url(#${markerId})`);
  return path;
}

function edgePath(from, to, via) {
  const x1 = from.x + from.w / 2;
  const y1 = from.y + from.h;
  const x2 = to.x + to.w / 2;
  const y2 = to.y;
  if (via && via.length) {
    const points = [[x1, y1], ...via, [x2, y2]];
    return points.map((point, index) => `${index === 0 ? "M" : "L"} ${point[0]} ${point[1]}`).join(" ");
  }
  const fromMid = from.y + from.h / 2;
  const toMid = to.y + to.h / 2;
  if (Math.abs(fromMid - toMid) < 2 && to.x >= from.x + from.w - 1) {
    return `M ${from.x + from.w} ${fromMid} L ${to.x} ${toMid}`;
  }
  if (Math.abs(x1 - x2) < 1) return `M ${x1} ${y1} L ${x2} ${y2}`;
  const mid = Math.round((y1 + y2) / 2);
  return `M ${x1} ${y1} L ${x1} ${mid} L ${x2} ${mid} L ${x2} ${y2}`;
}

function textBlock(x, y, w, h, value, className) {
  const text = el("text");
  text.setAttribute("class", className);
  text.setAttribute("text-anchor", "middle");
  text.setAttribute("dominant-baseline", "middle");
  const lines = String(value).split("\n");
  const lineHeight = 16;
  const first = y + h / 2 - ((lines.length - 1) * lineHeight) / 2;
  for (let index = 0; index < lines.length; index += 1) {
    const span = el("tspan");
    span.setAttribute("x", String(x + w / 2));
    span.setAttribute("y", String(first + index * lineHeight));
    span.textContent = lines[index];
    text.appendChild(span);
  }
  return text;
}

function el(name) {
  return document.createElementNS(SVG_NS, name);
}
