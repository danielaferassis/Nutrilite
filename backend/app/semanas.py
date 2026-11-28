"""Regras da previsão semanal de erva fresca (validadas com o cliente em 28/11/2026).

- O produtor promete kg para uma **semana** (segunda a domingo), sem dia certo.
- A previsão pode mudar até o domingo anterior. A partir da segunda-feira da
  semana ela fica **travada**: só o PCP ajusta o kg, com motivo registrado.
- A entrega real é **diária** (recebimento) e conta para a semana em que acontece.
- O produtor precisa entregar até a **sexta-feira** (`DIA_LIMITE_ENTREGA`). Na
  simulação, o que ainda não chegou entra na sexta: é o pior caso para os prazos
  e mostra o pico real quando todos entregam no limite. Depois da sexta, o saldo
  não é mais esperado e vira desvio da previsão.
- Qualquer diferença entre recebido e previsto é desvio (mostrado em kg e %).
"""

from datetime import date, timedelta

# date.weekday(): 0 = segunda … 4 = sexta. Regra fixa, combinada com o cliente.
DIA_LIMITE_ENTREGA = 4
NOME_DIA_LIMITE = "sexta-feira"


def inicio_da_semana(dia: date) -> date:
    """Segunda-feira da semana de `dia`."""
    return dia - timedelta(days=dia.weekday())


def fim_da_semana(semana: date) -> date:
    """Domingo da semana que começa em `semana`."""
    return semana + timedelta(days=6)


def prazo_entrega(semana: date) -> date:
    """Último dia em que o produtor pode entregar a previsão da semana (sexta)."""
    return semana + timedelta(days=DIA_LIMITE_ENTREGA)


def travada(semana: date, hoje: date) -> bool:
    """A semana já começou: a previsão não muda mais (só ajuste do PCP com motivo)."""
    return semana <= hoje


def rotulo(semana: date) -> str:
    """'30/11 a 06/12/2026' para mensagens."""
    return f"{semana:%d/%m} a {fim_da_semana(semana):%d/%m/%Y}"


def situacao(semana: date, previsto, recebido, hoje: date) -> str:
    """Situação da previsão da semana, vista no dia `hoje`.

    - aberta: a semana ainda não começou (a previsão pode mudar);
    - em_andamento: semana começou e o prazo de entrega não passou;
    - cumprida: recebido = previsto;
    - fora_da_previsao: recebeu mais que o previsto (a qualquer momento) ou,
      passada a sexta, recebido ≠ previsto.
    """
    if recebido > previsto:
        return "fora_da_previsao"
    if not travada(semana, hoje):
        return "aberta"
    if recebido == previsto:
        return "cumprida"
    if hoje > prazo_entrega(semana):
        return "fora_da_previsao"
    return "em_andamento"
