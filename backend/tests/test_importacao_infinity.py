"""Importação dos apontamentos do Infinity (app/importacao/parsers/infinity.py).

Arquivos montados aqui com dados fictícios, no layout do export do Infinity.
"""

from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

import pytest
from openpyxl import Workbook
from sqlalchemy import text

from app.importacao.contexto import ContextoImportacao, ErroImportacao
from app.importacao.parsers.infinity import importar_infinity
from app.models import ApontamentoSecagem, Base, Importacao, Secador

CABECALHO = [
    "Processo", "Turno", "Data", "Hora", "Funcionário", "Produto (Descrição)", "Produto (Lote)",
    "Batch-SB", "Quantidade", "Temperatura", "Hora Inicial", "Hora Final", "Duração", "Observações",
]
PROCESSO = "SEC-01-Secador Teste"


def linha(**campos) -> list:
    padrao = {
        "Processo": PROCESSO, "Turno": "Turno A", "Data": "01/12/2026", "Hora": "10:00:00",
        "Funcionário": "Operador A", "Produto (Descrição)": "Erva sintética A Desidratada", "Produto (Lote)": "LOTE-1",
        "Batch-SB": "1", "Quantidade": "50", "Temperatura": "60", "Hora Inicial": "07:00",
        "Hora Final": "09:30", "Duração": "150", "Observações": "",
    }
    padrao.update(campos)
    return [padrao[c] for c in CABECALHO]


@pytest.fixture
def banco(cadastro):
    with cadastro.get_bind().begin() as conexao:
        # importacao usa TINYINT do MySQL, que o SQLite não entende (como usuario no conftest)
        conexao.execute(text(
            "CREATE TABLE importacao (id INTEGER PRIMARY KEY, usuario_id INTEGER, tipo TEXT,"
            " nome_arquivo TEXT, arquivo TEXT, tamanho_bytes INTEGER, sha256 TEXT,"
            " status TEXT DEFAULT 'pendente', tentativas INTEGER DEFAULT 0, linhas_total INTEGER,"
            " linhas_com_erro INTEGER, linhas_ignoradas INTEGER, mensagem_erro TEXT,"
            " criado_em DATETIME DEFAULT CURRENT_TIMESTAMP, iniciado_em DATETIME, finalizado_em DATETIME)"
        ))
    Base.metadata.create_all(cadastro.get_bind(), tables=[ApontamentoSecagem.__table__])
    secador = cadastro.get(Secador, 1)
    secador.codigo_infinity = PROCESSO
    cadastro.commit()
    return cadastro


def importar(banco, tmp_path: Path, linhas: list[list], *, formato="csv", cabecalho=CABECALHO, antes=()):
    """Grava o arquivo, roda o parser e devolve o contexto (com erros e ignoradas)."""
    importacao = Importacao(
        tipo="infinity_csv", nome_arquivo=f"export.{formato}", tamanho_bytes=1, sha256="x" * 64
    )
    banco.add(importacao)
    banco.flush()
    caminho = tmp_path / f"export-{importacao.id}.{formato}"
    if formato == "csv":
        texto = "\n".join(";".join(str(v) for v in l) for l in [*antes, cabecalho, *linhas])
        caminho.write_text(texto, encoding="utf-8")
    else:
        livro = Workbook()
        for l in [*antes, cabecalho, *linhas]:
            livro.active.append(l)
        livro.save(caminho)
    ctx = ContextoImportacao(
        importacao_id=importacao.id, usuario_id=None, nome_arquivo=caminho.name, arquivo=caminho, db=banco
    )
    ctx.total_lido = importar_infinity(ctx)
    banco.flush()
    return ctx


def apontamentos(banco) -> list[ApontamentoSecagem]:
    return banco.query(ApontamentoSecagem).order_by(ApontamentoSecagem.inicio).all()


def test_csv_com_ponto_e_virgula_e_numeros_brasileiros(banco, tmp_path):
    ctx = importar(banco, tmp_path, [
        linha(Quantidade="1.234,5", Temperatura="58,5"),
        linha(**{"Hora Inicial": "10:00", "Hora Final": "12:30", "Batch-SB": "2"}),
    ])

    assert (ctx.total_lido, ctx.total_erros, ctx.linhas_ignoradas) == (2, 0, 0)
    primeiro, segundo = apontamentos(banco)
    assert (primeiro.secador_id, primeiro.erva_id, primeiro.data) == (1, 1, date(2026, 12, 1))
    assert (primeiro.inicio, primeiro.fim) == (datetime(2026, 12, 1, 7), datetime(2026, 12, 1, 9, 30))
    assert (primeiro.quantidade_kg, primeiro.temperatura, primeiro.duracao_min) == (
        Decimal("1234.5"), Decimal("58.5"), Decimal(150),
    )
    assert (primeiro.lote, primeiro.batch, primeiro.turno, primeiro.linha) == ("LOTE-1", "1", "Turno A", 2)
    assert segundo.batch == "2"


