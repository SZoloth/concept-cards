// A stand-in grader for tests: reads the grading prompt on stdin and judges by word overlap with the idea versus
// each wrong belief. It checks the plumbing (the prompt carries the idea, the beliefs and the answer; the reply
// parses), not grading quality; evals/grader.ts checks that against a real model.
let input = "";
process.stdin.on("data", (d) => (input += d)).on("end", () => {
  const line = (label) => (input.split("\n").find((l) => l.startsWith(label)) ?? "").slice(label.length);
  const beliefs = input.split("\n").filter((l) => l.startsWith("- ")).map((l) => l.slice(2));
  const words = (s) => new Set(s.toLowerCase().match(/[a-z0-9%']{4,}/g) ?? []);
  const answer = words(line("The learner wrote: "));
  const share = (s) => { const w = words(s); return w.size ? [...w].filter((x) => answer.has(x)).length / w.size : 0; };
  const idea = share(line("The idea: "));
  const worst = Math.max(0, ...beliefs.map(share));
  const verdict = idea >= 0.3 && idea > worst ? "right" : "wrong";
  console.log(JSON.stringify({ verdict, got: verdict === "right" ? "You named the mechanism." : "", missed: verdict === "right" ? "" : "Your words match a wrong belief." }));
});
