"""Importação da planilha de acompanhamento (previsão semanal "In Natura kg").

As planilhas são montadas aqui, com números fictícios, no mesmo layout das abas
de erva do "Acompanhamento Produção de Ervas". Nenhum arquivo real entra no
repositório. "Hoje" é o sábado 28/11/2026 (conftest): a semana de 23/11 já
travou e a de 30/11 (W49) ainda está aberta.
"""

from datetime import date, datetime
from decimal import Decimal
from io import BytesIO

import pytest
from openpyxl import Workbook

from app.importacao.planilha_acompanhamento import (
    ErroPlanilha,
    ler_aba,
    listar_abas,
    primeira_aba_de_erva,
    sugerir_origem,
)
from app.models import Origem, PrevisaoOferta
from tests.conftest import CONSULTA, FONTE_A, PCP, lote

ABA = "Agro - Erva sintética A"
NOV, DEZ, JAN = datetime(2026, 11, 1), datetime(2026, 12, 1), datetime(2027, 1, 1)
# (mês, semana, kg): W48 = 23/11 (travada), W49 = 30/11, W50 = 07/12, W51 = 14/12
PADRAO = [(NOV, "W48", 300), (DEZ, "W49", 1000), (DEZ, "W50", 0), (DEZ, "W51", 2000)]


def planilha(
    linhas=PADRAO,
    *,
    aba: str = ABA,
    coluna_kg: str = "In Natura kg",
    antes: tuple[tuple[str, str], ...] = (),
) -> bytes:
    """Monta um .xlsx no layout do acompanhamento: bloco Planejado e bloco Realizado.

    `antes`: abas criadas antes da aba de erva, como (nome, estado), ex.: ("2022", "hidden").
    """
    livro = Workbook()
    livro.remove(livro.active)
    for nome, estado in antes:
        livro.create_sheet(nome).sheet_state = estado
    folha = livro.create_sheet(aba)
    folha.cell(5, 2, "Demanda (KG) - texto solto acima da tabela")
    folha.cell(26, 2, "Planejado")
    folha.cell(26, 13, "Realizado")
    cabecalho = {2: "Mês", 3: "Semana", 4: coluna_kg, 5: "In Natura kg Acc", 6: "Desid KG",
                 13: "Mês", 14: "Semana", 15: "Previsão Atualizada", 16: "Volume Atualizado"}
    for coluna, titulo in cabecalho.items():
        folha.cell(27, coluna, titulo)
    acumulado = 0
    for i, (mes, semana, kg) in enumerate(linhas, start=28):
        folha.cell(i, 2, mes)
        folha.cell(i, 3, semana)
        folha.cell(i, 4, kg)
        acumulado += kg if isinstance(kg, (int, float)) else 0
        folha.cell(i, 5, acumulado)  # acumulado não vira previsão
        folha.cell(i, 13, mes)
        folha.cell(i, 14, semana)
        folha.cell(i, 15, 77777)  # bloco Realizado: ignorado
    saida = BytesIO()
    livro.save(saida)
    return saida.getvalue()


def enviar(cliente, conteudo: bytes, *, confirmar=False, usuario=PCP, nome="acompanhamento.xlsx", **campos):
    cliente.logar(usuario)
    rota = "/api/previsoes/importacao" if confirmar else "/api/previsoes/importacao/previa"
    arquivos = {"arquivo": (nome, conteudo, "application/octet-stream")}
    return cliente.post(rota, files=arquivos, data={k: str(v) for k, v in campos.items()})


def importar(cliente, conteudo: bytes, **campos):
    padrao = {"aba": ABA, "erva_id": 1, "origem": "fazenda_propria", **campos}
    return enviar(cliente, conteudo, confirmar=True, **padrao)


def previsoes(db) -> list[tuple]:
    db.expire_all()
    return sorted(
        (p.semana, p.kg_fresco, p.origem, p.importada)
        for p in db.query(PrevisaoOferta).all()
    )


# --- Leitura da aba ---


