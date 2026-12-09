// Compiles the preset policies (or a policy file) into rule programs and stores them
// next to the presets, so checks and the backtest can replay them without a key.
//
//   SERV_API_KEY=... pnpm --filter @upfront/backtest compile [-- --file path/to/policy.md --id freelancer --version 2]
//   With --graph gr_...: compile on the SERV policy-compiler graph instead, write the program to
//   results/graph-programs/ and compare it, sample client by sample client, with the stored one.
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { probeProgram } from "@upfront/core";
import { compilePolicy, compilePolicyOnGraph, graphClient, loadPolicy, makePolicy, PRESETS, PROGRAMS_DIR, programFileName, servClient, storedProgram } from "@upfront/serv";

const { values } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== "--"),
  options: { file: { type: "string" }, id: { type: "string" }, version: { type: "string" }, force: { type: "boolean" }, graph: { type: "string" }, preset: { type: "string" } },
});

async function main() {
  const key = process.env.SERV_API_KEY;
  if (!key) throw new Error("SERV_API_KEY is required");
  const client = servClient(key);
  const policies = values.file
    ? [makePolicy(values.id ?? "custom", values.id ?? "custom", await readFile(values.file, "utf8"), Number(values.version ?? 1))]
    : PRESETS.filter((p) => !values.preset || p === values.preset).map((p) => loadPolicy(p));
  if (values.graph) {
    const out = join(import.meta.dirname, "..", "results", "graph-programs");
    await mkdir(out, { recursive: true });
    const summary: Record<string, unknown>[] = [];
    for (const policy of policies) {
      const c = await compilePolicyOnGraph(graphClient(key), values.graph, policy);
      const { costUsd: _c, ms, ...stored } = c;
      await writeFile(join(out, programFileName(policy)), `${JSON.stringify(stored, null, 2)}\n`);
      const before = storedProgram(policy.hash);
      const now = probeProgram(c.program);
      const was = before ? probeProgram(before.program) : [];
      const same = now.filter((x) => {
        const y = was.find((w) => w.id === x.id);
        return y && y.terms.mode === x.terms.mode && (x.terms.mode !== "deposit" || y.terms.depositPct === x.terms.depositPct);
      }).length;
      console.log(`${policy.id} v${policy.version}: ${c.program.rules.length} rules, ${c.graph?.revisions} revisions, run ${c.graph?.runId}, ${ms} ms; sample clients with the same terms as the stored program: ${same}/${now.length}`);
      for (const x of now) console.log(`  ${x.id.padEnd(16)} graph ${JSON.stringify(x.terms)}  stored ${JSON.stringify(was.find((w) => w.id === x.id)?.terms ?? null)}`);
      if (c.warnings.length) console.log(`  warnings: ${c.warnings.join(" | ")}`);
      summary.push({
        policy: `${policy.id} v${policy.version}`,
        rules: c.program.rules.length,
        untranslated: c.program.untranslated,
        revisions: c.graph?.revisions,
        runId: c.graph?.runId,
        ms,
        warnings: c.warnings,
        sameAsStored: before ? `${same}/${now.length}` : null,
        samples: now.map((x) => ({ id: x.id, terms: x.terms, stored: was.find((w) => w.id === x.id)?.terms ?? null })),
      });
    }
    await writeFile(join(import.meta.dirname, "..", "results", "graph-compile.json"), `${JSON.stringify({ generatedAt: new Date().toISOString(), graphId: values.graph, policies: summary }, null, 2)}\n`);
    return;
  }
  await mkdir(PROGRAMS_DIR, { recursive: true });
  for (const policy of policies) {
    const file = join(PROGRAMS_DIR, programFileName(policy));
    if (existsSync(file) && !values.force) {
      console.log(`${policy.id} v${policy.version}: already compiled`);
      continue;
    }
    const c = await compilePolicy(client, policy);
    const { usage: _u, costUsd: _c, ms, ...stored } = c;
    await writeFile(file, `${JSON.stringify(stored, null, 2)}\n`);
    console.log(`${policy.id} v${policy.version}: ${c.program.rules.length} rules, ${c.program.untranslated.length} untranslated, ${ms} ms → ${file}`);
  }
}

main().catch((e: unknown) => {
  console.error(e);
  process.exitCode = 1;
});
