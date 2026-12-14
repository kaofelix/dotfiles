import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmod, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const originalEnvDir = process.env.PI_AGENT_PYTHON_ENV;
const originalPath = process.env.PATH;
const directory = await mkdtemp(join(tmpdir(), "pi-python-env-test-"));
const envDir = join(directory, "env");
const fakeBin = join(directory, "bin");
const python = join(envDir, "bin", "python");
const python3 = join(envDir, "bin", "python3");
const stampPath = join(envDir, ".pi-deps-stamp");
const configPath = join(import.meta.dir, "..", "home", "dot_pi", "agent", "extensions", "python-env.json");

mock.module("@earendil-works/pi-coding-agent", () => ({
  createLocalBashOperations: () => ({ exec: async () => ({ exitCode: 0 }) }),
  isToolCallEventType: (name: string, event: { toolName: string }) => event.toolName === name,
}));

type Handler = (event: any, ctx?: any) => any;

function fakePi(bashSource: string | undefined) {
  const handlers = new Map<string, Handler[]>();
  const tools: string[] = [];
  const pi = {
    on: (name: string, fn: Handler) => handlers.set(name, [...(handlers.get(name) ?? []), fn]),
    registerTool: (tool: { name: string }) => tools.push(tool.name),
    registerCommand: () => {},
    getAllTools: () =>
      bashSource === undefined ? [] : [{ name: "bash", sourceInfo: { source: bashSource } }],
  };
  const fire = (name: string, event: any, ctx?: any) => (handlers.get(name) ?? []).map((fn) => fn(event, ctx));
  return { pi, tools, fire };
}

const theme = { fg: (_name: string, text: string) => text };
const ctx = () => {
  const status: Record<string, string | undefined> = {};
  return { status, ui: { theme, setStatus: (k: string, v?: string) => (status[k] = v), notify: () => {} } };
};

beforeAll(async () => {
  await mkdir(join(envDir, "bin"), { recursive: true });
  await mkdir(fakeBin, { recursive: true });
  await writeFile(python, "#!/bin/sh\nexit 86\n");
  await chmod(python, 0o755);
  await symlink("python", python3);

  const deps = (JSON.parse(await readFile(configPath, "utf8")) as string[]).sort();
  const stamp = createHash("sha256").update(JSON.stringify({ deps })).digest("hex");
  await writeFile(stampPath, stamp);

  const fakeUv = join(fakeBin, "uv");
  await writeFile(
    fakeUv,
    `#!/bin/sh
set -eu
if [ "$1" = "--version" ]; then
  echo "uv test"
  exit 0
fi
if [ "$1" = "venv" ]; then
  target="$3"
  mkdir -p "$target/bin"
  printf '#!/bin/sh\\nexit 0\\n' > "$target/bin/python"
  chmod +x "$target/bin/python"
  exit 0
fi
if [ "$1" = "pip" ]; then
  exit 0
fi
exit 2
`,
  );
  await chmod(fakeUv, 0o755);

  process.env.PI_AGENT_PYTHON_ENV = envDir;
  process.env.PATH = `${fakeBin}:${originalPath ?? ""}`;
});

afterAll(async () => {
  if (originalEnvDir === undefined) delete process.env.PI_AGENT_PYTHON_ENV;
  else process.env.PI_AGENT_PYTHON_ENV = originalEnvDir;
  process.env.PATH = originalPath;
  await rm(directory, { recursive: true, force: true });
});

describe("python environment bootstrap", () => {
  test("recreates a stamped environment when its Python cannot run", async () => {
    const { bootstrapPythonEnv } = await import("../home/dot_pi/agent/extensions/python-env.ts");

    await bootstrapPythonEnv();

    expect(Bun.spawnSync([python, "--version"]).exitCode).toBe(0);
  });
});

describe("bash integration without owning the bash tool", () => {
  test("does not register a bash tool", async () => {
    const { default: register } = await import("../home/dot_pi/agent/extensions/python-env.ts");
    const { pi, tools } = fakePi("builtin");
    await register(pi as any);
    expect(tools).not.toContain("bash");
  });

  test("prefixes bash commands with the virtualenv when bash is built-in", async () => {
    const { default: register, pythonEnvPrefix } = await import("../home/dot_pi/agent/extensions/python-env.ts");
    const { pi, fire } = fakePi("builtin");
    await register(pi as any);
    const event = { toolName: "bash", input: { command: "python3 -V" } };
    fire("tool_call", event);
    expect(event.input.command).toBe(`${pythonEnvPrefix()}python3 -V`);
    expect(pythonEnvPrefix()).toContain(`PATH='${envDir}/bin':"$PATH"`);
  });

  test("leaves other tools alone", async () => {
    const { default: register } = await import("../home/dot_pi/agent/extensions/python-env.ts");
    const { pi, fire } = fakePi("builtin");
    await register(pi as any);
    const event = { toolName: "read", input: { path: "x.py" } };
    fire("tool_call", event);
    expect(event.input).toEqual({ path: "x.py" });
  });

  test("stands down when another extension owns bash", async () => {
    const { default: register } = await import("../home/dot_pi/agent/extensions/python-env.ts");
    const { pi, fire } = fakePi("local");
    await register(pi as any);

    const event = { toolName: "bash", input: { command: "python3 -V" } };
    fire("tool_call", event);
    expect(event.input.command).toBe("python3 -V");

    expect(fire("user_bash", { command: "uname -s" })).toEqual([undefined]);
    expect(await Promise.all(fire("before_agent_start", { systemPrompt: "base" }))).toEqual([undefined]);

    const c = ctx();
    await Promise.all(fire("session_start", {}, c));
    expect(c.status["python-env"]).toContain("off");
  });

  test("handles ! commands locally when bash is built-in", async () => {
    const { default: register } = await import("../home/dot_pi/agent/extensions/python-env.ts");
    const { pi, fire } = fakePi("builtin");
    await register(pi as any);
    const [result] = fire("user_bash", { command: "uname -s" });
    expect(typeof result?.operations?.exec).toBe("function");
  });
});
