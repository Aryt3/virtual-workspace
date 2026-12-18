"""The container layer. The runner only sees `Sandbox`, so tests swap in a fake and never touch Docker."""

import asyncio
import contextlib
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

WORKDIR = "/workspace"
LABEL = "workspace.execution"  # every container we start carries this label, plus workspace.run_id
DEFAULT_IMAGE = "workspace-agent-dev:1"  # built from the Dockerfile beside this file when missing
IMAGE = os.environ.get("EXECUTION_IMAGE", DEFAULT_IMAGE)
# Host interface the preview port is published on, and the host name used in preview_url.
PREVIEW_BIND = os.environ.get("EXECUTION_PREVIEW_BIND", "127.0.0.1")
PREVIEW_HOST = os.environ.get("EXECUTION_PREVIEW_HOST", "localhost")
# The one published container port. A forwarder relays it to whatever port the app uses.
PREVIEW_CONTAINER_PORT = 8999
MAX_OUTPUT_CHARS = 20_000

# Runs inside the container. Relays the published port to the port named in /opt/preview_target, so the
# lead can point the preview at any port after the container exists, even one bound to localhost only.
_FORWARDER = f"""
import asyncio

async def pipe(reader, writer):
    try:
        while data := await reader.read(65536):
            writer.write(data)
            await writer.drain()
    except Exception:
        pass
    finally:
        with __import__("contextlib").suppress(Exception):
            writer.close()

async def handle(reader, writer):
    try:
        port = int(open("/opt/preview_target").read().strip())
    except Exception:
        writer.close()
        return
    for host in ("127.0.0.1", "::1"):
        try:
            up_reader, up_writer = await asyncio.open_connection(host, port)
            break
        except OSError:
            continue
    else:
        writer.close()
        return
    await asyncio.gather(pipe(reader, up_writer), pipe(up_reader, writer))

async def main():
    server = await asyncio.start_server(handle, "0.0.0.0", {PREVIEW_CONTAINER_PORT})
    async with server:
        await server.serve_forever()

asyncio.run(main())
"""


@dataclass
class ExecResult:
    exit_code: int
    output: str
    timed_out: bool = False


@dataclass
class SandboxInfo:
    container_id: str
    preview_port: int  # host port


class SandboxError(RuntimeError):
    pass


class Sandbox(Protocol):
    async def start(self, run_id: str) -> SandboxInfo: ...

    async def exec(self, container_id: str, command: str, timeout: float = 120) -> ExecResult: ...

    async def read_file(self, container_id: str, path: str) -> str: ...

    async def write_file(self, container_id: str, path: str, content: str) -> None: ...

    async def set_preview(self, container_id: str, port: int) -> bool:
        """Point the preview at `port` inside the container. Returns whether something is listening there."""
        ...

    async def remove(self, container_id: str) -> None: ...


def truncate(text: str, limit: int = MAX_OUTPUT_CHARS) -> str:
    """Keep the head and the tail, which is where the useful parts of long command output are."""
    if len(text) <= limit:
        return text
    half = limit // 2
    return f"{text[:half]}\n\n... [{len(text) - limit} characters truncated] ...\n\n{text[-half:]}"


def preview_url(host_port: int) -> str:
    return f"http://{PREVIEW_HOST}:{host_port}"


