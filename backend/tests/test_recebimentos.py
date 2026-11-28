"""Recebimentos (entregas diárias), efeito na simulação e cronograma semanal.

Usa as fixtures de tests/conftest.py (SQLite em memória, números sintéticos).
"Hoje" fica fixo no sábado 05/12/2026: a semana de 30/11 já passou da sexta
(prazo de entrega, app/semanas.py) e a de 07/12 ainda está aberta.
"""

from datetime import date
from decimal import Decimal

import pytest

from app import calendario
from tests.conftest import CONSULTA, FONTE_A, GESTOR, PCP, TODOS_OS_DIAS, demanda, lote

HOJE = date(2026, 12, 5)
SEMANA = date(2026, 11, 30)  # semana da previsão #1 (prazo de entrega: sexta 04/12)


@pytest.fixture(autouse=True)
def hoje_fixo(monkeypatch):
    monkeypatch.setattr(calendario, "hoje", lambda: HOJE)


@pytest.fixture
def previsto(cadastro):
    """Previsão #1: 800 kg da erva A, Procompete, semana de 30/11."""
    lote(cadastro, semana=SEMANA)
    return cadastro


def receber(cliente, **campos):
    cliente.logar(PCP)
    corpo = {"previsao_id": 1, "data_recebimento": "2026-12-02", "kg_fresco": "500", **campos}
    return cliente.post("/api/recebimentos", json=corpo)


# --- Recebimentos ---


def test_recebimento_exige_permissao(cliente, previsto):
    cliente.logar(FONTE_A)
    assert cliente.get("/api/recebimentos").status_code == 403
    cliente.logar(CONSULTA)
    assert cliente.get("/api/recebimentos").status_code == 200
    corpo = {"previsao_id": 1, "data_recebimento": "2026-12-02", "kg_fresco": "500"}
    assert cliente.post("/api/recebimentos", json=corpo).status_code == 403


def test_recebimento_copia_erva_e_origem_da_previsao(cliente, previsto):
    resposta = receber(cliente)

    assert resposta.status_code == 201
    corpo = resposta.json()
    assert corpo["previsao_id"] == 1
    assert corpo["erva"]["codigo"] == "ERVA-A"
    assert corpo["origem"] == "procompete"
    assert corpo["registrado_por"]["id"] == PCP


def test_chegada_nao_prevista_exige_erva_e_origem(cliente, previsto):
    sem_origem = {"previsao_id": None, "erva_id": 1}
    assert receber(cliente, **sem_origem).status_code == 422
    completa = {"previsao_id": None, "erva_id": 1, "origem": "pd"}
    assert receber(cliente, **completa).status_code == 201


@pytest.mark.parametrize(
    "campos",
    [
        {"erva_id": 2},  # com previsão, erva vem dela
        {"data_recebimento": "2026-12-06"},  # amanhã
        {"previsao_id": 99},
        {"kg_fresco": "0"},
        {"previsao_id": None, "erva_id": 3, "origem": "pd"},  # erva inativa
    ],
)
def test_recebimento_rejeita_valores_invalidos(cliente, previsto, campos):
    assert receber(cliente, **campos).status_code == 422


def test_entrega_fora_da_semana_da_previsao_e_recusada(cliente, previsto):
    # Entrega na sexta 27/11 (semana anterior) não pode ficar na previsão da semana de 30/11
    resposta = receber(cliente, data_recebimento="2026-11-27")
    assert resposta.status_code == 422
    assert "chegada não prevista" in resposta.json()["detail"]


def test_corrige_recebimento_mas_nao_para_o_futuro_nem_para_outra_semana(cliente, previsto):
    recebimento_id = receber(cliente).json()["id"]
    url = f"/api/recebimentos/{recebimento_id}"

    resposta = cliente.patch(url, json={"kg_fresco": "480"})
    assert float(resposta.json()["kg_fresco"]) == 480
    assert cliente.patch(url, json={"data_recebimento": "2026-12-04"}).status_code == 200

    assert cliente.patch(url, json={"data_recebimento": "2026-12-31"}).status_code == 422
    assert cliente.patch(url, json={"data_recebimento": "2026-11-29"}).status_code == 422


def test_previsao_recebida_nao_pode_ser_removida(cliente, previsto):
    receber(cliente)
    cliente.logar(PCP)
    assert cliente.get("/api/previsoes").json()[0]["recebida"] is True
    assert cliente.delete("/api/previsoes/1").status_code == 409


# --- Efeito na simulação ---


