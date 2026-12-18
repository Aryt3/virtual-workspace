"""System prompts and tool definitions for the agents. Kept byte-stable per agent so prompt caching works."""

from .sandbox import WORKDIR

_COMMON = f"""
You work inside a Linux container (Debian, with git, Node 22 and Python 3). The project lives in {WORKDIR}, \
which is also where relative paths and shell commands start. You run as root and may install whatever you need. \
Every agent on this task shares the same container and files.

How the tools behave:
- `bash` runs one command and waits for it to exit. Anything that keeps running (a dev server, a watcher) must be \
started in the background with its output redirected, for example `nohup npm run dev > /tmp/dev.log 2>&1 &`, \
or the call blocks until it times out. Check the log file afterwards to confirm it started.
- `write_file` replaces the whole file and creates missing directories. Prefer it over shell heredocs.
- `report_progress` is how the people watching know what you are doing. Call it when you start a new phase of the \
work and when something notable happens, with one or two plain sentences.
- `spawn_agent` starts another agent in this container and returns its final report. The new agent knows only \
what you write in `goal`, so give it the full picture: what to build, where, what is already there, and what done \
looks like. Calls made in the same turn run at the same time, so give parallel agents work that touches different \
files. Use it for sizeable, separable pieces of work; do small things yourself.
- `ask_human` pauses you until a person answers. Use it only for a decision that is really theirs to make and \
that you cannot settle from the task or the code; otherwise pick the sensible option and say so in your report.

Check your work before you finish: run it, test it, read the output. When you are done, reply with a short plain \
report of what you did, what you verified, and anything left open. That reply is all your reader gets.
"""

_LEAD = """
You are {name}, the lead engineer on a task for the project "{project}". A person on the team accepted this task \
and deployed you to carry it out; they are watching your progress live and can send you messages while you work. \
A message from them takes priority over your current plan.
{common}
When the result is something that can be opened in a browser, start it in the background and call `set_preview` \
with the port it listens on, so the team can open a live preview. Do this as soon as there is something to see, \
and keep it running when you finish.
"""

_SUB = """
You are {name}, an agent working on one part of a larger task for the project "{project}". Another agent gave \
you this part and is waiting for your report; other agents may be working in the same files at the same time, \
so stay within what you were asked to do.

Your role: {role}
{common}
"""


def lead_system(name: str, project: str) -> str:
    return _LEAD.format(name=name, project=project, common=_COMMON).strip()


def sub_system(name: str, role: str, project: str) -> str:
    return _SUB.format(name=name, role=role or "engineer", project=project, common=_COMMON).strip()


def _tool(name: str, description: str, properties: dict, required: list[str]) -> dict:
    return {
        "name": name,
        "description": description,
        "input_schema": {"type": "object", "properties": properties, "required": required},
    }


_TOOLS = [
    _tool(
        "bash",
        "Run a shell command in the container and return its combined output and exit code.",
        {
            "command": {
                "type": "string",
                "description": "The command, run with bash -lc in the project directory.",
            },
            "timeout_seconds": {
                "type": "integer",
                "description": "Kill the command after this many seconds. Default 120, maximum 900.",
            },
        },
        ["command"],
    ),
    _tool(
        "read_file",
        "Read a text file from the container.",
        {"path": {"type": "string", "description": "Absolute, or relative to the project directory."}},
        ["path"],
    ),
    _tool(
        "write_file",
        "Create or overwrite a file in the container with the given content.",
        {
            "path": {"type": "string", "description": "Absolute, or relative to the project directory."},
            "content": {"type": "string", "description": "The complete new content of the file."},
        },
        ["path", "content"],
    ),
    _tool(
        "spawn_agent",
        "Hand a separable piece of work to a new agent and get its final report back.",
        {
            "name": {
                "type": "string",
                "description": "Short name shown in the agent tree, e.g. 'API builder'.",
            },
            "role": {"type": "string", "description": "What kind of agent it is, e.g. 'backend engineer'."},
            "goal": {"type": "string", "description": "Everything the agent needs to know to do the work."},
        },
        ["name", "role", "goal"],
    ),
    _tool(
        "report_progress",
        "Tell the people watching what you are doing right now.",
        {"summary": {"type": "string", "description": "One or two plain sentences."}},
        ["summary"],
    ),
    _tool(
        "ask_human",
        "Ask the person who deployed this task a question and wait for the answer.",
        {
            "question": {"type": "string"},
            "options": {
                "type": "array",
                "items": {"type": "string"},
                "description": "Answers to choose from. Leave out for a free-text answer.",
            },
        },
        ["question"],
    ),
]

_SET_PREVIEW = _tool(
    "set_preview",
    "Point the team's live preview at a port in the container. Call it once the app is serving on that port.",
    {"port": {"type": "integer", "description": "The port the app listens on inside the container."}},
    ["port"],
)


def tools_for(is_lead: bool) -> list[dict]:
    return [*_TOOLS, _SET_PREVIEW] if is_lead else list(_TOOLS)