class DockerSandbox:
    """Talks to the local Docker daemon through the `docker` CLI."""

    async def _docker(self, *args: str, stdin: bytes | None = None, timeout: float | None = 60) -> ExecResult:
        proc = await asyncio.create_subprocess_exec(
            "docker",
            *args,
            stdin=asyncio.subprocess.PIPE if stdin is not None else asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
        chunks: list[bytes] = []

        async def pump() -> None:
            while data := await proc.stdout.read(65536):
                chunks.append(data)

        reader = asyncio.create_task(pump())
        timed_out = False
        try:
            if stdin is not None:
                proc.stdin.write(stdin)
                with contextlib.suppress(ConnectionError):
                    await proc.stdin.drain()
                proc.stdin.close()
            try:
                await asyncio.wait_for(proc.wait(), timeout)
            except TimeoutError:
                timed_out = True
        finally:
            # Also reached on cancellation (stop): never leave a docker client process behind.
            if proc.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    proc.kill()
                with contextlib.suppress(Exception):
                    await asyncio.shield(proc.wait())
            # A background process started by the command can hold the pipe open; do not wait for it.
            with contextlib.suppress(Exception):
                await asyncio.wait_for(reader, 1)
        output = b"".join(chunks).decode("utf-8", "replace")
        return ExecResult(proc.returncode if proc.returncode is not None else -1, output, timed_out)

    async def _ensure_image(self) -> None:
        if (await self._docker("image", "inspect", IMAGE)).exit_code == 0:
            return
        if IMAGE == DEFAULT_IMAGE:
            result = await self._docker("build", "-q", "-t", IMAGE, str(Path(__file__).parent), timeout=900)
        else:
            result = await self._docker("pull", "-q", IMAGE, timeout=900)
        if result.exit_code != 0:
            raise SandboxError(f"Could not get image {IMAGE}: {result.output[-2000:]}")

    async def start(self, run_id: str) -> SandboxInfo:
        await self._ensure_image()
        result = await self._docker(
            "run", "-d", "--init",
            "--name", f"workspace-run-{run_id[:12]}",
            "--label", f"{LABEL}=1",
            "--label", f"workspace.run_id={run_id}",
            "-p", f"{PREVIEW_BIND}::{PREVIEW_CONTAINER_PORT}",
            "-w", WORKDIR,
            IMAGE, "sleep", "infinity",
        )  # fmt: skip
        if result.exit_code != 0:
            raise SandboxError(f"docker run failed: {result.output[-2000:]}")
        container_id = result.output.strip().splitlines()[-1]
        try:
            port = await self._docker("port", container_id, f"{PREVIEW_CONTAINER_PORT}/tcp")
            if port.exit_code != 0 or not port.output.strip():
                raise SandboxError(f"docker port failed: {port.output}")
            host_port = int(port.output.strip().splitlines()[0].rsplit(":", 1)[1])
            await self.write_file(container_id, "/opt/preview_forward.py", _FORWARDER)
            forwarder = await self._docker("exec", "-d", container_id, "python3", "/opt/preview_forward.py")
            if forwarder.exit_code != 0:
                raise SandboxError(f"Could not start the preview forwarder: {forwarder.output}")
        except BaseException:
            await asyncio.shield(self.remove(container_id))
            raise
        return SandboxInfo(container_id, host_port)

    async def exec(self, container_id: str, command: str, timeout: float = 120) -> ExecResult:
        # `timeout` inside the container kills the command's process group; the outer timeout is the backstop.
        seconds = str(int(timeout))
        result = await self._docker(
            "exec", "-w", WORKDIR, container_id, "timeout", "-k", "5", seconds, "bash", "-lc", command,
            timeout=timeout + 15,
        )  # fmt: skip
        if result.exit_code == 124:
            result.timed_out = True
        result.output = truncate(result.output)
        return result

    async def read_file(self, container_id: str, path: str) -> str:
        result = await self._docker("exec", "-w", WORKDIR, container_id, "cat", "--", path)
        if result.exit_code != 0:
            raise SandboxError(result.output.strip() or f"Could not read {path}")
        return result.output

    async def write_file(self, container_id: str, path: str, content: str) -> None:
        result = await self._docker(
            "exec", "-i", "-w", WORKDIR, container_id,
            "sh", "-c", 'mkdir -p "$(dirname "$1")" && cat > "$1"', "sh", path,
            stdin=content.encode(),
        )  # fmt: skip
        if result.exit_code != 0:
            raise SandboxError(result.output.strip() or f"Could not write {path}")

    async def set_preview(self, container_id: str, port: int) -> bool:
        await self.write_file(container_id, "/opt/preview_target", str(port))
        probe = (
            f"(exec 3<>/dev/tcp/127.0.0.1/{port}) 2>/dev/null || (exec 3<>/dev/tcp/::1/{port}) 2>/dev/null"
        )
        return (await self.exec(container_id, probe, timeout=10)).exit_code == 0

    async def remove(self, container_id: str) -> None:
        await self._docker("rm", "-f", "-v", container_id, timeout=60)

    async def list_containers(self) -> list[str]:
        """Ids of every container this module started, for cleanup."""
        result = await self._docker("ps", "-aq", "--filter", f"label={LABEL}=1")
        return result.output.split() if result.exit_code == 0 else []