def test_le_semanas_in_natura_e_ignora_zeros_acumulados_e_realizado():
    linhas = [*PADRAO, (DEZ, "W52", "1.234,5"), (DEZ, "W53", None)]

    lida = ler_aba(planilha(linhas), ABA)

    assert lida.coluna_kg == "In Natura kg"
    assert [(s.semana, s.kg, s.linha, s.coluna) for s in lida.semanas] == [
        (date(2026, 11, 23), Decimal(300), 28, "D"),
        (date(2026, 11, 30), Decimal(1000), 29, "D"),
        (date(2026, 12, 14), Decimal(2000), 31, "D"),
        (date(2026, 12, 21), Decimal("1234.5"), 32, "D"),  # texto no formato brasileiro
    ]
    # O período inclui as semanas com 0 ou vazias: é nele que a sincronização remove
    assert (lida.de, lida.ate) == (date(2026, 11, 23), date(2026, 12, 28))
    assert lida.erros == [] and lida.avisos == []


def test_semana_vira_segunda_feira_iso_no_ano_mais_perto_do_mes():
    linhas = [
        (datetime(2025, 12, 1), "W1", 10),  # W1 marcada em dezembro: é a 1ª semana de 2026
        (datetime(2026, 2, 1), "W07", 20),  # zero à esquerda
        (DEZ, "W53/1", 30),  # 2026 tem 53 semanas ISO
        (JAN, "W2", 40),
        (datetime(2027, 1, 18), 4, 50),  # número sem "W": "Mês" traz a data real
        (datetime(2027, 1, 27), 5, 60),  # data real no meio da semana: vale a segunda
    ]

    semanas = [s.semana for s in ler_aba(planilha(linhas), ABA).semanas]

    assert semanas == [
        date(2025, 12, 29), date(2026, 2, 9), date(2026, 12, 28), date(2027, 1, 11),
        date(2027, 1, 18), date(2027, 1, 25),
    ]


def test_aceita_volume_kg_da_aba_do_agriao():
    lida = ler_aba(planilha(coluna_kg="Volume (kg)", aba="Agro-Proc - Agrião"), "Agro-Proc - Agrião")
    assert lida.coluna_kg == "Volume (kg)"
    assert len(lida.semanas) == 3


def test_linha_sem_mes_usa_a_vizinha_e_avisa():
    linhas = [(None, "W46", 100), (None, "W47", 0), (NOV, "W48", 300), (DEZ, "W49", 400)]

    lida = ler_aba(planilha(linhas), ABA)

    assert [s.semana for s in lida.semanas] == [date(2026, 11, 9), date(2026, 11, 23), date(2026, 11, 30)]
    assert lida.erros == []
    assert lida.avisos == ["Linha 28: sem mês; semana W46 entendida como 09/11/2026 pela linha 30"]


def test_erros_de_celula_apontam_linha_coluna_e_semana():
    linhas = [
        (NOV, "W48", 300),
        (DEZ, None, 50),  # kg sem semana
        (DEZ, "semana 49", 50),  # rótulo que não é semana
        (DEZ, "W49", "#REF!"),  # fórmula quebrada (vínculo externo)
        (DEZ, "W50", -5),
        (DEZ, "W50", 10),  # repetida
        (NOV, "W47", 10),  # fora da ordem
        (datetime(2026, 7, 1), "W51", 10),  # semana longe do mês informado
        (None, 52, 10),  # número sem "W" exige a data real da semana em "Mês"
    ]

    lida = ler_aba(planilha(linhas), ABA)

    assert [(e.linha, e.coluna, e.mensagem) for e in lida.erros] == [
        (29, "C", "Linha com kg, mas sem semana"),
        (30, "C", "Semana inválida: 'semana 49'"),
        (31, "D", "Valor não numérico: '#REF!'"),
        (32, "D", "Quantidade negativa: -5"),
        (33, "C", "Semana 07/12/2026 repetida (já aparece na linha 32)"),
        (34, "C", "Semana 16/11/2026 fora da ordem (depois da linha 32, de 07/12/2026); confira semana e mês"),
        (35, "C", "Semana W51 não combina com o mês 07/2026"),
        (36, "B", "Semana 52 sem 'W' precisa da data da semana em 'Mês'"),
    ]
    assert lida.erros[2].semana == date(2026, 11, 30)  # a semana entra no erro quando é conhecida


@pytest.mark.parametrize(
    ("valor", "mensagem"),
    [
        ("NaN", "Valor não numérico: 'NaN'"),
        ("Infinity", "Valor não numérico: 'Infinity'"),
        (0.0004, "Quantidade menor que 0,001 kg: 0.0004"),
        (1e10, "Quantidade grande demais: 10000000000"),
    ],
)
def test_numeros_fora_da_coluna_viram_erro_da_celula(valor, mensagem):
    lida = ler_aba(planilha([(DEZ, "W49", valor)]), ABA)
    assert [e.mensagem for e in lida.erros] == [mensagem]


