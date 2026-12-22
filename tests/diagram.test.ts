import { describe, expect, it } from "vitest";
import { describe as say, half, parseDiagram, place, wrap } from "../web/src/diagramLayout";

describe("diagrams in pages", () => {
  it("keeps the two sides of a dashed answer apart from its arrow", () => {
    const d = parseDiagram("sequenceDiagram\n  Phone->>Service: ask\n  Service-->>Phone: answer\n  my-app->>Phone: hello");
    expect(d).toMatchObject({ kind: "sequence", people: [{ id: "Phone" }, { id: "Service" }, { id: "my-app" }], steps: [{ dashed: false }, { from: "Service", to: "Phone", dashed: true }, { from: "my-app" }] });
  });

  it("reads boxes, labels and arrows of a flowchart, and says them in words", () => {
    const d = parseDiagram('flowchart LR\n  A[Phone] -->|asks| B{Known?}\n  B -.-> C(["Store"])');
    expect(d).toMatchObject({ kind: "flow", nodes: [{ id: "A", label: "Phone" }, { id: "B", shape: "choice" }, { id: "C", label: "Store", shape: "round" }], edges: [{ from: "A", to: "B", label: "asks" }, { dashed: true }] });
    for (const word of ["Phone", "asks", "Known?", "Store"]) expect(say(d!)).toContain(word);
  });

  it("never draws one box over another, sideways or downwards", () => {
    const d = parseDiagram("flowchart LR\n  A[One] --> B[Two]\n  A --> C[A much longer label that has to wrap somewhere]\n  B --> D[Four]\n  C --> D\n  D --> A");
    if (d?.kind !== "flow") throw new Error("not a flowchart");
    for (const down of [false, true]) {
      const p = place(d, down);
      p.nodes.forEach((a, n) => p.nodes.slice(n + 1).forEach((b) => expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${a.label} and ${b.label}`).toBe(true)));
      for (const n of p.nodes) expect(n.x >= p.x && n.y >= 0 && n.x + n.w <= p.x + p.w && n.y + n.h <= p.h, n.label).toBe(true);
    }
  });

  it("keeps the labels of a pair of arrows apart and inside the drawing", () => {
    const d = parseDiagram("flowchart LR\n  A[S] -->|new articles| B[T]\n  B -->|when there is a signal| A");
    if (d?.kind !== "flow") throw new Error("not a flowchart");
    const p = place(d, true), [a, b] = p.edges as [typeof p.edges[0], typeof p.edges[0]];
    expect(a.lx + half(a.label)).toBeLessThan(b.lx - half(b.label));
    for (const e of [a, b]) expect(e.lx - half(e.label) >= p.x && e.lx + half(e.label) <= p.x + p.w, e.label).toBe(true);
  });

  it("leaves what it cannot read as text", () => {
    for (const s of ["", "gantt\n  title x", "sequenceDiagram\n  loop every day\n  A->>B: x\n  end"]) expect(parseDiagram(s)).toBeNull();
    expect(wrap("one two three", 7)).toEqual(["one two", "three"]);
  });
});
