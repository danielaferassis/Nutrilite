"""Importação das previsões semanais da planilha "Acompanhamento Produção de Ervas".

Fluxo em dois passos, com o mesmo arquivo:
1. POST /previsoes/importacao/previa: lê a aba e mostra o que seria criado,
   alterado e removido. Não grava nada.
2. POST /previsoes/importacao: recalcula e aplica, tudo numa transação.

Lê as colunas em amarelo ("PREENCHER") da aba; cada uma é uma série com a sua
origem ("Volume Fazenda" = Fazenda Própria, "Volume ProCompet" = Procompete; "In
Natura kg" = origem pelo nome da aba ou escolhida pelo usuário).

Sincronização (por erva + origem de cada série, nas semanas dela), só com as
previsões que vieram da planilha (`importada`); as cadastradas na tela nunca são tocadas:
- chave = semana;
- semana nova na planilha → cria; kg diferente → altera; semana que sumiu ou
  ficou com 0 → remove;
- semana já começada (travada, app/semanas.py) nunca é criada, alterada nem
  removida pela planilha: a diferença vira aviso (o PCP ajusta com motivo na tela);
- erro de célula numa semana travada também vira aviso: ela não seria usada.
Com qualquer outro erro de célula, nada é gravado.
"""

import logging
from collections import defaultdict
from decimal import Decimal

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import calendario, semanas
from app.acesso import requer_permissao
from app.database import get_db
from app.importacao.planilha_acompanhamento import (
    ErroPlanilha,
    SerieLida,
    ler_aba,
    listar_abas,
    primeira_aba_de_erva,
    sugerir_origem,
)
from app.models import Erva, Origem, PrevisaoOferta, Usuario
from app.schemas import (
    ColunaImportacao,
    ImportacaoErroRead,
    ImportacaoPrevisoesRead,
    LinhaImportacaoPrevisao,
)
from app.texto import normalizar

log = logging.getLogger(__name__)

pode_importar = requer_permissao("previsao.gerenciar")

router = APIRouter(prefix="/previsoes/importacao", tags=["previsoes"])

TAMANHO_MAXIMO = 20 * 1024 * 1024  # 20 MB, o mesmo das importações do Infinity


async def _ler_arquivo(arquivo: UploadFile) -> bytes:
    if not (arquivo.filename or "").lower().endswith(".xlsx"):
        raise HTTPException(status_code=422, detail="Envie a planilha em .xlsx (Excel)")
    conteudo = await arquivo.read(TAMANHO_MAXIMO + 1)
    if len(conteudo) > TAMANHO_MAXIMO:
        raise HTTPException(status_code=413, detail="Arquivo maior que 20 MB")
    return conteudo


def _kg(valor: Decimal) -> str:
    """'1234.500' → '1.234,5 kg' (sem isso, '300.000 kg' parece trezentos mil)."""
    texto = f"{valor.normalize():,f}".replace(",", "X").replace(".", ",").replace("X", ".")
    return f"{texto} kg"


def _sugerir_erva(aba: str, db: Session) -> int | None:
    """Erva ativa cujo nome ou código aparece no nome da aba (ex.: "Agro - Camomila")."""
    ervas = db.scalars(select(Erva).where(Erva.ativo.is_(True))).all()
    nome = normalizar(aba)
    candidatas = [e for e in ervas if normalizar(e.nome) in nome or normalizar(e.codigo) in nome]
    return candidatas[0].id if len(candidatas) == 1 else None


ROTULO_ORIGEM = {Origem.FAZENDA_PROPRIA: "Fazenda Própria", Origem.PROCOMPETE: "Procompete", Origem.PD: "P&D"}


