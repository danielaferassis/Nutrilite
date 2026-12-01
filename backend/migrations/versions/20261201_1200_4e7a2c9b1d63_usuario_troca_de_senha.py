"""usuario troca de senha

`usuario.trocar_senha`: a senha foi definida por um administrador (usuário
novo ou senha redefinida) e o usuário tem de trocá-la no próximo login, antes
de usar o sistema. Usuários existentes ficam com 0 (não são obrigados).

Revision ID: 4e7a2c9b1d63
Revises: 9d4b7e2a1c58
Create Date: 2026-12-01 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '4e7a2c9b1d63'
down_revision: Union[str, Sequence[str], None] = '9d4b7e2a1c58'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column(
        'usuario',
        sa.Column('trocar_senha', sa.Boolean(), server_default=sa.text('0'), nullable=False),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column('usuario', 'trocar_senha')
