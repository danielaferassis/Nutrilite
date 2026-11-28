"""Leitura da planilha "Acompanhamento Produção de Ervas" da fazenda (.xlsx).

Cada aba de erva tem uma linha por SEMANA e, nela, as colunas que o PCP/produtor
preenche estão em AMARELO, com a nota "PREENCHER ESTA COLUNA" / "PREENCHER
COLUNA EM AMARELO". Só elas são lidas:

    aba                    coluna(s) amarela(s)                         origem
    Agro - Camomila        "In Natura kg"                               pelo nome da aba
    Pesquisa - Picão/Salsa "In Natura kg"                               pelo nome da aba
    Agro-Proc - Agrião     "Volume Fazenda" e "Volume ProCompet"        pelo cabeçalho

- Cada coluna amarela é uma série: uma previsão por semana. "Volume Fazenda" é
  Fazenda Própria e "Volume ProCompet" é Procompete; nas outras, a origem vem do
  nome da aba (ou da escolha do usuário).
- Acumulados, desidratado, moído e colunas que não estão em amarelo são ignorados
  (ex.: o "Volume (kg)" do bloco Planejado do agrião, que é o plano antigo).
- Cada coluna usa o "Mês" e a "Semana" do PRÓPRIO bloco (os mais próximos à esquerda).
- Data da semana:
  - "Mês" com data real (fora do dia 1; ou qualquer data num bloco em que a maioria
    não cai no dia 1; ou "Semana" sem "W"): vale a segunda-feira dessa data. É o caso
    do bloco do agrião, cuja coluna "Semana" está deslocada uma semana em relação à
    ISO: a data real é que vale, o rótulo não;
  - "Mês" como marcador (dia 1, num bloco de marcadores) e "Semana" com rótulo
    ("W40", "W07", "W53/1"): vale a segunda-feira da semana ISO, no ano em que ela fica
    mais perto do mês (a W1 marcada em dezembro é do ano seguinte);
  - linha sem mês (acontece na salsa): deduzida pela vizinha mais próxima, com aviso.
- Sem nenhuma coluna amarela (a formatação mudou), lê a 1ª coluna "In Natura kg" /
  "Volume (kg)" e avisa.
- Vazio, "-" ou 0 = nada previsto. Texto aceita o formato brasileiro ('1.234,5').

Só lê; quem decide o que criar, alterar ou remover é a sincronização.
"""

import re
from collections import Counter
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
# Cabeçalhos de coluna de kg in natura (comparados sem acento e sem caixa) e a
# origem que cada um já define (None = vem do nome da aba ou do usuário)
COLUNAS_KG: dict[str, str | None] = {
    "in natura kg": None,
    "in natura (kg)": None,
    "in natura": None,
    "volume (kg)": None,
    "volume kg": None,
    "volume fazenda": "fazenda_propria",
    "volume procompet": "procompete",
    "volume procompete": "procompete",
}
# Coluna "a preencher": ao menos tantas células amarelas abaixo do cabeçalho
MINIMO_CELULAS_AMARELAS = 3
# Distância máxima entre a segunda-feira da semana e o 1º dia do mês informado
DIAS_MAXIMOS_DO_MES = 45

# Célula que a planilha usa para "nada" (ex.: "-" no ProCompet das semanas sem entrega)
VAZIOS = (None, "", "-", "–", "—")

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
class SerieLida:
    """Uma coluna amarela: a previsão semanal de uma origem."""

    coluna: str  # letra, ex.: "P"
    cabecalho: str  # como está na planilha, ex.: "Volume Fazenda"
    origem: str | None  # valor do enum Origem pelo cabeçalho; None = pelo nome da aba/usuário
    de: date | None = None  # 1ª e última semana da série (inclui as com 0 kg)
    ate: date | None = None
    semanas: list[SemanaLida] = field(default_factory=list)


@dataclass
class AbaLida:
    aba: str
    series: list[SerieLida] = field(default_factory=list)
    erros: list[ErroCelula] = field(default_factory=list)
    avisos: list[str] = field(default_factory=list)

    @property
    def de(self) -> date | None:
        datas = [s.de for s in self.series if s.de]
        return min(datas) if datas else None

    @property
    def ate(self) -> date | None:
        datas = [s.ate for s in self.series if s.ate]
        return max(datas) if datas else None


