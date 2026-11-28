"""Cronograma: o que os planos aprovados mandam secar e o que de fato chegou.

Junta, para um período:
- a linha do tempo dos planos aprovados e substituídos, e os trechos em que cada
  aprovado vale (em cada dia, o aprovado mais recente que cobre o dia);
- as alocações do plano que vale em cada dia;
- as previsões semanais com as entregas diárias de cada uma, o desvio
  (recebido − previsto) e a situação da semana (app/semanas.py), e as chegadas
  não previstas.
"""

import logging
from datetime import date, timedelta
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import or_, select
from sqlalchemy.orm import Session, joinedload, selectinload

from app import calendario, semanas
from app.acesso import requer_alguma_permissao
from app.database import get_db
from app.models import Plano, PlanoAlocacao, PrevisaoOferta, Recebimento, StatusPlano
from app.schemas import (
    HORIZONTE_MAXIMO_DIAS,
    AlocacaoCronograma,
    ChegadaCronograma,
    CronogramaRead,
    TrechoVigente,
)
from app.vigencia import trechos_vigentes, vigente_por_dia

log = logging.getLogger(__name__)

router = APIRouter(
    prefix="/cronograma",
    tags=["cronograma"],
    dependencies=[
        Depends(
            requer_alguma_permissao(
                "plano.consultar", "plano.simular", "plano.aprovar",
                "recebimento.consultar", "recebimento.registrar",
            )
        )
    ],
)


def _alocacao(alocacao: PlanoAlocacao, versao: int) -> AlocacaoCronograma:
    campos = {c: getattr(alocacao, c) for c in AlocacaoCronograma.model_fields if c != "versao"}
    return AlocacaoCronograma(**campos, versao=versao)


def _chegada_prevista(previsao: PrevisaoOferta, hoje: date) -> ChegadaCronograma:
    recebido = sum((r.kg_fresco for r in previsao.recebimentos), Decimal(0))
    situacao = semanas.situacao(previsao.semana, previsao.kg_fresco, recebido, hoje)
    # Semana aberta sem entrega ainda não tem desvio; daí em diante, sempre (até 0)
    tem_desvio = situacao != "aberta" or previsao.recebimentos
    desvio = recebido - previsao.kg_fresco if tem_desvio else None
    return ChegadaCronograma(
        previsao_id=previsao.id,
        erva=previsao.erva,
        origem=previsao.origem,
        semana=previsao.semana,
        prazo_entrega=semanas.prazo_entrega(previsao.semana),
        kg_previsto=previsao.kg_fresco,
        recebimentos=previsao.recebimentos,
        kg_recebido=recebido,
        desvio_kg=desvio,
        desvio_pct=None if desvio is None else round(float(100 * desvio / previsao.kg_fresco), 1),
        situacao=situacao,
        ajustada=bool(previsao.ajustes),
        talhao=previsao.talhao,
    )


def _chegada_nao_prevista(recebimento: Recebimento) -> ChegadaCronograma:
    return ChegadaCronograma(
        previsao_id=None,
        erva=recebimento.erva,
        origem=recebimento.origem,
        semana=None,
        prazo_entrega=None,
        kg_previsto=None,
        recebimentos=[recebimento],
        kg_recebido=recebimento.kg_fresco,
        desvio_kg=None,
        desvio_pct=None,
        situacao="nao_prevista",
        ajustada=False,
    )


@router.get("", response_model=CronogramaRead)
def get_cronograma(de: date, ate: date, db: Session = Depends(get_db)):
    if ate < de:
        raise HTTPException(status_code=422, detail="ate não pode ser anterior a de")
    if (ate - de).days + 1 > HORIZONTE_MAXIMO_DIAS:
        raise HTTPException(
            status_code=422, detail=f"período máximo de {HORIZONTE_MAXIMO_DIAS} dias"
        )
    hoje = calendario.hoje()

    planos = db.scalars(
        select(Plano)
        .options(joinedload(Plano.criado_por), joinedload(Plano.aprovado_por))
        .where(
            Plano.status.in_([StatusPlano.APROVADO, StatusPlano.SUBSTITUIDO]),
            Plano.inicio <= ate,
            Plano.fim >= de,
        )
        .order_by(Plano.aprovado_em, Plano.id)
    ).all()
    versoes = {p.id: p.versao for p in planos}
    # Em cada dia, só valem as alocações do aprovado mais recente que cobre o dia
    vigentes = vigente_por_dia(planos, de, ate)

    alocacoes = db.scalars(
        select(PlanoAlocacao)
        .join(Plano)
        .where(
            Plano.status == StatusPlano.APROVADO,
            PlanoAlocacao.dia >= de,
            PlanoAlocacao.dia <= ate,
        )
        .order_by(PlanoAlocacao.dia, PlanoAlocacao.secador, PlanoAlocacao.id)
    ).all()

    # Previsões das semanas que tocam o período, e as de fora dele recebidas dentro dele
    recebida_no_periodo = PrevisaoOferta.recebimentos.any(
        (Recebimento.data_recebimento >= de) & (Recebimento.data_recebimento <= ate)
    )
    previsoes = db.scalars(
        select(PrevisaoOferta)
        .options(
            joinedload(PrevisaoOferta.erva),
            selectinload(PrevisaoOferta.recebimentos).joinedload(Recebimento.erva),
            selectinload(PrevisaoOferta.recebimentos).joinedload(Recebimento.registrado_por),
            selectinload(PrevisaoOferta.ajustes),
        )
        .where(
            or_(
                (PrevisaoOferta.semana >= de - timedelta(days=6)) & (PrevisaoOferta.semana <= ate),
                recebida_no_periodo,
            )
        )
        .order_by(PrevisaoOferta.semana, PrevisaoOferta.id)
    ).all()
    nao_previstas = db.scalars(
        select(Recebimento)
        .options(joinedload(Recebimento.erva), joinedload(Recebimento.registrado_por))
        .where(
            Recebimento.previsao_id.is_(None),
            Recebimento.data_recebimento >= de,
            Recebimento.data_recebimento <= ate,
        )
        .order_by(Recebimento.data_recebimento, Recebimento.id)
    ).all()

    log.debug(
        "Cronograma %s a %s: %s planos, %s alocações, %s previsões, %s não previstas",
        de, ate, len(planos), len(alocacoes), len(previsoes), len(nao_previstas),
    )
    return CronogramaRead(
        de=de,
        ate=ate,
        hoje=hoje,
        planos=planos,
        vigencia=[
            TrechoVigente(plano_id=t.plano.id, versao=t.plano.versao, inicio=t.inicio, fim=t.fim)
            for t in trechos_vigentes(planos, de, ate)
        ],
        alocacoes=[
            _alocacao(a, versoes[a.plano_id])
            for a in alocacoes
            if vigentes.get(a.dia) is not None and vigentes[a.dia].id == a.plano_id
        ],
        chegadas=[_chegada_prevista(p, hoje) for p in previsoes]
        + [_chegada_nao_prevista(r) for r in nao_previstas],
    )