def test_xlsx_com_titulo_antes_do_cabecalho_e_celulas_nativas(banco, tmp_path):
    ctx = importar(banco, tmp_path, [
        linha(Data=datetime(2026, 12, 2), Hora="22:10:00", Quantidade=45, **{"Hora Inicial": "22:00", "Hora Final": "01:00", "Duração": None}),
    ], formato="xlsx", antes=[["Relatório de apontamentos"], []])

    assert ctx.total_erros == 0
    (apontamento,) = apontamentos(banco)
    # Passou da meia-noite: o fim é no dia seguinte, e a duração vem do horário
    assert apontamento.fim == datetime(2026, 12, 3, 1)
    assert apontamento.duracao_min == Decimal(180)
    assert apontamento.linha == 4


def test_cabecalho_do_formulario_de_secagem_com_nomes_longos(banco, tmp_path):
    """Layout do export real (formulário ii9A18): nomes de coluna longos e colunas extras.

    "Quantidade Alimentada" (fresco) é a quantidade; "Quantidade Envasada" (seco) não é lida.
    """
    cabecalho = [
        "Processo", "Turno", "Data", "Hora", "Funcionário", "Produto", "Produto (Descrição)",
        "Lote", "Batch-SB", "Quantidade Alimentada", "Temperatura Secador ºC",
        "Hora Início do Processo", "Hora Final do Processo", "Duração Processo Secador mn",
        "Hora da retirada Secador", "Hora do envase", "Tempo de Resfriamento (min)",
        "Quantidade Envasada", "Rendimento", "Umidade (Seca)", "Monitoramento PCC",
        "Assinatura Responsável Envase", "Comentário",
    ]
    valores = [
        PROCESSO, "Turno B", datetime(2026, 12, 2), "23:50:00", "Operador A", "SKU-0001",
        "Erva sintética A Desidratada em Processo", "LOTE-9", "C", 80, 65.5, "21:00", "23:30", 150,
        "23:35", "23:50", 15, 16, 5, 4.2, "Conforme", "Operador A", "obs fictícia",
    ]
    ctx = importar(banco, tmp_path, [valores], formato="xlsx", cabecalho=cabecalho)

    assert ctx.total_erros == 0
    (apontamento,) = apontamentos(banco)
    assert apontamento.quantidade_kg == Decimal(80)
    assert apontamento.temperatura == Decimal("65.5")
    assert (apontamento.inicio, apontamento.fim) == (datetime(2026, 12, 2, 21), datetime(2026, 12, 2, 23, 30))
    assert apontamento.duracao_min == Decimal(150)
    assert (apontamento.lote, apontamento.batch, apontamento.observacao) == ("LOTE-9", "C", "obs fictícia")


def test_duplicadas_no_arquivo_e_ja_importadas_sao_ignoradas(banco, tmp_path):
    importar(banco, tmp_path, [linha()])

    ctx = importar(banco, tmp_path, [
        linha(),  # já importada antes
        linha(**{"Hora Inicial": "10:00", "Hora Final": "12:30"}),
        linha(**{"Hora Inicial": "10:00", "Hora Final": "12:30"}),  # repetida no arquivo
    ])

    assert (ctx.total_erros, ctx.linhas_ignoradas) == (0, 2)
    assert [a.inicio.hour for a in apontamentos(banco)] == [7, 10]


def test_erros_por_linha_nao_gravam_nada(banco, tmp_path):
    ctx = importar(banco, tmp_path, [
        linha(),
        linha(Processo="SEC-99-Desconhecido"),
        linha(**{"Produto (Descrição)": "Erva que não existe"}),
        linha(Quantidade=""),
        linha(Data="31/02/2026"),
        linha(Quantidade="-5"),
    ])

    assert [(e.linha, e.coluna, e.mensagem.split(":")[0]) for e in ctx.erros] == [
        (3, "Processo", "Processo 'SEC-99-Desconhecido' não está ligado a nenhum secador"),
        (4, "Produto (Descrição)", "Produto 'Erva que não existe' não começa pelo nome de uma erva cadastrada"),
        (5, "Quantidade", "Campo obrigatório vazio"),
        (6, "Data", "Data inválida"),
        (7, None, "Quantidade e duração não podem ser negativas"),
    ]
    assert apontamentos(banco) == []