def simular(cliente, inicio="2026-12-01", fim="2026-12-07"):
    cliente.logar(PCP)
    return cliente.post("/api/simulacoes", json={
        "inicio": inicio, "fim": fim, "dias_operacao": TODOS_OS_DIAS,
    }).json()


def test_simulacao_usa_o_recebido_no_lugar_do_previsto(cliente, previsto):
    receber(cliente, data_recebimento="2026-12-02", kg_fresco="500")

    alocacoes = simular(cliente)["alocacoes"]

    # Passada a sexta, o saldo da previsão (300 kg) não é mais esperado: é desvio
    assert {a["lote_id"] for a in alocacoes} == {"R1"}
    assert sum(a["kg_fresco"] for a in alocacoes) == pytest.approx(500)
    assert min(a["dia"] for a in alocacoes) == "2026-12-02"


def test_saldo_da_previsao_continua_esperado_na_sexta(cliente, previsto, monkeypatch):
    receber(cliente, data_recebimento="2026-12-01", kg_fresco="300")
    monkeypatch.setattr(calendario, "hoje", lambda: date(2026, 12, 2))  # quarta-feira

    resultado = simular(cliente)
    por_lote = {}
    for a in resultado["alocacoes"]:
        por_lote.setdefault(a["lote_id"], []).append(a)

    assert sum(a["kg_fresco"] for a in por_lote["R1"]) == pytest.approx(300)
    # O que falta da semana (800 − 300) entra na sexta, prazo de entrega
    assert sum(a["kg_fresco"] for a in por_lote["1"]) == pytest.approx(500)
    assert min(a["dia"] for a in por_lote["1"]) == "2026-12-04"
    assert any("sexta-feira" in aviso for aviso in resultado["avisos"])


def test_entrega_parcial_e_chegada_nao_prevista_entram_na_simulacao(cliente, previsto):
    receber(cliente, data_recebimento="2026-12-01", kg_fresco="300")
    receber(cliente, data_recebimento="2026-12-03", kg_fresco="200")
    receber(cliente, previsao_id=None, erva_id=1, origem="pd", kg_fresco="100")

    alocacoes = simular(cliente)["alocacoes"]

    assert {a["lote_id"] for a in alocacoes} == {"R1", "R2", "R3"}
    assert sum(a["kg_fresco"] for a in alocacoes) == pytest.approx(600)


def test_previsao_sem_recebimento_entra_na_sexta_ate_o_prazo(cliente, previsto, monkeypatch):
    monkeypatch.setattr(calendario, "hoje", lambda: date(2026, 11, 28))  # semana ainda aberta
    alocacoes = simular(cliente)["alocacoes"]
    assert {a["lote_id"] for a in alocacoes} == {"1"}
    assert min(a["dia"] for a in alocacoes) == "2026-12-04"

    # Depois da sexta, sem entrega, a previsão sai da oferta
    monkeypatch.setattr(calendario, "hoje", lambda: HOJE)
    assert simular(cliente)["alocacoes"] == []


def test_aviso_quando_a_erva_espera_menos_que_a_janela_de_entrega(cliente, previsto, monkeypatch):
    monkeypatch.setattr(calendario, "hoje", lambda: date(2026, 11, 28))
    avisos = simular(cliente)["avisos"]  # a erva A espera 3 dias (< segunda a sexta)
    assert any("ERVA-A" in aviso and "janela" in aviso for aviso in avisos)


# --- Cronograma ---


def cronograma(cliente, usuario=PCP, de="2026-12-01", ate="2026-12-13"):
    cliente.logar(usuario)
    return cliente.get("/api/cronograma", params={"de": de, "ate": ate})