def test_kg_e_arredondado_para_a_precisao_da_coluna():
    (semana,) = ler_aba(planilha([(DEZ, "W49", 12.34567)]), ABA).semanas
    assert semana.kg == Decimal("12.346")


@pytest.mark.parametrize(
    ("conteudo", "mensagem"),
    [
        (b"nao e um xlsx", "Não foi possível abrir o arquivo"),
        (planilha(coluna_kg="Desidratado"), "não está no formato do acompanhamento"),
    ],
)
def test_layout_desconhecido(conteudo, mensagem):
    with pytest.raises(ErroPlanilha, match=mensagem):
        ler_aba(conteudo, ABA)


def test_abas_ocultas_nao_aparecem_e_a_primeira_de_erva_abre_a_previa():
    conteudo = planilha(antes=(("Produção 2022", "hidden"), ("Dados BI", "visible")))
    assert listar_abas(conteudo) == ["Dados BI", ABA]
    assert primeira_aba_de_erva(conteudo) == ABA


@pytest.mark.parametrize(
    ("aba", "origem"),
    [
        ("Agro - Camomila", "fazenda_propria"),
        ("Pesquisa - Salsa", "pd"),
        ("Agro-Proc - Agrião", None),  # mistura Fazenda e Procompete: o usuário escolhe
        ("Procompete Agrião", "procompete"),
        ("Planilha1", None),
    ],
)
def test_sugere_origem_pelo_nome_da_aba(aba, origem):
    assert sugerir_origem(aba) == origem


# --- Prévia e aplicação ---


def test_previa_nao_grava_e_sugere_erva_origem_e_aba(cliente, db):
    conteudo = planilha(antes=(("Produção 2022", "hidden"), ("Dados BI", "visible")))

    resposta = enviar(cliente, conteudo)

    assert resposta.status_code == 200
    corpo = resposta.json()
    assert (corpo["aba"], corpo["abas"]) == (ABA, ["Dados BI", ABA])
    assert (corpo["erva_sugerida_id"], corpo["erva_id"]) == (1, 1)
    assert (corpo["origem_sugerida"], corpo["origem"]) == ("fazenda_propria", "fazenda_propria")
    # W48 já travou: não é criada, só avisada; W49 e W51 seriam criadas
    assert [(l["semana"], float(l["kg_fresco"])) for l in corpo["criar"]] == [
        ("2026-11-30", 1000), ("2026-12-14", 2000),
    ]
    assert corpo["avisos"][0].startswith("1 semana(s) que já começaram (23/11 a 29/11/2026, 300 kg no total)")
    assert previsoes(db) == []


def test_aba_que_mistura_origens_pede_a_origem(cliente, db):
    conteudo = planilha(aba="Agro-Proc - Erva sintética A")

    corpo = enviar(cliente, conteudo).json()

    assert corpo["origem_sugerida"] is None and corpo["criar"] == []
    assert any("Escolha a origem" in a for a in corpo["avisos"])
    corpo = enviar(cliente, conteudo, origem="procompete").json()
    assert len(corpo["criar"]) == 2


def test_importa_e_reimporta_sincronizando_so_semanas_abertas(cliente, db):
    assert importar(cliente, planilha()).json()["aplicada"] is True
    assert previsoes(db) == [
        (date(2026, 11, 30), Decimal(1000), Origem.FAZENDA_PROPRIA, True),
        (date(2026, 12, 14), Decimal(2000), Origem.FAZENDA_PROPRIA, True),
    ]
    assert {p.criado_por_id for p in db.query(PrevisaoOferta)} == {PCP}

    # O produtor revisou: W49 mudou, W50 entrou, W51 zerou
    revisada = [(NOV, "W48", 300), (DEZ, "W49", 800), (DEZ, "W50", 500), (DEZ, "W51", 0)]
    corpo = importar(cliente, planilha(revisada)).json()

    assert [(l["semana"], float(l["kg_atual"]), float(l["kg_fresco"])) for l in corpo["alterar"]] == [
        ("2026-11-30", 1000, 800),
    ]
    assert [l["semana"] for l in corpo["criar"]] == ["2026-12-07"]
    assert [l["semana"] for l in corpo["remover"]] == ["2026-12-14"]
    assert [(s, kg) for s, kg, _, _ in previsoes(db)] == [
        (date(2026, 11, 30), Decimal(800)), (date(2026, 12, 7), Decimal(500)),
    ]


