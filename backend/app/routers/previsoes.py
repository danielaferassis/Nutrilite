"""Previsões semanais de oferta de erva fresca (regras em app/semanas.py).

Escopo por permissão:
- previsao.consultar: vê todas.
- previsao.gerenciar: vê, cadastra e altera todas (PCP).
- previsao.propria: vê, cadastra e altera só as que cadastrou (Fonte fornecedora).

Semana:
- só se cadastra previsão para semana que ainda não começou;
- até o domingo anterior, quem pode alterar muda tudo e pode remover;
- a partir da segunda-feira a previsão trava: só o PCP muda, só o kg, com
  motivo (fica em `previsao_ajuste`). Não se remove previsão travada.
"""

import logging
from datetime import date

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload, selectinload

from app import calendario, semanas
from app.acesso import Permissoes, requer_alguma_permissao
from app.database import get_db
from app.models import Origem, PrevisaoAjuste, PrevisaoOferta
from app.routers.demandas import ensure_erva_ativa
from app.schemas import PrevisaoCreate, PrevisaoRead, PrevisaoUpdate

log = logging.getLogger(__name__)

router = APIRouter(prefix="/previsoes", tags=["previsoes"])

# Todas as rotas leem as três permissões: o escopo depende da combinação delas
pode_acessar = requer_alguma_permissao(
    "previsao.consultar", "previsao.gerenciar", "previsao.propria"
)


def ve_todas(permissoes: Permissoes) -> bool:
    return permissoes.tem("previsao.consultar") or permissoes.tem("previsao.gerenciar")


def ensure_semana_futura(semana: date) -> None:
    if semanas.travada(semana, calendario.hoje()):
        raise HTTPException(
            status_code=422,
            detail=(
                f"A semana {semanas.rotulo(semana)} já começou: previsão só vale para semanas "
                "futuras. Registre a entrega como chegada não prevista em Cronograma e Recebimentos."
            ),
        )


def _ajustar_travada(
    previsao: PrevisaoOferta, campos: dict, permissoes: Permissoes, db: Session
) -> None:
    """Semana já começada: só o PCP muda o kg, com motivo registrado."""
    rotulo = semanas.rotulo(previsao.semana)
    if not permissoes.tem("previsao.gerenciar"):
        raise HTTPException(
            status_code=409,
            detail=f"A semana {rotulo} já começou: a previsão não pode mais ser alterada",
        )
    motivo = (campos.pop("motivo", None) or "").strip()
    mudancas = {c for c, v in campos.items() if getattr(previsao, c) != v}
    if mudancas - {"kg_fresco", "observacao"}:
        raise HTTPException(
            status_code=409,
            detail=f"A semana {rotulo} já começou: só o kg (e a observação) podem ser ajustados",
        )
    if "observacao" in mudancas:
        previsao.observacao = campos["observacao"]
    if "kg_fresco" not in mudancas:
        return
    if not motivo:
        raise HTTPException(
            status_code=422,
            detail=f"A semana {rotulo} já começou: informe o motivo do ajuste",
        )
    db.add(PrevisaoAjuste(
        previsao=previsao, kg_anterior=previsao.kg_fresco, kg_novo=campos["kg_fresco"],
        motivo=motivo, ajustado_por_id=permissoes.usuario.id,
    ))
    previsao.kg_fresco = campos["kg_fresco"]
    log.info(
        "Previsão %s (travada) ajustada por %s: %s kg; motivo: %s",
        previsao.id, permissoes.usuario.id, campos["kg_fresco"], motivo,
    )


def ensure_pode_alterar(permissoes: Permissoes) -> None:
    if not (permissoes.tem("previsao.gerenciar") or permissoes.tem("previsao.propria")):
        log.warning("Usuário %s só consulta previsões", permissoes.usuario.id)
        raise HTTPException(status_code=403, detail="Sem permissão")


def get_previsao_visivel_or_404(
    previsao_id: int, permissoes: Permissoes, db: Session
) -> PrevisaoOferta:
    previsao = db.get(PrevisaoOferta, previsao_id)
    # Previsão de outra fonte responde 404, para não revelar que ela existe
    if previsao is None or (
        not ve_todas(permissoes) and previsao.criado_por_id != permissoes.usuario.id
    ):
        log.warning("Previsão %s não encontrada para %s", previsao_id, permissoes.usuario.id)
        raise HTTPException(status_code=404, detail="Previsão não encontrada")
    return previsao


