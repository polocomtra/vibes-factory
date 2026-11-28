"""Add private session attachments and immutable run input references."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0026_session_attachments"
down_revision = "0025_agent_template_snapshots"
branch_labels = None
depends_on = None


def upgrade() -> None:
    uuid = postgresql.UUID(as_uuid=True)
    op.create_table(
        "session_attachments",
        sa.Column("id", uuid, primary_key=True),
        sa.Column(
            "workspace_id",
            uuid,
            sa.ForeignKey("workspaces.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "session_id",
            uuid,
            sa.ForeignKey("sessions.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "user_id",
            uuid,
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("filename", sa.String(255), nullable=False),
        sa.Column("mime_type", sa.String(255), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("checksum_sha256", sa.String(64), nullable=False),
        sa.Column("storage_uri", sa.Text(), nullable=False),
        sa.Column("processed_uri", sa.Text()),
        sa.Column("processed_sha256", sa.String(64)),
        sa.Column("parser_version", sa.Integer(), server_default="1", nullable=False),
        sa.Column("status", sa.String(32), server_default="UPLOADED", nullable=False),
        sa.Column("error_code", sa.String(128)),
        sa.Column("error_message", sa.Text()),
        sa.Column("idempotency_key_hash", sa.String(64), nullable=False),
        sa.Column(
            "message_id", uuid, sa.ForeignKey("messages.id", ondelete="SET NULL")
        ),
        sa.Column("detached_at", sa.DateTime(timezone=True)),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.UniqueConstraint(
            "session_id", "idempotency_key_hash", name="uq_attachment_key"
        ),
        sa.CheckConstraint("size_bytes > 0", name="ck_attachment_size_positive"),
    )
    op.create_index(
        "ix_attachment_session_created",
        "session_attachments",
        ["session_id", "created_at", "id"],
    )
    op.create_table(
        "run_attachments",
        sa.Column(
            "run_id",
            uuid,
            sa.ForeignKey("runs.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "attachment_id",
            uuid,
            sa.ForeignKey("session_attachments.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "workspace_id",
            uuid,
            sa.ForeignKey("workspaces.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("checksum_sha256", sa.String(64), nullable=False),
        sa.Column("processed_sha256", sa.String(64), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("run_attachments")
    op.drop_index("ix_attachment_session_created", table_name="session_attachments")
    op.drop_table("session_attachments")