def test_cronograma_mostra_situacao_e_desvio_por_semana(cliente, cadastro):
    lote(cadastro, semana=SEMANA, kg_fresco=Decimal(800))  # 1: veio menos
    lote(cadastro, semana=SEMANA, kg_fresco=Decimal(400))  # 2: cumprida em duas entregas
    lote(cadastro, semana=SEMANA, kg_fresco=Decimal(300))  # 3: nada chegou até a sexta
    lote(cadastro, semana=date(2026, 12, 7), kg_fresco=Decimal(200))  # 4: semana aberta
    receber(cliente, previsao_id=1, data_recebimento="2026-12-01", kg_fresco="500")
    receber(cliente, previsao_id=2, data_recebimento="2026-12-01", kg_fresco="150")
    receber(cliente, previsao_id=2, data_recebimento="2026-12-04", kg_fresco="250")
    receber(cliente, previsao_id=None, erva_id=1, origem="pd", kg_fresco="100")

    chegadas = cronograma(cliente).json()["chegadas"]

    resumo = [(c["previsao_id"], c["situacao"]) for c in chegadas]
    assert resumo == [
        (1, "fora_da_previsao"), (2, "cumprida"), (3, "fora_da_previsao"), (4, "aberta"),
        (None, "nao_prevista"),
    ]
    assert (float(chegadas[0]["desvio_kg"]), chegadas[0]["desvio_pct"]) == (-300, -37.5)
    assert float(chegadas[1]["desvio_kg"]) == 0
    assert len(chegadas[1]["recebimentos"]) == 2
    assert float(chegadas[2]["desvio_kg"]) == -300
    assert chegadas[3]["desvio_kg"] is None  # semana aberta, nada chegou
    assert (chegadas[0]["semana"], chegadas[0]["prazo_entrega"]) == ("2026-11-30", "2026-12-04")
    assert float(chegadas[4]["kg_recebido"]) == 100


def test_cronograma_semana_em_andamento_e_entrega_acima_do_previsto(cliente, cadastro, monkeypatch):
    monkeypatch.setattr(calendario, "hoje", lambda: date(2026, 12, 2))  # quarta
    lote(cadastro, semana=SEMANA, kg_fresco=Decimal(800))
    lote(cadastro, semana=SEMANA, kg_fresco=Decimal(100))
    receber(cliente, previsao_id=1, data_recebimento="2026-12-01", kg_fresco="300")
    receber(cliente, previsao_id=2, data_recebimento="2026-12-01", kg_fresco="120")

    chegadas = cronograma(cliente).json()["chegadas"]

    # Antes da sexta, faltar ainda não é desvio; passar do previsto já é
    assert [(c["previsao_id"], c["situacao"]) for c in chegadas] == [
        (1, "em_andamento"), (2, "fora_da_previsao"),
    ]
    assert float(chegadas[1]["desvio_kg"]) == 20


def test_cronograma_marca_previsao_ajustada_depois_de_travar(cliente, previsto):
    cliente.logar(PCP)
    cliente.patch("/api/previsoes/1", json={"kg_fresco": "600", "motivo": "produtor avisou na segunda"})
    (chegada,) = cronograma(cliente).json()["chegadas"]
    assert chegada["ajustada"] is True
    assert float(chegada["kg_previsto"]) == 600


def test_cronograma_inclui_previsao_antiga_recebida_no_periodo(cliente, cadastro):
    lote(cadastro, semana=SEMANA)
    receber(cliente, previsao_id=1, data_recebimento="2026-12-02")

    chegadas = cronograma(cliente, de="2026-12-02", ate="2026-12-02").json()["chegadas"]

    assert [c["previsao_id"] for c in chegadas] == [1]
    assert chegadas[0]["semana"] == "2026-11-30"


def test_cronograma_mostra_linha_do_tempo_e_so_alocacoes_vigentes(cliente, previsto, monkeypatch):
    monkeypatch.setattr(calendario, "hoje", lambda: date(2026, 11, 28))  # previsão ainda esperada
    demanda(previsto)
    corpo = {"inicio": "2026-12-01", "fim": "2026-12-07", "dias_operacao": TODOS_OS_DIAS}
    cliente.logar(PCP)
    v1 = cliente.post("/api/planos", json=corpo).json()["id"]
    v2 = cliente.post("/api/planos", json=corpo).json()["id"]
    cliente.post("/api/planos", json=corpo)  # v3 fica rascunho
    cliente.logar(GESTOR)
    cliente.post(f"/api/planos/{v1}/aprovar")
    cliente.post(f"/api/planos/{v2}/aprovar")

    resposta = cronograma(cliente, usuario=CONSULTA).json()

    assert [(p["versao"], p["status"]) for p in resposta["planos"]] == [
        (1, "substituido"), (2, "aprovado"),
    ]
    assert resposta["alocacoes"]
    assert {a["versao"] for a in resposta["alocacoes"]} == {2}
    assert resposta["hoje"] == "2026-11-28"


def test_cronograma_exige_permissao_e_periodo_valido(cliente, cadastro):
    assert cronograma(cliente, usuario=FONTE_A).status_code == 403
    assert cronograma(cliente, de="2026-12-07", ate="2026-12-01").status_code == 422
    assert cronograma(cliente, de="2026-01-01", ate="2027-12-31").status_code == 422
