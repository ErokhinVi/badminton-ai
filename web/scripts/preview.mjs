import { existsSync } from "node:fs"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
const root = fileURLToPath(new URL("../..", import.meta.url))
const venv = fileURLToPath(
  new URL(
    process.platform === "win32" ? "../../.venv/Scripts/python.exe" : "../../.venv/bin/python",
    import.meta.url,
  ),
)
const proc = spawn(
  existsSync(venv) ? venv : "python",
  [
    "-m",
    "uvicorn",
    "server.app:app",
    "--host",
    "127.0.0.1",
    "--port",
    process.env.PORT || "4173",
    "--no-access-log",
  ],
  { cwd: root, stdio: "inherit" },
)
proc.on("exit", (code) => (process.exitCode = code || 0))