def _comparar(
    serie: SerieLida, erva_id: int, origem: Origem, db: Session, prefixo: str = ""
) -> tuple[list, list, list, list[str], list[PrevisaoOferta]]:
    """O que criar, alterar e remover de uma série. Devolve também as previsões a remover.

    `prefixo` identifica a série nos avisos quando a aba tem mais de uma (ex.: "Procompete: ").
    """
    hoje = calendario.hoje()
    existentes = db.scalars(
        select(PrevisaoOferta)
        .where(
            PrevisaoOferta.erva_id == erva_id,
            PrevisaoOferta.origem == origem,
            PrevisaoOferta.semana >= serie.de,
            PrevisaoOferta.semana <= serie.ate,
        )
        .order_by(PrevisaoOferta.semana, PrevisaoOferta.id)
    ).all()
    importadas: dict = defaultdict(list)
    manuais: list[PrevisaoOferta] = []
    for previsao in existentes:
        (importadas[previsao.semana] if previsao.importada else manuais).append(previsao)

    criar, alterar, remover, avisos = [], [], [], []
    a_remover: list[PrevisaoOferta] = []
    vistas: set[int] = set()
    passadas = []  # semanas já começadas que a planilha traz e o sistema não tem
    for nova in serie.semanas:
        travada = semanas.travada(nova.semana, hoje)
        rotulo = semanas.rotulo(nova.semana)
        iguais = importadas.get(nova.semana, [])
        if not iguais:
            if travada:
                passadas.append(nova)
            else:
                criar.append(LinhaImportacaoPrevisao(
                    semana=nova.semana, origem=origem, kg_fresco=nova.kg, linha=nova.linha,
                ))
            continue
        atual = iguais[0]
        vistas.add(atual.id)
        if atual.kg_fresco == nova.kg:
            continue
        if travada:
            avisos.append(
                f"{prefixo}Semana {rotulo}: a planilha diz {_kg(nova.kg)} e o sistema tem {_kg(atual.kg_fresco)}, "
                "mas a semana já começou e a previsão não será alterada (o PCP pode ajustar, com "
                "motivo, em Previsões)"
            )
            continue
        alterar.append(LinhaImportacaoPrevisao(
            semana=nova.semana, origem=origem, kg_fresco=nova.kg, kg_atual=atual.kg_fresco,
            previsao_id=atual.id, linha=nova.linha,
        ))

    if passadas:
        # Uma linha só: na 1ª importação, todas as semanas do ano até hoje cairiam aqui
        primeira, ultima = passadas[0].semana, passadas[-1].semana
        periodo = semanas.rotulo(primeira) if primeira == ultima else (
            f"{primeira:%d/%m/%Y} a {semanas.fim_da_semana(ultima):%d/%m/%Y}"
        )
        avisos.insert(0, (
            f"{prefixo}{len(passadas)} semana(s) que já começaram ({periodo}, "
            f"{_kg(sum((p.kg for p in passadas), Decimal(0)))} no total) estão na planilha mas não "
            "serão criadas: previsão só vale para semana futura (entregas dessas semanas entram "
            "como não previstas)"
        ))

    for lista in importadas.values():
        for previsao in lista:
            if previsao.id in vistas:
                continue
            if semanas.travada(previsao.semana, hoje):
                avisos.append(
                    f"{prefixo}Semana {semanas.rotulo(previsao.semana)}: saiu da planilha (ou ficou com 0), mas "
                    f"já começou; a previsão {previsao.id} ({_kg(previsao.kg_fresco)}) será mantida"
                )
                continue
            remover.append(LinhaImportacaoPrevisao(
                semana=previsao.semana, origem=origem, kg_fresco=None,
                kg_atual=previsao.kg_fresco, previsao_id=previsao.id,
            ))
            a_remover.append(previsao)

    if manuais:
        semanas_manuais = sorted({p.semana for p in manuais})
        lista = ", ".join(f"{s:%d/%m}" for s in semanas_manuais[:8])
        mais = f" e mais {len(semanas_manuais) - 8}" if len(semanas_manuais) > 8 else ""
        avisos.append(
            f"{prefixo}{len(manuais)} previsão(ões) desta erva e origem cadastrada(s) na tela nas semanas de "
            f"{lista}{mais}: elas continuam valendo e somam com as da planilha. Confira se não é a "
            "mesma entrega contada duas vezes."
        )
    return criar, alterar, remover, avisos, a_remover


