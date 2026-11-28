"""previsao semanal

A previsão de erva fresca passa a ser por semana (regras em app/semanas.py):
- `data_chegada` vira `semana` (segunda-feira da semana da data antiga);
- `importada` marca as previsões que vieram da planilha (antes: talhão preenchido);
- `previsao_ajuste` guarda os ajustes do PCP em previsões já travadas.

Previsões diárias de uma mesma semana viram várias previsões semanais da mesma
semana: o total da semana continua o mesmo.

Revision ID: f3a8c1d6e940
Revises: 6626f0f21fe0
Create Date: 2026-11-28 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import mysql


# revision identifiers, used by Alembic.
revision: str = 'f3a8c1d6e940'
down_revision: Union[str, Sequence[str], None] = '6626f0f21fe0'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

TABLE_OPTS = {
    'mysql_engine': 'InnoDB',
    'mysql_charset': 'utf8mb4',
    'mysql_collate': 'utf8mb4_unicode_ci',
}
UNSIGNED_INT = mysql.INTEGER(unsigned=True)
KG = sa.Numeric(12, 3)


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column('previsao_oferta', sa.Column('semana', sa.Date(), nullable=True))
    # WEEKDAY(): 0 = segunda-feira
    op.execute("UPDATE previsao_oferta SET semana = DATE_SUB(data_chegada, INTERVAL WEEKDAY(data_chegada) DAY)")
    op.alter_column('previsao_oferta', 'semana', existing_type=sa.Date(), nullable=False)
    # O índice novo vem antes de tirar o antigo: o MySQL usa um índice começando
    # por erva_id para a FK fk_previsao_erva e não deixa removê-lo sem substituto
    op.create_index('idx_previsao_erva_semana', 'previsao_oferta', ['erva_id', 'semana'])
    op.drop_index('idx_previsao_erva_chegada', table_name='previsao_oferta')
    op.drop_column('previsao_oferta', 'data_chegada')

    op.add_column(
        'previsao_oferta',
        sa.Column('importada', sa.Boolean(), server_default=sa.text('0'), nullable=False),
    )
    op.execute("UPDATE previsao_oferta SET importada = 1 WHERE talhao IS NOT NULL")

    op.create_table(
        'previsao_ajuste',
        sa.Column('id', UNSIGNED_INT, autoincrement=True, nullable=False),
        sa.Column('previsao_id', UNSIGNED_INT, nullable=False),
        sa.Column('kg_anterior', KG, nullable=False),
        sa.Column('kg_novo', KG, nullable=False),
        sa.Column('motivo', sa.String(length=500), nullable=False),
        sa.Column('ajustado_por_id', UNSIGNED_INT, nullable=False),
        sa.Column('ajustado_em', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(['previsao_id'], ['previsao_oferta.id'], name='fk_ajuste_previsao', ondelete='RESTRICT'),
        sa.ForeignKeyConstraint(['ajustado_por_id'], ['usuario.id'], name='fk_ajuste_usuario', ondelete='RESTRICT'),
        sa.PrimaryKeyConstraint('id'),
        **TABLE_OPTS,
    )
    op.create_index('idx_ajuste_previsao', 'previsao_ajuste', ['previsao_id'])


def downgrade() -> None:
    """Downgrade schema. A previsão volta a ser diária na segunda-feira da semana."""
    op.drop_table('previsao_ajuste')  # leva junto o índice (que a FK usa)
    op.drop_column('previsao_oferta', 'importada')
    op.add_column('previsao_oferta', sa.Column('data_chegada', sa.Date(), nullable=True))
    op.execute("UPDATE previsao_oferta SET data_chegada = semana")
    op.alter_column('previsao_oferta', 'data_chegada', existing_type=sa.Date(), nullable=False)
    op.create_index('idx_previsao_erva_chegada', 'previsao_oferta', ['erva_id', 'data_chegada'])
    op.drop_index('idx_previsao_erva_semana', table_name='previsao_oferta')
    op.drop_column('previsao_oferta', 'semana')
