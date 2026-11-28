"""Leitura da planilha "Acompanhamento Produção de Ervas" da fazenda (.xlsx).

Cada aba de erva (ex.: "Agro - Camomila", "Pesquisa - Salsa", "Agro-Proc - Agrião")
tem um bloco "Planejado" com uma linha por SEMANA:

    Mês        | Semana | In Natura kg | In Natura kg Acc | Desid KG | ...
    01/09/2026 | W40    | 1080         | ...

- "In Natura kg" (na aba do agrião, "Volume (kg)") é o kg de erva fresca que os
  produtores preveem para a semana: é a única coluna lida. Acumulados,
  desidratado, moído e o bloco "Realizado" (à direita) são ignorados.
- "Mês" é o 1º dia do mês da semana e "Semana" é o rótulo ("W40", "W07",
  "W53/1"). A semana vira a segunda-feira da semana ISO, no ano em que ela fica
  mais perto do mês informado (a W1 marcada em dezembro é do ano seguinte).
- Quando "Semana" é um número sem "W" (ex.: as linhas de 2027 do agrião), "Mês"
  traz a data real da semana: vale a segunda-feira dessa data.
- Linha sem mês (acontece na salsa): a semana é deduzida pela linha vizinha mais
  próxima que tem mês, com aviso.
- Vazio ou 0 = nada previsto. Texto aceita o formato brasileiro ('1.234,5').

Só lê; quem decide o que criar, alterar ou remover é a sincronização.
"""

import re
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from io import BytesIO

from openpyxl import load_workbook
from openpyxl.utils import get_column_letter

from app.semanas import inicio_da_semana
from app.texto import normalizar

# Até onde procurar o cabeçalho no topo da aba
LINHAS_CABECALHO = 40
# Nomes aceitos para a coluna do kg previsto (comparados sem acento e sem caixa)
COLUNAS_KG = ("in natura kg", "in natura (kg)", "in natura", "volume (kg)", "volume kg")
# Distância máxima entre a segunda-feira da semana e o 1º dia do mês informado
DIAS_MAXIMOS_DO_MES = 45

# Precisão e teto da coluna kg_fresco (Numeric(12, 3))
KG_PRECISAO = Decimal("0.001")
KG_MAXIMO = Decimal("999999999.999")


class ErroPlanilha(Exception):
    """A aba inteira não pode ser lida (layout desconhecido). Mensagem para o usuário."""


@dataclass(frozen=True)
class ErroCelula:
    linha: int  # como o usuário vê no Excel
    coluna: str  # letra da coluna, ex.: "D"
    mensagem: str
    semana: date | None = None  # quando conhecida: erro em semana já travada vira aviso


@dataclass(frozen=True)
class SemanaLida:
    semana: date  # segunda-feira
    kg: Decimal  # > 0
    linha: int
    coluna: str


@dataclass
class AbaLida:
    aba: str
    coluna_kg: str  # cabeçalho como está na planilha
    de: date | None  # 1ª e última semana lida (inclui as com 0 kg)
    ate: date | None
    semanas: list[SemanaLida] = field(default_factory=list)
    erros: list[ErroCelula] = field(default_factory=list)
    avisos: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class _Cabecalho:
    linha: int  # índice da linha do cabeçalho
    mes: int  # índices das colunas
    semana: int
    kg: int
    nome_kg: str


@dataclass
class _Linha:
    numero: int
    numero_semana: int
    data_real: bool  # "Semana" sem "W": "Mês" é a data real da semana
    mes: date | None
    valor: object
    semana: date | None = None


def abrir(conteudo: bytes):
    try:
        return load_workbook(BytesIO(conteudo), read_only=True, data_only=True)
    except Exception as erro:  # zip inválido, xls antigo, arquivo corrompido…
        raise ErroPlanilha(
            "Não foi possível abrir o arquivo. Envie a planilha em .xlsx (Excel)."
        ) from erro


def listar_abas(conteudo: bytes) -> list[str]:
    """Só as abas visíveis: as ocultas são rascunhos e anos antigos."""
    livro = abrir(conteudo)
    try:
        return [aba.title for aba in livro.worksheets if aba.sheet_state == "visible"]
    finally:
        livro.close()


def primeira_aba_de_erva(conteudo: bytes) -> str | None:
    """A primeira aba visível no layout de acompanhamento (para abrir a prévia)."""
    livro = abrir(conteudo)
    try:
        for aba in livro.worksheets:
            if aba.sheet_state != "visible":
                continue
            linhas = list(aba.iter_rows(max_row=LINHAS_CABECALHO, values_only=True))
            if _localizar_cabecalho(linhas) is not None:
                return aba.title
        return None
    finally:
        livro.close()


