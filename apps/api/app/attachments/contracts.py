"""Provider-independent immutable references to session file inputs."""

from uuid import UUID

from pydantic import BaseModel, ConfigDict


class AttachmentReference(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: UUID
    filename: str
    mime_type: str
    checksum_sha256: str
    processed_sha256: str
    newly_attached: bool