@dataclass(frozen=True)
class _Coluna:
    kg: int  # índices das colunas
    semana: int
    mes: int
    cabecalho: str
    origem: str | None


@dataclass
class _Linha:
    numero: int
    numero_semana: int
    exige_data: bool  # "Semana" sem "W": precisa da data real em "Mês"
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


def _amarela(celula) -> bool:
    """Fundo amarelo ("preencher"): R e G no máximo, azul baixo (ex.: FFFFFFCC, FFFFFF00)."""
    preenchimento = getattr(celula, "fill", None)
    if preenchimento is None or preenchimento.fill_type != "solid":
        return False
    cor = preenchimento.fgColor
    if cor is None or cor.type != "rgb" or not isinstance(cor.rgb, str) or len(cor.rgb) != 8:
        return False
    return cor.rgb[2:6].upper() == "FFFF" and int(cor.rgb[6:8], 16) <= 0xCC


def _ler_folha(folha) -> tuple[list[list], list[list[bool]]]:
    """Valores e "é amarela?" de cada célula."""
    valores, amarelas = [], []
    for linha in folha.iter_rows():
        valores.append([getattr(c, "value", None) for c in linha])
        amarelas.append([_amarela(c) for c in linha])
    return valores, amarelas


def _colunas_de_kg(valores: list[list], amarelas: list[list[bool]] | None) -> tuple[int, list[_Coluna], bool] | None:
    """(linha do cabeçalho, colunas a ler, usou o plano B sem amarelo) ou None."""
    for i, linha in enumerate(valores[:LINHAS_CABECALHO]):
        nomes = [normalizar(v) if v is not None else "" for v in linha]
        if "semana" not in nomes:
            continue

        def bloco(k: int) -> tuple[int, int] | None:
            semana = next((j for j in range(k - 1, -1, -1) if nomes[j] == "semana"), None)
            if semana is None:
                return None
            mes = next((m for m in range(semana - 1, -1, -1) if nomes[m] == "mes"), None)
            return None if mes is None else (semana, mes)

        candidatas = [k for k, nome in enumerate(nomes) if nome in COLUNAS_KG and bloco(k)]
        if not candidatas:
            return None

        def n_amarelas(k: int) -> int:
            if amarelas is None:
                return 0
            return sum(1 for linha_a in amarelas[i + 1:] if k < len(linha_a) and linha_a[k])

        escolhidas = [k for k in candidatas if n_amarelas(k) >= MINIMO_CELULAS_AMARELAS]
        plano_b = not escolhidas
        if plano_b:  # sem amarelo: a 1ª coluna de kg sem origem fixa (o bloco Planejado)
            sem_origem = [k for k in candidatas if COLUNAS_KG[nomes[k]] is None]
            escolhidas = sem_origem[:1] or candidatas[:1]
        colunas = []
        for k in escolhidas:
            semana, mes = bloco(k)
            colunas.append(_Coluna(k, semana, mes, str(linha[k]).strip(), COLUNAS_KG[nomes[k]]))
        return i, colunas, plano_b
    return None


