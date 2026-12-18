"""Write side of the agent tree. Every module that runs or observes an agent records it here."""

from sqlalchemy import select

from .db import SessionLocal
from .events import publish
from .models import AgentNode, to_dict


async def upsert_node(node_id: str | None = None, **fields) -> dict:
    """Create a node, or update it when `node_id` (or `source` + `external_id`) matches. Publishes the change."""
    async with SessionLocal() as session:
        node = await session.get(AgentNode, node_id) if node_id else None
        if not node and fields.get("external_id") and fields.get("source"):
            node = await session.scalar(
                select(AgentNode).where(
                    AgentNode.source == fields["source"], AgentNode.external_id == fields["external_id"]
                )
            )
        if node:
            for key, value in fields.items():
                setattr(node, key, value)
        else:
            node = AgentNode(**({"id": node_id} if node_id else {}), **fields)
            session.add(node)
        await session.commit()
        data = to_dict(node)
    topics = ["global"]
    if data["task_id"]:
        topics.append(f"task:{data['task_id']}")
    if data["project_id"]:
        topics.append(f"project:{data['project_id']}")
    publish(topics, "agent_node.upserted", data)
    return data
