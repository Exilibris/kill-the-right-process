import { setTimeout as sleep } from "node:timers/promises";
import type { Proc } from "../src/proc.ts";
import { clock } from "../src/watchdog.ts";
import { alive, dog, json, real, simulated, stopping, stranger, track, unseen, until } from "./reuse.ts";

for (const name of ["SIGINT", "SIGTERM"] as const) process.on(name, () => process.exit(130));
function report(line: string, asWritten = true): void {
  if (!asWritten) throw new Error(`the scene did not end as the README says: ${line}`);
  console.log(`   ${line}`);
}
const show = (value: object) => report(`watchdog: ${JSON.stringify(value)}`);
const state = (one: Proc) => (alive(one) ? "alive" : "dead");
console.log("1. The hung agent ignores SIGTERM and has two children, one of them left its session");
const neighbour = stranger(), hung = await stopping('trap "" TERM; sleep 60 & setsid sleep 60 & wait', "1");
const family: Proc[] = json(hung.at, "members.json").map((one: Proc) => track(one.pid)), first = await hung.watchdog.result();
show(first);
report(`agent and both children: ${family.map(state).join(", ")}; neighbour: ${state(neighbour)}`,
  family.length === 3 && !family.some(alive) && alive(neighbour));

console.log("\n2. The restart: the stop has 3 s of grace, and the watchdog dies in the middle");
const { agent, at, killAt, watchdog } = await stopping('trap "" TERM; exec sleep 60', "3"), zero = killAt - 3000;
const mark = (what: string, asWritten = true) => report(`${((clock() - zero) / 1000).toFixed(1)} s  ${what}`, asWritten);
mark("SIGTERM, the agent ignores it");
await sleep(zero + 1000 - clock());
mark(`watchdog killed: ${watchdog.kill()}`);
await sleep(zero + 2000 - clock());
const second = dog("resume", at);
mark("new watchdog started");
await until(() => !alive(agent));
mark("agent ended", clock() >= killAt && clock() < killAt + 1000);
show(await second.result());

console.log("\n3. The reused number: the agent ends and a stranger gets its number");
const met = real();
if ("refused" in met) report(`SIMULATED, the recorded birth time is edited instead: ${met.refused}`);
const { number, ours: [answer], lives } = "refused" in met ? await simulated() : met;
show(answer!);
report(`stranger ${number} after our watchdog: ${lives ? "alive" : "dead"}`, lives && answer!.result === "ended" && !!answer!.reused);
report(`stranger ${number} after the usual kill(number): dead`);

console.log("\n4. No proof: while the watchdog is down, the agent starts a helper and ends");
const { at: lost, helper } = await unseen(), last = await dog("resume", lost).result();
show(last);
report(`helper ${helper.pid}: ${state(helper)}`, last.left[0]?.pid === helper.pid && alive(helper));
