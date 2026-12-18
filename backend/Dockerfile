# Backend API. Agent runs start sibling containers through the host's Docker socket, so the image carries the
# docker CLI and the socket is mounted at run time (see docker-compose.yml).
FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim
COPY --from=docker:27-cli /usr/local/bin/docker /usr/local/bin/docker
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY app ./app
ENV PATH="/app/.venv/bin:$PATH"
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
