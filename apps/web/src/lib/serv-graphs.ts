/** The three SERV graphs as exported from the console: steps, their kind, model and branches. */
export interface GraphStep {
  id: string;
  kind: "script" | "agent" | "decision";
  model: string | null;
  reasoningEffort: string | null;
  next: string[];
  codeChars: number | null;
}

export interface ServGraph {
  name: string;
  graphId: string;
  entryStepId: string;
  maxSteps: number;
  steps: GraphStep[];
}

export function kindCounts(g: ServGraph) {
  return {
    script: g.steps.filter((s) => s.kind === "script").length,
    decision: g.steps.filter((s) => s.kind === "decision").length,
    agent: g.steps.filter((s) => s.kind === "agent").length,
  };
}