def _processar(
    conteudo: bytes, aba: str | None, erva_id: int | None, origem: Origem | None, db: Session
) -> tuple[ImportacaoPrevisoesRead, list[PrevisaoOferta]]:
    try:
        abas = listar_abas(conteudo)
        escolhida = aba or primeira_aba_de_erva(conteudo) or (abas[0] if abas else None)
        if escolhida is None:
            raise ErroPlanilha("O arquivo não tem nenhuma aba visível")
        lida = ler_aba(conteudo, escolhida)
    except ErroPlanilha as erro:
        raise HTTPException(status_code=422, detail=str(erro))

    sugerida = _sugerir_erva(lida.aba, db)
    if erva_id is not None:
        erva = db.get(Erva, erva_id)
        if erva is None or not erva.ativo:
            raise HTTPException(status_code=422, detail="Erva inexistente ou inativa")
    usada = erva_id if erva_id is not None else sugerida
    origem_sugerida = sugerir_origem(lida.aba)
    origem_usada = origem or (Origem(origem_sugerida) if origem_sugerida else None)
    # Origem de cada série: a do cabeçalho ("Volume Fazenda"…) ou a da aba/usuário
    origens = [Origem(s.origem) if s.origem else origem_usada for s in lida.series]
    origem_necessaria = any(s.origem is None for s in lida.series)
    repetidas = {o for o in origens if o is not None and origens.count(o) > 1}
    if repetidas:
        raise HTTPException(
            status_code=422,
            detail=(
                f"A aba {lida.aba!r} tem mais de uma coluna em amarelo para a mesma origem "
                f"({', '.join(ROTULO_ORIGEM[o] for o in repetidas)}): não dá para saber qual vale"
            ),
        )

    # Erro numa semana que já começou não bloqueia: ela não seria criada nem alterada
    hoje = calendario.hoje()
    erros, avisos_travadas = [], []
    for erro in lida.erros:
        if erro.semana is not None and semanas.travada(erro.semana, hoje):
            avisos_travadas.append(
                f"Linha {erro.linha} ({erro.coluna}): {erro.mensagem}. A semana já começou: linha ignorada"
            )
        else:
            erros.append(ImportacaoErroRead(linha=erro.linha, coluna=erro.coluna, mensagem=erro.mensagem))

    criar, alterar, remover, avisos, a_remover = [], [], [], [], []
    if usada is None:
        avisos.append("Escolha a erva desta aba para ver o que muda")
    elif None in origens:
        avisos.append("Escolha a origem desta aba (ela mistura origens ou o nome não indica) para ver o que muda")
    else:
        varias = len(lida.series) > 1
        for serie, origem_serie in zip(lida.series, origens):
            if serie.de is None:
                continue
            prefixo = f"{ROTULO_ORIGEM[origem_serie]} ({serie.cabecalho}): " if varias else ""
            c, a, r, av, rem = _comparar(serie, usada, origem_serie, db, prefixo)
            criar += c
            alterar += a
            remover += r
            avisos += av
            a_remover += rem

    resposta = ImportacaoPrevisoesRead(
        aplicada=False,
        abas=abas,
        aba=lida.aba,
        colunas=[
            ColunaImportacao(coluna=s.coluna, cabecalho=s.cabecalho, origem=o)
            for s, o in zip(lida.series, origens)
        ],
        origem_necessaria=origem_necessaria,
        erva_sugerida_id=sugerida,
        erva_id=usada,
        origem_sugerida=origem_sugerida,
        origem=origem_usada,
        de=lida.de,
        ate=lida.ate,
        total_kg=sum((x.kg for s in lida.series for x in s.semanas), Decimal(0)),
        criar=criar,
        alterar=alterar,
        remover=remover,
        avisos=lida.avisos + avisos_travadas + avisos,
        erros=erros,
    )
    return resposta, a_remover


@router.post("/previa", response_model=ImportacaoPrevisoesRead)
async def previa_importacao(
    arquivo: UploadFile = File(...),
    aba: str | None = Form(None),
    erva_id: int | None = Form(None),
    origem: Origem | None = Form(None),
    usuario: Usuario = Depends(pode_importar),
    db: Session = Depends(get_db),
):
    conteudo = await _ler_arquivo(arquivo)
    resposta, _ = _processar(conteudo, aba, erva_id, origem, db)
    log.info(
        "Prévia da importação de %r (aba %r) por %s: %d criar, %d alterar, %d remover, %d erros",
        arquivo.filename, resposta.aba, usuario.id,
        len(resposta.criar), len(resposta.alterar), len(resposta.remover), len(resposta.erros),
    )
    return resposta


@router.post("", response_model=ImportacaoPrevisoesRead)
async def aplicar_importacao(
    arquivo: UploadFile = File(...),
    aba: str = Form(...),
    erva_id: int = Form(...),
    # Só exigida quando alguma coluna amarela não define a origem ("In Natura kg")
    origem: Origem | None = Form(None),
    usuario: Usuario = Depends(pode_importar),
    db: Session = Depends(get_db),
):
    conteudo = await _ler_arquivo(arquivo)
    resposta, a_remover = _processar(conteudo, aba, erva_id, origem, db)
    if resposta.origem_necessaria and origem is None:
        raise HTTPException(status_code=422, detail="Escolha a origem desta aba")
    if resposta.erros:
        raise HTTPException(
            status_code=422,
            detail=f"A planilha tem {len(resposta.erros)} erro(s). Corrija e envie de novo; nada foi gravado.",
        )

    observacao = f"Importada da planilha (aba {resposta.aba})"[:500]
    for linha in resposta.criar:
        db.add(PrevisaoOferta(
            erva_id=erva_id, origem=linha.origem, semana=linha.semana, kg_fresco=linha.kg_fresco,
            importada=True, observacao=observacao, criado_por_id=usuario.id,
        ))
    for linha in resposta.alterar:
        db.get(PrevisaoOferta, linha.previsao_id).kg_fresco = linha.kg_fresco
    for previsao in a_remover:
        db.delete(previsao)
    db.commit()

    log.info(
        "Importação de %r (aba %r) por %s: %d criadas, %d alteradas, %d removidas",
        arquivo.filename, resposta.aba, usuario.id,
        len(resposta.criar), len(resposta.alterar), len(resposta.remover),
    )
    return resposta.model_copy(update={"aplicada": True})
