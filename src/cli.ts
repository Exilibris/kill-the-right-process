import { parseArgs } from "node:util";
import { launch, resume } from "./watchdog.ts";

const USAGE = `usage: node src/cli.ts start <folder> --limit <seconds> --grace <seconds> -- <command>
       node src/cli.ts resume <folder>`;
try {
  const argv = process.argv.slice(2), cut = argv.includes("--") ? argv.indexOf("--") : argv.length, command = argv.slice(cut + 1);
  const options = { limit: { type: "string" }, grace: { type: "string" } } as const;
  const { values, positionals } = parseArgs({ args: argv.slice(0, cut), options, allowPositionals: true });
  const [verb, folder, ...rest] = positionals, [limit, grace] = [values.limit, values.grace].map((text) => text ?? "");
  const seconds = /^\d+(\.\d+)?$/, starting = verb === "start" && seconds.test(limit!) && seconds.test(grace!) && command.length > 0;
  if (!folder || rest.length || !(starting || (verb === "resume" && argv.length === 2))) throw new Error(USAGE);
  if (starting) launch(folder, command, Number(limit), Number(grace));
  const result = await resume(folder);
  console.log(JSON.stringify(result));
  process.exit(["ended", "stopped"].includes(result.result) ? 0 : 1);
} catch (error) {
  console.error((error as Error).message);
  process.exit(2);
}