def _localizar_cabecalho(linhas: list) -> _Cabecalho | None:
    """A linha com "Semana" e, à direita dela, a coluna do kg in natura (antes de outro "Mês")."""
    for i, linha in enumerate(linhas[:LINHAS_CABECALHO]):
        nomes = [normalizar(v) if v is not None else "" for v in linha]
        if "semana" not in nomes:
            continue
        j = nomes.index("semana")  # o 1º bloco (Planejado) fica à esquerda
        mes = next((m for m in range(j - 1, -1, -1) if nomes[m] == "mes"), None)
        for k in range(j + 1, len(nomes)):
            if nomes[k] == "mes":
                break  # começou o bloco "Realizado"
            if nomes[k] in COLUNAS_KG and mes is not None:
                return _Cabecalho(i, mes, j, k, str(linha[k]).strip())
    return None


def _data(valor: object) -> date | None:
    if isinstance(valor, datetime):
        return valor.date()
    if isinstance(valor, date):
        return valor
    if isinstance(valor, str):
        for formato in ("%d/%m/%Y", "%d/%m/%y", "%Y-%m-%d"):
            try:
                return datetime.strptime(valor.strip(), formato).date()
            except ValueError:
                continue
    return None


def _numero_semana(valor: object) -> tuple[int, bool] | None:
    """('W40' → 40, False), ('W53/1' → 53, False), (2 → 2, True). None = não é semana."""
    if isinstance(valor, bool):
        return None
    if isinstance(valor, (int, float)) and float(valor).is_integer():
        numero, data_real = int(valor), True
    elif isinstance(valor, str):
        achado = re.fullmatch(r"\s*[wW]\s*(\d{1,2})(\s*/\s*\d{1,2})?\s*", valor)
        if achado:
            numero, data_real = int(achado.group(1)), False
        elif valor.strip().isdigit():
            numero, data_real = int(valor.strip()), True
        else:
            return None
    else:
        return None
    return (numero, data_real) if 1 <= numero <= 53 else None


def _kg(valor: object) -> Decimal:
    """Número da célula. Texto aceita o formato brasileiro ('1.234,5')."""
    if isinstance(valor, bool):
        raise ValueError
    if isinstance(valor, (int, float)):
        numero = Decimal(str(valor))
    else:
        texto = str(valor).strip().replace(" ", "")
        if "," in texto:
            texto = texto.replace(".", "").replace(",", ".")
        try:
            numero = Decimal(texto)
        except InvalidOperation as erro:  # '#REF!', 'abc'…
            raise ValueError from erro
    if not numero.is_finite():  # 'NaN', 'Infinity', float('inf')
        raise ValueError
    return numero


def _segunda_mais_perto(numero: int, referencia: date) -> date | None:
    """Segunda-feira da semana ISO `numero` no ano que fica mais perto de `referencia`."""
    candidatas = []
    for ano in (referencia.year - 1, referencia.year, referencia.year + 1):
        try:
            candidatas.append(date.fromisocalendar(ano, numero, 1))
        except ValueError:  # W53 em ano que só tem 52 semanas
            continue
    return min(candidatas, key=lambda d: abs((d - referencia).days), default=None)


