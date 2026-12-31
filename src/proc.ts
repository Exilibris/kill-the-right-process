import { readdirSync, readFileSync, readlinkSync } from "node:fs";

/** Rule 1: a process is its number plus its birth time. The number alone is only an address. */
export type Id = { pid: number; born: number };
export type Member = Id & { session: number };
export type Proc = Member & { parent: number; gone: boolean };

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "";
export const same = (a: Id, b: Id): boolean => a.pid === b.pid && a.born === b.born;

/** Numbers and birth times mean something only inside one boot and one process namespace. */
export const place = () => ({
  boot: readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim(),
  namespace: readlinkSync("/proc/self/ns/pid"),
});

export function read(pid: number): Proc | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // Field 2 is the program's name and may contain spaces and brackets, so we count from its end.
    const field = stat.slice(stat.lastIndexOf(")") + 2).split(" "), number = (n: number) => Number(field[n - 3]);
    // A zombie is gone, except when only its first thread has ended and others still run (field 20).
    const gone = "ZX".includes(field[0]!) && number(20) <= 1;
    return { pid, born: number(22), session: number(6), parent: number(4), gone };
  } catch (error) {
    if (!["ENOENT", "ESRCH"].includes(codeOf(error))) throw error;
  }
}

export const processes = (): Proc[] => readdirSync("/proc").filter(Number).flatMap((name) => read(Number(name)) ?? []);

/** Rule 2: proof spreads from a living, proven process to its children and to everyone in its session. */
export function prove(all: Proc[], members: Member[], agent: Id): Proc[] {
  const proven = all.filter((one) => !one.gone && members.some((member) => same(member, one)));
  for (const known of proven) // the list grows while we walk along it
    for (const one of all)
      if (!one.gone && one.born >= agent.born && !proven.includes(one))
        if (one.parent === known.pid || one.session === known.session) proven.push(one);
  return proven;
}

/** Processes in a session of ours without proof. If a stranger has the session's number, so is everyone in it. */
export function leftovers(all: Proc[], members: Member[]): Proc[] {
  const strangers = all.filter((one) => !members.some((member) => same(member, one)));
  return strangers.filter((one) => !one.gone && members.some((member) => member.session === one.session)
    && !strangers.some((leader) => leader.pid === one.session));
}

/** The last look before the shot. Between `read` and `kill` a gap of microseconds stays. */
export function signal(target: Id, name: "SIGTERM" | "SIGKILL"): "sent" | "gone" | "not permitted" {
  const now = read(target.pid);
  if (!now || now.gone || !same(now, target)) return "gone";
  try {
    process.kill(target.pid, name);
    return "sent";
  } catch (error) {
    if (!["EPERM", "ESRCH"].includes(codeOf(error))) throw error;
    return codeOf(error) === "EPERM" ? "not permitted" : "gone";
  }
}