def test_reimportar_igual_nao_muda_nada(cliente, db):
    importar(cliente, planilha())
    corpo = enviar(cliente, planilha(), aba=ABA, erva_id=1, origem="fazenda_propria").json()
    assert (corpo["criar"], corpo["alterar"], corpo["remover"]) == ([], [], [])


def test_semana_travada_nao_e_alterada_nem_removida_pela_planilha(cliente, db):
    importada = lote(db, semana=date(2026, 11, 23), kg_fresco=Decimal(250),
                     origem=Origem.FAZENDA_PROPRIA, importada=True)
    sumiu = lote(db, semana=date(2026, 11, 16), kg_fresco=Decimal(90),
                 origem=Origem.FAZENDA_PROPRIA, importada=True)
    linhas = [(NOV, "W47", 0), (NOV, "W48", 300), (DEZ, "W49", 1000)]

    corpo = importar(cliente, planilha(linhas)).json()

    assert corpo["alterar"] == [] and corpo["remover"] == []
    avisos = " | ".join(corpo["avisos"])
    assert "a planilha diz 300 kg e o sistema tem 250 kg" in avisos
    assert f"a previsão {sumiu.id} (90 kg) será mantida" in avisos
    db.expire_all()
    assert db.get(PrevisaoOferta, importada.id).kg_fresco == Decimal(250)


def test_erro_em_semana_travada_vira_aviso_e_nao_bloqueia(cliente, db):
    linhas = [(NOV, "W48", "#REF!"), (DEZ, "W49", 1000)]

    corpo = importar(cliente, planilha(linhas)).json()

    assert corpo["erros"] == []
    assert any("Linha 28 (D): Valor não numérico" in a and "linha ignorada" in a for a in corpo["avisos"])
    assert [s for s, *_ in previsoes(db)] == [date(2026, 11, 30)]


def test_nao_toca_manuais_outras_ervas_origens_e_avisa_possivel_duplicidade(cliente, db):
    lote(db, semana=date(2026, 11, 30), origem=Origem.FAZENDA_PROPRIA)  # manual, mesma semana
    lote(db, semana=date(2026, 11, 30), erva_id=2, origem=Origem.FAZENDA_PROPRIA, importada=True)
    lote(db, semana=date(2026, 11, 30), origem=Origem.PD, importada=True)
    lote(db, semana=date(2027, 3, 1), origem=Origem.FAZENDA_PROPRIA, importada=True)  # fora do período

    corpo = importar(cliente, planilha()).json()

    assert corpo["remover"] == [] and len(corpo["criar"]) == 2
    assert any("cadastrada(s) na tela" in a and "30/11" in a for a in corpo["avisos"])
    assert db.query(PrevisaoOferta).count() == 6


def test_com_erro_na_planilha_nada_e_gravado(cliente, db):
    linhas = [(DEZ, "W49", 1000), (DEZ, "W50", "abc")]

    previa = enviar(cliente, planilha(linhas)).json()
    assert [(e["linha"], e["coluna"]) for e in previa["erros"]] == [(29, "D")]

    resposta = importar(cliente, planilha(linhas))
    assert resposta.status_code == 422
    assert "nada foi gravado" in resposta.json()["detail"]
    assert previsoes(db) == []


@pytest.mark.parametrize("usuario", [FONTE_A, CONSULTA])
def test_exige_permissao_de_gerenciar_previsoes(cliente, usuario):
    assert enviar(cliente, planilha(), usuario=usuario).status_code == 403


@pytest.mark.parametrize(
    ("campos", "nome", "status"),
    [
        ({}, "acompanhamento.csv", 422),  # não é .xlsx
        ({"aba": "Não existe"}, "acompanhamento.xlsx", 422),
        ({"erva_id": 3}, "acompanhamento.xlsx", 422),  # erva inativa
    ],
)
def test_pedidos_invalidos(cliente, campos, nome, status):
    assert enviar(cliente, planilha(), nome=nome, **campos).status_code == status


def test_aplicar_exige_aba_erva_e_origem(cliente):
    resposta = enviar(cliente, planilha(), confirmar=True, aba=ABA, erva_id=1)
    assert resposta.status_code == 422