def ler_aba(conteudo: bytes, aba: str) -> AbaLida:
    livro = abrir(conteudo)
    try:
        if aba not in livro.sheetnames:
            raise ErroPlanilha(f"A aba {aba!r} não existe no arquivo")
        linhas = list(livro[aba].iter_rows(values_only=True))
    finally:
        livro.close()

    cabecalho = _localizar_cabecalho(linhas)
    if cabecalho is None:
        raise ErroPlanilha(
            f"A aba {aba!r} não está no formato do acompanhamento: não encontrei as colunas "
            "'Mês', 'Semana' e 'In Natura kg' (ou 'Volume (kg)')"
        )
    col_semana = get_column_letter(cabecalho.semana + 1)
    col_mes = get_column_letter(cabecalho.mes + 1)
    col_kg = get_column_letter(cabecalho.kg + 1)
    resultado = AbaLida(aba=aba, coluna_kg=cabecalho.nome_kg, de=None, ate=None)

    def celula(linha: tuple, j: int):
        return linha[j] if j < len(linha) else None

    # 1ª passada: o que cada linha diz (semana, mês e valor)
    lidas: list[_Linha] = []
    for i in range(cabecalho.linha + 1, len(linhas)):
        linha = linhas[i]
        numero = i + 1  # como no Excel
        rotulo, valor = celula(linha, cabecalho.semana), celula(linha, cabecalho.kg)
        tem_valor = valor not in (None, "", 0)
        if rotulo in (None, ""):
            if tem_valor:
                resultado.erros.append(ErroCelula(numero, col_semana, "Linha com kg, mas sem semana"))
            continue
        semana = _numero_semana(rotulo)
        if semana is None:
            if tem_valor:
                resultado.erros.append(ErroCelula(numero, col_semana, f"Semana inválida: {rotulo!r}"))
            continue  # texto solto abaixo da tabela (ex.: "TOTAL", anotações)
        mes = _data(celula(linha, cabecalho.mes))
        if semana[1] and mes is None:
            resultado.erros.append(ErroCelula(
                numero, col_mes, f"Semana {rotulo!r} sem 'W' precisa da data da semana em 'Mês'"
            ))
            continue
        lidas.append(_Linha(numero, semana[0], semana[1], mes, valor))

    # 2ª passada: a segunda-feira de cada linha com mês ou data real
    for lida in lidas:
        if lida.data_real:
            lida.semana = inicio_da_semana(lida.mes)
        elif lida.mes is not None:
            segunda = _segunda_mais_perto(lida.numero_semana, lida.mes)
            if segunda is None or abs((segunda - lida.mes).days) > DIAS_MAXIMOS_DO_MES:
                resultado.erros.append(ErroCelula(
                    lida.numero, col_semana,
                    f"Semana W{lida.numero_semana} não combina com o mês {lida.mes:%m/%Y}",
                ))
                lida.numero_semana = 0  # marca como inválida
            else:
                lida.semana = segunda

    # 3ª passada: linha sem mês herda o ano da vizinha mais próxima que tem semana
    com_semana = [k for k, lida in enumerate(lidas) if lida.semana is not None]
    for k, lida in enumerate(lidas):
        if lida.semana is not None or lida.numero_semana == 0:
            continue
        if not com_semana:
            resultado.erros.append(ErroCelula(lida.numero, col_mes, "Linha sem mês e sem vizinha com mês"))
            continue
        vizinha = lidas[min(com_semana, key=lambda v: (abs(v - k), v))]
        lida.semana = _segunda_mais_perto(lida.numero_semana, vizinha.semana)
        if lida.semana is None:
            resultado.erros.append(ErroCelula(lida.numero, col_semana, f"Semana W{lida.numero_semana} inválida"))
        elif lida.valor not in (None, "", 0):
            resultado.avisos.append(
                f"Linha {lida.numero}: sem mês; semana W{lida.numero_semana} entendida como "
                f"{lida.semana:%d/%m/%Y} pela linha {vizinha.numero}"
            )

    # 4ª passada: ordem, duplicidade e kg
    anterior: _Linha | None = None
    for lida in lidas:
        if lida.semana is None:
            continue
        if anterior is not None and lida.semana <= anterior.semana:
            mensagem = (
                f"Semana {lida.semana:%d/%m/%Y} repetida (já aparece na linha {anterior.numero})"
                if lida.semana == anterior.semana
                else f"Semana {lida.semana:%d/%m/%Y} fora da ordem (depois da linha {anterior.numero}, "
                f"de {anterior.semana:%d/%m/%Y}); confira semana e mês"
            )
            resultado.erros.append(ErroCelula(lida.numero, col_semana, mensagem, lida.semana))
            continue
        anterior = lida
        resultado.de = lida.semana if resultado.de is None else resultado.de
        resultado.ate = lida.semana
        if lida.valor in (None, ""):
            continue
        try:
            kg = _kg(lida.valor)
        except ValueError:
            resultado.erros.append(ErroCelula(
                lida.numero, col_kg, f"Valor não numérico: {lida.valor!r}", lida.semana
            ))
            continue
        if kg < 0:
            resultado.erros.append(ErroCelula(lida.numero, col_kg, f"Quantidade negativa: {kg}", lida.semana))
            continue
        if kg == 0:
            continue  # zero = nada previsto
        arredondado = kg.quantize(KG_PRECISAO)  # faixa conferida depois de arredondar
        if arredondado == 0:
            resultado.erros.append(ErroCelula(
                lida.numero, col_kg, f"Quantidade menor que 0,001 kg: {lida.valor!r}", lida.semana
            ))
        elif arredondado > KG_MAXIMO:
            resultado.erros.append(ErroCelula(
                lida.numero, col_kg, f"Quantidade grande demais: {lida.valor!r}", lida.semana
            ))
        else:
            resultado.semanas.append(SemanaLida(lida.semana, arredondado, lida.numero, col_kg))

    resultado.erros.sort(key=lambda e: (e.linha, len(e.coluna), e.coluna))  # ordem do Excel
    return resultado


def sugerir_origem(aba: str) -> str | None:
    """Origem pelo nome da aba: 'Pesquisa' = P&D, 'Agro' = Fazenda Própria.

    Aba que mistura Fazenda e Procompete (ex.: "Agro-Proc") fica sem sugestão.
    Devolve o valor do enum `Origem` (texto) para não importar models aqui.
    """
    nome = normalizar(aba)
    if "proc" in nome and "agro" in nome:
        return None
    if nome.startswith("pesquisa"):
        return "pd"
    if "procompet" in nome:
        return "procompete"
    if nome.startswith("agro"):
        return "fazenda_propria"
    return None