@pytest.mark.parametrize(
    ("descricao", "erva_id"),
    [
        ("Erva sintética A Desidratada", 1),
        ("ERVA SINTETICA B desidratada em processo", 2),  # sem acento, caixa misturada
        ("Erva sintética A", 1),  # só o nome
        ("ERVA-B Desidratada", 2),  # pelo código
    ],
)
def test_erva_vem_da_descricao_do_produto(banco, tmp_path, descricao, erva_id):
    ctx = importar(banco, tmp_path, [linha(**{"Produto (Descrição)": descricao})])

    assert ctx.total_erros == 0
    assert [a.erva_id for a in apontamentos(banco)] == [erva_id]


@pytest.mark.parametrize(
    "descricao",
    [
        "Erva sintética Desidratada",  # 'Erva sintética' sozinha não é nenhuma das duas
        "Erva sintética AB Desidratada",  # palavra inteira: 'A' não casa com 'AB'
        "Desidratado de Erva sintética A",  # o nome tem de abrir a descrição
    ],
)
def test_descricao_sem_erva_e_erro_da_linha(banco, tmp_path, descricao):
    ctx = importar(banco, tmp_path, [linha(**{"Produto (Descrição)": descricao})])

    assert [(e.linha, e.coluna) for e in ctx.erros] == [(2, "Produto (Descrição)")]


def test_nome_mais_longo_vence_e_hifen_vale_espaco(banco, tmp_path):
    from app.models import Erva

    banco.add(Erva(id=10, codigo="ERVA-A-PRETA", nome="Erva sintética A-preta"))
    banco.flush()
    ctx = importar(banco, tmp_path, [
        linha(**{"Produto (Descrição)": "Erva Sintética A Preta Desidratada"}),
        linha(**{"Produto (Descrição)": "Erva sintética A Desidratada", "Hora Inicial": "10:00", "Hora Final": "12:00"}),
    ])

    assert ctx.total_erros == 0
    assert [a.erva_id for a in apontamentos(banco)] == [10, 1]


def test_sem_coluna_descricao_o_arquivo_e_recusado(banco, tmp_path):
    cabecalho = [("Produto" if c == "Produto (Descrição)" else c) for c in CABECALHO]
    with pytest.raises(ErroImportacao, match=r"Faltam colunas no arquivo do Infinity: Produto \(Descrição\)$"):
        importar(banco, tmp_path, [linha()], cabecalho=cabecalho)


def test_registro_depois_da_meia_noite_a_carga_comecou_na_vespera(banco, tmp_path):
    ctx = importar(banco, tmp_path, [
        # Formulário de 02/12 às 00:49 para a carga das 21:00–23:30: era de 01/12
        linha(Data="02/12/2026", Hora="00:49:39", **{"Hora Inicial": "21:00", "Hora Final": "23:30", "Duração": ""}),
        # Começou às 23:10 de 01/12 e terminou às 01:40 de 02/12; registro às 00:01
        linha(Data="02/12/2026", Hora="00:01:24", **{"Hora Inicial": "23:10", "Hora Final": "01:40", "Duração": ""}),
    ])

    assert ctx.total_erros == 0
    primeira, segunda = apontamentos(banco)
    assert (primeira.data, primeira.inicio, primeira.fim) == (
        date(2026, 12, 1), datetime(2026, 12, 1, 21), datetime(2026, 12, 1, 23, 30),
    )
    assert (segunda.data, segunda.inicio, segunda.fim) == (
        date(2026, 12, 1), datetime(2026, 12, 1, 23, 10), datetime(2026, 12, 2, 1, 40),
    )
    assert (primeira.duracao_min, segunda.duracao_min) == (Decimal(150), Decimal(150))


