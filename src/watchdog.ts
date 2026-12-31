import { spawn } from "node:child_process";
import { closeSync, existsSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { leftovers, place, processes, prove, same, signal, type Id, type Member } from "./proc.ts";

const LOOK_MS = 250, KILL_MS = 5000;
type Run = ReturnType<typeof place> & { agent: Id; stopAt: number; grace: number };
type Outcome = "ended" | "stopped" | "left" | "unproven";
/** `reused: null` means unknown. */
export type Result = { result: Outcome; signalled: number[]; left: { pid: number; reason: string }[]; reused: boolean | null };

/** Milliseconds on the monotonic clock: the same for every process, and a changed wall clock moves nothing. */
export const clock = (): number => Number(process.hrtime.bigint() / 1_000_000n);

/** With `linkSync` the first content stays and a second call fails. With `renameSync` the file is replaced whole. */
function put(folder: string, name: string, value: object, move: typeof linkSync | typeof renameSync): void {
  const temporary = join(folder, `.${name}.${process.pid}`);
  writeFileSync(temporary, JSON.stringify(value));
  try {
    move(temporary, join(folder, name));
  } finally {
    rmSync(temporary, { force: true });
  }
}
const save = (folder: string, members: Member[]) =>
  put(folder, "members.json", members.map(({ pid, born, session }) => ({ pid, born, session })), renameSync);

function get<T>(folder: string, name: string, valid: (value: T) => boolean): T {
  try {
    const value = JSON.parse(readFileSync(join(folder, name), "utf8")) as T;
    if (!valid(value)) throw new Error("values are missing or wrong");
    return value;
  } catch (error) {
    throw new Error(`${name}: ${(error as Error).message}`);
  }
}
const natural = (...values: unknown[]) => values.every((value) => Number.isSafeInteger(value) && Number(value) >= 0);
const getKillAt = (folder: string) => get<{ killAt: number }>(folder, "stop.json", (stop) => natural(stop.killAt)).killAt;

/** Starts the command behind a gate: a shell that waits for a line and becomes the agent once the record is written. */
export function launch(folder: string, command: string[], limit: number, grace: number): Run {
  mkdirSync(folder, { recursive: true });
  const log = openSync(join(folder, "agent.log"), "a");
  const gate = spawn("/bin/sh", ["-c", 'read -r _ && exec "$@"', "gate", ...command], { detached: true, stdio: ["pipe", log, log] });
  closeSync(log);
  gate.stdin!.on("error", () => {}); // somebody killed the gate before we wrote to it: the first look sees that
  try {
    const agent = processes().find((one) => one.pid === gate.pid);
    if (agent?.parent !== process.pid || agent.session !== agent.pid) throw new Error("cannot start the agent in its own session");
    if (existsSync(join(folder, "stop.json"))) throw new Error(`${folder} already has a run`);
    const { pid, born } = agent, ms = (seconds: number) => Math.round(seconds * 1000);
    const run = { ...place(), agent: { pid, born }, stopAt: clock() + ms(limit), grace: ms(grace) };
    put(folder, "run.json", run, linkSync);
    save(folder, [agent]);
    gate.stdin!.end("\n");
    return run;
  } catch (error) {
    gate.stdin!.destroy(); // the gate closes and the command never runs
    throw error;
  }
}

/** Looks, proves and signals until nobody proven is left. Everything it needs to know is in the folder. */
export async function resume(folder: string): Promise<Result> {
  if (!existsSync(join(folder, "run.json"))) throw new Error(`no run in ${folder}`);
  let run: Run, members: Member[], killAt: number | undefined;
  try {
    run = get<Run>(folder, "run.json", (it) => natural(it.agent.pid, it.agent.born, it.stopAt, it.grace));
    const { boot, namespace } = place();
    if (run.boot !== boot || run.namespace !== namespace) throw new Error("the record is from another boot or namespace");
    members = get<Member[]>(folder, "members.json", (list) =>
      list.every((one) => natural(one.pid, one.born, one.session)) && list.some((one) => same(one, run.agent)));
    if (existsSync(join(folder, "stop.json"))) killAt = getKillAt(folder);
  } catch (error) {
    console.error((error as Error).message);
    return { result: "unproven", signalled: [], left: [], reused: null };
  }
  const signalled = new Set<number>(), refused = new Set<number>();
  let warned = false, giveUpAt = Infinity;
  for (; ; await sleep(LOOK_MS)) {
    const living = prove(processes(), members, run.agent);
    const news = living.filter((one) => !members.some((member) => same(member, one) && member.session === one.session));
    if (news.length) save(folder, (members = [...members, ...news]));
    if (!living.length || clock() >= giveUpAt) {
      const all = processes(); // a new look: the last one may have missed a child born during it
      const left = living.map(({ pid }) => ({ pid, reason: refused.has(pid) ? "not permitted" : "alive after SIGKILL" }))
        .concat(leftovers(all, members).map(({ pid }) => ({ pid, reason: "nobody in its session is proven" })));
      const reused = all.some((one) => one.pid === run.agent.pid && !same(one, run.agent));
      return { result: left.length ? "left" : signalled.size ? "stopped" : "ended", signalled: [...signalled], left, reused };
    }
    if (killAt === undefined) {
      if (clock() < run.stopAt) continue;
      put(folder, "stop.json", { killAt: clock() + run.grace }, linkSync); // once, and before the first signal
      killAt = getKillAt(folder);
    }
    const kill = clock() >= killAt;
    if (kill) giveUpAt = Math.min(giveUpAt, clock() + KILL_MS);
    else if (warned) continue;
    for (const one of living) {
      const shot = signal(one, kill ? "SIGKILL" : "SIGTERM");
      if (shot !== "gone") (shot === "sent" ? signalled : refused).add(one.pid);
    }
    warned = true;
  }
}
