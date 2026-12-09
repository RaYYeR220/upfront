"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { GraphStep, ServGraph } from "@/lib/serv-graphs";

type Edge = { from: string; to: string; when: string | null; back: boolean };

/** Rows by longest path from the entry step; edges that loop back are drawn apart. */
function layout(g: ServGraph) {
  const byId = new Map(g.steps.map((s) => [s.id, s]));
  const edges: Edge[] = [];
  const onStack = new Set<string>();
  const done = new Set<string>();
  const backKeys = new Set<string>();
  const visit = (id: string) => {
    onStack.add(id);
    for (const n of byId.get(id)?.next ?? []) {
      const [to] = n.split("|");
      if (onStack.has(to!)) backKeys.add(`${id}>${to}`);
      else if (!done.has(to!)) visit(to!);
    }
    onStack.delete(id);
    done.add(id);
  };
  visit(g.entryStepId);
  for (const s of g.steps) {
    for (const n of s.next) {
      const [to, when] = n.split("|");
      if (edges.some((e) => e.from === s.id && e.to === to)) continue;
      edges.push({ from: s.id, to: to!, when: when ?? null, back: backKeys.has(`${s.id}>${to}`) });
    }
  }
  const rank = new Map<string, number>([[g.entryStepId, 0]]);
  for (let pass = 0; pass < g.steps.length; pass++) {
    for (const e of edges) {
      if (e.back || !rank.has(e.from)) continue;
      const r = rank.get(e.from)! + 1;
      if ((rank.get(e.to) ?? -1) < r) rank.set(e.to, r);
    }
  }
  const rows: GraphStep[][] = [];
  for (const s of g.steps) {
    const r = rank.get(s.id) ?? 0;
    (rows[r] ??= []).push(s);
  }
  return { rows: rows.filter(Boolean), edges };
}

const label = (id: string) => id.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

const KIND: Record<GraphStep["kind"], { name: string; chip: string; dot: string }> = {
  script: { name: "Code", chip: "border-line2 bg-white/[0.02] text-ink2", dot: "bg-ink3" },
  decision: { name: "Decision", chip: "border-[rgba(143,217,168,0.45)] bg-[rgba(143,217,168,0.06)] text-ink", dot: "bg-ok" },
  agent: { name: "Agent", chip: "border-rose-b bg-rose-a text-ink", dot: "bg-rose" },
};

export function GraphLegend() {
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-2 text-[13px] text-ink3">
      <span className="inline-flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-ink3" />Code: generated JavaScript, no model, no cost</span>
      <span className="inline-flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-ok" />Decision: Jev, typed answers only</span>
      <span className="inline-flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-rose" />Agent: a model chosen for the step</span>
    </div>
  );
}

export function GraphFlow({ graph }: { graph: ServGraph }) {
  const { rows, edges } = useMemo(() => layout(graph), [graph]);
  const box = useRef<HTMLDivElement>(null);
  const [paths, setPaths] = useState<{ d: string; back: boolean; when: string | null; x: number; y: number }[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const draw = () => {
      const base = el.getBoundingClientRect();
      const at = (id: string) => el.querySelector<HTMLElement>(`[data-step="${id}"]`)?.getBoundingClientRect();
      const out: typeof paths = [];
      for (const e of edges) {
        const a = at(e.from);
        const b = at(e.to);
        if (!a || !b) continue;
        if (e.back) {
          // A loop: leave the right side of the step and come back into the right side of the earlier one.
          const x1 = a.right - base.left;
          const y1 = a.top + a.height / 2 - base.top;
          const x2 = b.right - base.left;
          const y2 = b.top + b.height / 2 - base.top;
          const bend = Math.max(x1, x2) + 36;
          out.push({ d: `M ${x1} ${y1} C ${bend} ${y1}, ${bend} ${y2}, ${x2 + 4} ${y2}`, back: true, when: e.when, x: bend - 6, y: (y1 + y2) / 2 });
        } else {
          const x1 = a.left + a.width / 2 - base.left;
          const y1 = a.bottom - base.top;
          const x2 = b.left + b.width / 2 - base.left;
          const y2 = b.top - base.top;
          const my = (y1 + y2) / 2;
          out.push({ d: `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2 - 3}`, back: false, when: e.when, x: (x1 + x2) / 2, y: my });
        }
      }
      setPaths(out);
      setSize({ w: el.scrollWidth, h: el.scrollHeight });
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(el);
    return () => ro.disconnect();
  }, [edges]);

  return (
    <div ref={box} className={`relative w-max min-w-full ${edges.some((e) => e.back) ? "pr-12" : ""}`}>
      <svg className="pointer-events-none absolute inset-0" width={size.w} height={size.h} aria-hidden="true">
        <defs>
          <marker id={`arrow-${graph.graphId}`} viewBox="0 0 8 8" refX="6" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M0,0 L8,4 L0,8 z" fill="rgba(242,240,236,0.35)" />
          </marker>
        </defs>
        {paths.map((p, i) => (
          <path
            key={`${p.d}-${i}`}
            d={p.d}
            fill="none"
            stroke={p.back ? "rgba(255,134,176,0.55)" : "rgba(242,240,236,0.2)"}
            strokeWidth={1}
            strokeDasharray={p.back ? "4 4" : undefined}
            markerEnd={`url(#arrow-${graph.graphId})`}
          />
        ))}
      </svg>
      <div className="relative flex flex-col gap-7">
        {rows.map((row, r) => (
          <div key={`row-${r}-${row[0]!.id}`} className="flex flex-nowrap justify-center gap-2">
            {row.map((s) => {
              const k = KIND[s.kind];
              return (
                <div key={s.id} data-step={s.id} className={`shrink-0 rounded-[10px] border px-2.5 py-1.5 ${k.chip}`}>
                  <div className="flex items-center gap-2 whitespace-nowrap text-[12.5px] leading-tight">
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${k.dot}`} />
                    {label(s.id)}
                  </div>
                  <div className="mono mt-1 pl-3.5 text-[10.5px] text-ink3">
                    {s.kind === "script"
                      ? `code · ${s.codeChars ? `${(s.codeChars / 1000).toFixed(1)}k chars` : "generated"}`
                      : `${s.model}${s.reasoningEffort ? ` · ${s.reasoningEffort}` : ""}`}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