@pytest.mark.parametrize(
    ("hora", "inicio"),
    [
        ("07:40:00", "07:00"),  # registro depois do início, no mesmo dia
        ("00:13:13", "00:00"),  # carga da meia-noite registrada logo depois
        ("06:30:00", "07:00"),  # preenchido um pouco antes de começar (até 1 h de folga)
        ("06:00:00", "07:00"),  # exatamente 1 h antes ainda é o mesmo dia
        ("19:00:00", "07:00"),  # exatamente 12 h depois ainda é aceito
    ],
)
def test_inicio_fica_no_dia_da_data(banco, tmp_path, hora, inicio):
    ctx = importar(banco, tmp_path, [linha(Hora=hora, **{"Hora Inicial": inicio, "Hora Final": "23:59"})])

    assert ctx.total_erros == 0
    (apontamento,) = apontamentos(banco)
    assert apontamento.data == date(2026, 12, 1)
    assert apontamento.inicio.date() == date(2026, 12, 1)


@pytest.mark.parametrize(
    ("hora", "inicio", "trecho"),
    [
        # Carga das 07:00 registrada às 19:30: mesmo dia ou a das 07:00 da véspera?
        ("19:30:00", "07:00", "o registro (01/12/2026 19:30) foi feito 12h30 depois do início às 07:00"),
        # Registro às 08:00 de uma carga das 09:10: 1h10 antes não é folga, então
        # seria da véspera, 22h50 antes do registro; não dá para ter certeza
        ("08:00:00", "09:10", "foi feito 22h50 depois do início às 09:10"),
    ],
)
def test_registro_longe_do_inicio_da_erro_pedindo_a_data_do_inicio(banco, tmp_path, hora, inicio, trecho):
    ctx = importar(banco, tmp_path, [linha(), linha(Hora=hora, **{"Hora Inicial": inicio, "Hora Final": "23:00"})])

    ((numero, coluna, mensagem),) = [(e.linha, e.coluna, e.mensagem) for e in ctx.erros]
    assert (numero, coluna) == (3, "Data Início do Processo")
    assert mensagem.startswith("Não dá para saber em que dia a carga começou")
    assert trecho in mensagem
    assert mensagem.endswith("preencha a coluna 'Data Início do Processo' nesta linha")
    assert apontamentos(banco) == []  # tudo ou nada


def test_linha_sem_hora_do_registro_da_erro(banco, tmp_path):
    ctx = importar(banco, tmp_path, [linha(Hora="")])

    assert [(e.linha, e.coluna, e.mensagem.split(":")[0]) for e in ctx.erros] == [
        (2, "Hora", "Sem a Hora do registro não dá para saber em que dia a carga começou"),
    ]


def test_arquivo_sem_hora_nem_data_do_inicio_e_recusado(banco, tmp_path):
    cabecalho = [c for c in CABECALHO if c != "Hora"]
    with pytest.raises(ErroImportacao, match="Precisamos saber em que dia cada carga começou"):
        importar(banco, tmp_path, [linha()[:-1]], cabecalho=cabecalho)


def test_data_inicio_do_processo_vale_sem_deduzir(banco, tmp_path):
    cabecalho = [*CABECALHO, "Data Início do Processo"]
    ctx = importar(banco, tmp_path, [
        # Seria erro pela dedução (registro 12h30 depois); com a data, não há dúvida
        [*linha(Hora="19:30:00", **{"Hora Inicial": "07:00", "Hora Final": "09:00"}), "30/11/2026"],
        # Sem a Hora do registro, a data do início basta
        [*linha(Hora="", **{"Hora Inicial": "21:00", "Hora Final": "01:00", "Duração": ""}), "01/12/2026"],
        # Coluna vazia na linha: volta a deduzir pelo registro
        [*linha(Data="02/12/2026", Hora="00:30:00", **{"Hora Inicial": "22:00", "Hora Final": "23:30"}), ""],
    ], cabecalho=cabecalho)

    assert ctx.total_erros == 0
    assert [(a.data, a.inicio, a.fim) for a in apontamentos(banco)] == [
        (date(2026, 11, 30), datetime(2026, 11, 30, 7), datetime(2026, 11, 30, 9)),
        (date(2026, 12, 1), datetime(2026, 12, 1, 21), datetime(2026, 12, 2, 1)),
        (date(2026, 12, 1), datetime(2026, 12, 1, 22), datetime(2026, 12, 1, 23, 30)),
    ]


def test_comentario_nao_tira_a_linha(banco, tmp_path):
    """A fazenda limpa o export antes de importar: o comentário é só observação."""
    ctx = importar(banco, tmp_path, [linha(**{"Observações": "Desconsiderar essa informação."})])

    assert (ctx.total_erros, ctx.linhas_ignoradas) == (0, 0)
    assert [a.observacao for a in apontamentos(banco)] == ["Desconsiderar essa informação."]