def primeira_aba_de_erva(conteudo: bytes) -> str | None:
    """A primeira aba visível no layout de acompanhamento (para abrir a prévia)."""
    livro = abrir(conteudo)
    try:
        for aba in livro.worksheets:
            if aba.sheet_state != "visible":
                continue
            linhas = list(aba.iter_rows(max_row=LINHAS_CABECALHO, values_only=True))
            if _colunas_de_kg([list(l) for l in linhas], None) is not None:
                return aba.title
        return None
    finally:
        livro.close()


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
    """('W40' → 40, False), ('W53/1' → 53, False), (2 → 2, True). None = não é semana.

    O segundo valor diz se o rótulo é um número sem "W" (precisa da data real em "Mês").
    """
    if isinstance(valor, bool):
        return None
    if isinstance(valor, (int, float)) and float(valor).is_integer():
        numero, sem_w = int(valor), True
    elif isinstance(valor, str):
        achado = re.fullmatch(r"\s*[wW]\s*(\d{1,2})(\s*/\s*\d{1,2})?\s*", valor)
        if achado:
            numero, sem_w = int(achado.group(1)), False
        elif valor.strip().isdigit():
            numero, sem_w = int(valor.strip()), True
        else:
            return None
    else:
        return None
    return (numero, sem_w) if 1 <= numero <= 53 else None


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
        valores, amarelas = _ler_folha(livro[aba])
    finally:
        livro.close()

    achado = _colunas_de_kg(valores, amarelas)
    if achado is None:
        raise ErroPlanilha(
            f"A aba {aba!r} não está no formato do acompanhamento: não encontrei as colunas "
            "'Mês', 'Semana' e a coluna de kg in natura ('In Natura kg', 'Volume Fazenda'…)"
        )
    cabecalho, colunas, plano_b = achado
    resultado = AbaLida(aba=aba)
    if plano_b:
        resultado.avisos.append(
            f"Nenhuma coluna em amarelo (\"PREENCHER\") nesta aba: lendo \"{colunas[0].cabecalho}\" "
            f"(coluna {get_column_letter(colunas[0].kg + 1)}). Confira se é a coluna que os produtores preenchem."
        )
    for coluna in colunas:
        resultado.series.append(_ler_serie(valores, cabecalho, coluna, resultado))
    resultado.erros.sort(key=lambda e: (e.linha, len(e.coluna), e.coluna))  # ordem do Excel
    return resultado


def _ler_serie(valores: list[list], cabecalho: int, coluna: _Coluna, resultado: AbaLida) -> SerieLida:
    col_semana = get_column_letter(coluna.semana + 1)
    col_mes = get_column_letter(coluna.mes + 1)
    col_kg = get_column_letter(coluna.kg + 1)
    serie = SerieLida(coluna=col_kg, cabecalho=coluna.cabecalho, origem=coluna.origem)

    def celula(linha: list, j: int):
        return linha[j] if j < len(linha) else None

    def avisar(texto: str) -> None:  # duas colunas do mesmo bloco dariam o mesmo aviso
        if texto not in resultado.avisos:
            resultado.avisos.append(texto)

    # 1ª passada: o que cada linha diz (semana, mês e valor)
    lidas: list[_Linha] = []
    for i in range(cabecalho + 1, len(valores)):
        linha = valores[i]
        numero = i + 1  # como no Excel
        rotulo, valor = celula(linha, coluna.semana), celula(linha, coluna.kg)
        if isinstance(valor, str) and valor.strip() in VAZIOS:
            valor = None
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
        mes = _data(celula(linha, coluna.mes))
        if semana[1] and mes is None:
            resultado.erros.append(ErroCelula(
                numero, col_mes, f"Semana {rotulo!r} sem 'W' precisa da data da semana em 'Mês'"
            ))
            continue
        lidas.append(_Linha(numero, semana[0], semana[1], mes, valor))

    # 2ª passada: a segunda-feira de cada linha com mês. "Mês" é marcador (o dia 1
    # do mês, rótulo "W..") num bloco em que as datas são quase todas dia 1; num
    # bloco de datas reais (a maioria não cai no dia 1, como o do agrião), o dia 1
    # também é data real (uma segunda-feira que caiu no dia 1)
    dias = Counter(lida.mes.day == 1 for lida in lidas if lida.mes is not None)
    bloco_de_datas_reais = dias[False] > dias[True]
    for lida in lidas:
        if lida.mes is None:
            continue
        marcador = lida.mes.day == 1 and not lida.exige_data and not bloco_de_datas_reais
        if not marcador:
            lida.semana = inicio_da_semana(lida.mes)
            continue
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
            avisar(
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
            erro = ErroCelula(lida.numero, col_semana, mensagem, lida.semana)
            if erro not in resultado.erros:  # o mesmo bloco serve a mais de uma coluna
                resultado.erros.append(erro)
            continue
        anterior = lida
        serie.de = lida.semana if serie.de is None else serie.de
        serie.ate = lida.semana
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
            serie.semanas.append(SemanaLida(lida.semana, arredondado, lida.numero, col_kg))
    return serie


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
