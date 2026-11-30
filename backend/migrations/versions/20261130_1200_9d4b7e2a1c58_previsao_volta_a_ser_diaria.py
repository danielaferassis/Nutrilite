"""previsao volta a ser diaria

Desfaz f3a8c1d6e940 (previsão semanal). A planilha "Acompanhamento Produção de
Ervas" é orçamento anual, não a previsão de entrega; a previsão de entrega é
diária, como era antes:
- `semana` volta a ser `data_chegada` (a segunda-feira da semana gravada);
- saem `importada` (não há mais importação de previsões) e `previsao_ajuste`
  (ajuste com motivo em semana travada, regra só do modelo semanal).

O downgrade refaz o modelo semanal, como f3a8c1d6e940 (ajustes não voltam).

Revision ID: 9d4b7e2a1c58
Revises: f3a8c1d6e940
Create Date: 2026-11-30 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import mysql


# revision identifiers, used by Alembic.
revision: str = '9d4b7e2a1c58'
down_revision: Union[str, Sequence[str], None] = 'f3a8c1d6e940'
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
    op.drop_table('previsao_ajuste')  # leva junto o índice (que a FK usa)
    op.drop_column('previsao_oferta', 'importada')
    op.add_column('previsao_oferta', sa.Column('data_chegada', sa.Date(), nullable=True))
    op.execute("UPDATE previsao_oferta SET data_chegada = semana")
    op.alter_column('previsao_oferta', 'data_chegada', existing_type=sa.Date(), nullable=False)
    # O índice novo vem antes de tirar o antigo: o MySQL usa um índice começando
    # por erva_id para a FK fk_previsao_erva e não deixa removê-lo sem substituto
    op.create_index('idx_previsao_erva_chegada', 'previsao_oferta', ['erva_id', 'data_chegada'])
    op.drop_index('idx_previsao_erva_semana', table_name='previsao_oferta')
    op.drop_column('previsao_oferta', 'semana')


def downgrade() -> None:
    """Downgrade schema. Volta ao modelo semanal (segunda-feira da data de chegada)."""
    op.add_column('previsao_oferta', sa.Column('semana', sa.Date(), nullable=True))
    # WEEKDAY(): 0 = segunda-feira
    op.execute("UPDATE previsao_oferta SET semana = DATE_SUB(data_chegada, INTERVAL WEEKDAY(data_chegada) DAY)")
    op.alter_column('previsao_oferta', 'semana', existing_type=sa.Date(), nullable=False)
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