def test_operador_nao_e_guardado(banco, tmp_path):
    importar(banco, tmp_path, [linha(**{"Funcionário": "Nome Fictício"})])

    (apontamento,) = apontamentos(banco)
    valores = [str(getattr(apontamento, c.key)) for c in ApontamentoSecagem.__table__.columns]
    assert not any("Nome Fictício" in v for v in valores)


@pytest.mark.parametrize(
    ("cabecalho", "mensagem"),
    [
        (["Data", "Produto"], "Não encontrei o cabeçalho"),
        (["Processo", "Data", "Produto (Descrição)"], "Faltam colunas no arquivo do Infinity: Quantidade, Hora Inicial, Hora Final"),
    ],
)
def test_layout_desconhecido(banco, tmp_path, cabecalho, mensagem):
    with pytest.raises(ErroImportacao, match=mensagem):
        importar(banco, tmp_path, [["x"] * len(cabecalho)], cabecalho=cabecalho)


def test_arquivo_sem_linhas(banco, tmp_path):
    with pytest.raises(ErroImportacao, match="nenhuma linha"):
        importar(banco, tmp_path, [])


def test_secador_com_codigo_infinity_repetido_responde_409(cliente, banco):
    from tests.conftest import ADMIN_CADASTRO

    cliente.logar(ADMIN_CADASTRO)
    resposta = cliente.post(
        "/api/secadores", json={"codigo": "SEC-2", "nome": "Outro", "codigo_infinity": " sec-01-secador teste "}
    )

    assert resposta.status_code == 409
    assert "já está no secador SEC-1" in resposta.json()["detail"]


# --- Números que quebravam o banco e erros sem linha (QA A6) ---


@pytest.mark.parametrize(
    ("campos", "coluna", "mensagem"),
    [
        ({"Quantidade": "NaN"}, "Quantidade", "Número inválido"),
        ({"Quantidade": "Infinity"}, "Quantidade", "Número inválido"),
        ({"Temperatura": "-inf"}, "Temperatura", "Número inválido"),
        ({"Quantidade": "1234567890"}, "Quantidade", "Quantidade grande demais"),
        ({"Duração": "1e7"}, "Duração", "Duração grande demais"),
        ({"Temperatura": "12345"}, "Temperatura", "Temperatura grande demais"),
        ({"Hora Inicial": "25:00"}, "Hora Inicial", "Hora inválida"),
        ({"Data": "31/12/9999", "Hora": "23:30", "Hora Inicial": "23:00", "Hora Final": "01:00"}, "Data", "Data inválida"),
        ({"Data": "01/01/0001", "Hora": "00:30", "Hora Inicial": "23:00", "Hora Final": "01:00"}, "Data", "Data inválida"),
        ({"Hora": "99:00"}, "Hora", "Hora inválida"),
    ],
)
def test_valor_fora_da_coluna_vira_erro_da_linha_com_a_coluna(banco, tmp_path, campos, coluna, mensagem):
    ctx = importar(banco, tmp_path, [linha(), linha(**campos)])

    assert [(e.linha, e.coluna, e.mensagem.split(":")[0]) for e in ctx.erros] == [(3, coluna, mensagem)]
    assert apontamentos(banco) == []


def test_valores_sao_arredondados_para_a_precisao_da_coluna(banco, tmp_path):
    ctx = importar(banco, tmp_path, [linha(Quantidade="10,0004", Temperatura="60,456", Duração="150,004")])

    assert ctx.total_erros == 0
    (apontamento,) = apontamentos(banco)
    assert (apontamento.quantidade_kg, apontamento.temperatura, apontamento.duracao_min) == (
        Decimal("10.000"), Decimal("60.46"), Decimal("150.00"),
    )


def test_falha_inesperada_numa_linha_aponta_a_linha(banco, tmp_path, monkeypatch):
    from app.importacao.parsers import infinity

    original = infinity._hora

    def hora_com_bug(valor):
        if valor == "09:45":
            raise RuntimeError("bug simulado")  # nem ValueError nem ArithmeticError
        return original(valor)

    monkeypatch.setattr(infinity, "_hora", hora_com_bug)

    ctx = importar(banco, tmp_path, [linha(), linha(**{"Hora Final": "09:45"})])

    assert [(e.linha, e.mensagem) for e in ctx.erros] == [
        (3, "Não foi possível ler esta linha; confira os valores"),
    ]
