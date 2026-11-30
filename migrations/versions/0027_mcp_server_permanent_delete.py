"""allow permanent MCP server deletion while preserving tool snapshots

Revision ID: 0027_mcp_server_permanent_delete
Revises: 0026_session_attachments
Create Date: 2026-11-30
"""

from alembic import op


revision = "0027_mcp_server_permanent_delete"
down_revision = "0026_session_attachments"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_constraint(
        "fk_tool_versions_mcp_server", "tool_versions", type_="foreignkey"
    )
    op.create_foreign_key(
        "fk_tool_versions_mcp_server",
        "tool_versions",
        "mcp_servers",
        ["mcp_server_id"],
        ["id"],
        ondelete="SET NULL",
    )


def downgrade() -> None:
    op.drop_constraint(
        "fk_tool_versions_mcp_server", "tool_versions", type_="foreignkey"
    )
    op.create_foreign_key(
        "fk_tool_versions_mcp_server",
        "tool_versions",
        "mcp_servers",
        ["mcp_server_id"],
        ["id"],
        ondelete="RESTRICT",
    )