def get_previsao_alteravel_or_404(
    previsao_id: int, permissoes: Permissoes, db: Session
) -> PrevisaoOferta:
    ensure_pode_alterar(permissoes)
    previsao = get_previsao_visivel_or_404(previsao_id, permissoes, db)
    if not permissoes.tem("previsao.gerenciar") and previsao.criado_por_id != permissoes.usuario.id:
        # Quem só consulta vê a previsão de outra fonte, mas não pode alterá-la
        log.warning("Usuário %s tentou alterar a previsão %s", permissoes.usuario.id, previsao_id)
        raise HTTPException(status_code=403, detail="Só é possível alterar as próprias previsões")
    return previsao


@router.get("", response_model=list[PrevisaoRead])
def list_previsoes(
    erva_id: int | None = None,
    origem: Origem | None = None,
    semana_de: date | None = None,
    semana_ate: date | None = None,
    permissoes: Permissoes = Depends(pode_acessar),
    db: Session = Depends(get_db),
):
    query = select(PrevisaoOferta).options(
        joinedload(PrevisaoOferta.erva),
        joinedload(PrevisaoOferta.criado_por),
        selectinload(PrevisaoOferta.recebimentos),  # para `recebida`, sem uma consulta por linha
        selectinload(PrevisaoOferta.ajustes).joinedload(PrevisaoAjuste.ajustado_por),
    )
    if not ve_todas(permissoes):
        query = query.where(PrevisaoOferta.criado_por_id == permissoes.usuario.id)
    if erva_id is not None:
        query = query.where(PrevisaoOferta.erva_id == erva_id)
    if origem is not None:
        query = query.where(PrevisaoOferta.origem == origem)
    # Filtro por dia: entra a semana que contém o dia (segunda até domingo)
    if semana_de is not None:
        query = query.where(PrevisaoOferta.semana >= semanas.inicio_da_semana(semana_de))
    if semana_ate is not None:
        query = query.where(PrevisaoOferta.semana <= semana_ate)
    previsoes = db.scalars(
        query.order_by(PrevisaoOferta.semana, PrevisaoOferta.id)
    ).all()
    log.debug("Listando %s previsões", len(previsoes))
    return previsoes


@router.post("", response_model=PrevisaoRead, status_code=201)
def create_previsao(
    data: PrevisaoCreate,
    permissoes: Permissoes = Depends(pode_acessar),
    db: Session = Depends(get_db),
):
    ensure_pode_alterar(permissoes)
    ensure_erva_ativa(data.erva_id, db)
    ensure_semana_futura(data.semana)
    previsao = PrevisaoOferta(**data.model_dump(), criado_por_id=permissoes.usuario.id)
    db.add(previsao)
    db.commit()
    db.refresh(previsao)
    log.info("Previsão %s criada por %s", previsao.id, permissoes.usuario.id)
    return previsao


@router.get("/{previsao_id}", response_model=PrevisaoRead)
def get_previsao(
    previsao_id: int,
    permissoes: Permissoes = Depends(pode_acessar),
    db: Session = Depends(get_db),
):
    return get_previsao_visivel_or_404(previsao_id, permissoes, db)


@router.patch("/{previsao_id}", response_model=PrevisaoRead)
def update_previsao(
    previsao_id: int,
    data: PrevisaoUpdate,
    permissoes: Permissoes = Depends(pode_acessar),
    db: Session = Depends(get_db),
):
    previsao = get_previsao_alteravel_or_404(previsao_id, permissoes, db)
    campos = data.model_dump(exclude_unset=True)
    if semanas.travada(previsao.semana, calendario.hoje()):
        _ajustar_travada(previsao, campos, permissoes, db)
    else:
        campos.pop("motivo", None)  # semana aberta: muda livremente, sem registro de ajuste
        if "erva_id" in campos:
            ensure_erva_ativa(campos["erva_id"], db)
        if "semana" in campos:
            ensure_semana_futura(campos["semana"])
        for campo, valor in campos.items():
            setattr(previsao, campo, valor)
    db.commit()
    db.refresh(previsao)
    log.info("Previsão %s atualizada por %s", previsao.id, permissoes.usuario.id)
    return previsao


@router.delete("/{previsao_id}", status_code=204)
def delete_previsao(
    previsao_id: int,
    permissoes: Permissoes = Depends(pode_acessar),
    db: Session = Depends(get_db),
):
    previsao = get_previsao_alteravel_or_404(previsao_id, permissoes, db)
    if semanas.travada(previsao.semana, calendario.hoje()) or previsao.recebimentos:
        # A previsão travada é o compromisso da semana: some o registro do desvio
        raise HTTPException(
            status_code=409,
            detail=f"A semana {semanas.rotulo(previsao.semana)} já começou: a previsão não pode ser removida",
        )
    db.delete(previsao)
    db.commit()
    log.info("Previsão %s removida por %s", previsao_id, permissoes.usuario.id)
