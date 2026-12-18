# Workspace image for coding agents: git, Node 22 and Python 3 on Debian.
# Built automatically on first deploy as `workspace-agent-dev:1` (see sandbox.py).
FROM node:22-bookworm
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3-pip python3-venv python-is-python3 \
    && rm -rf /var/lib/apt/lists/*
ENV PIP_BREAK_SYSTEM_PACKAGES=1
RUN git config --system user.name "Workspace Agent" \
    && git config --system user.email "agent@workspace.local" \
    && git config --system init.defaultBranch main \
    && git config --system --add safe.directory '*'
WORKDIR /workspace
CMD ["sleep", "infinity"]
