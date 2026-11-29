"""Importação dos apontamentos de secagem exportados do Infinity (CSV ou .xlsx).

Cada linha do export é uma carga de um secador: processo (secador), data,
produto, lote, quantidade, horário de início e fim e duração. Vira uma linha de
`apontamento_secagem`, base dos indicadores (OEE e aderência ao plano).

- Os nomes de coluna aceitos estão todos em COLUNAS: se o export mudar, é só ali.
- "Processo" é ligado ao secador pelo campo `codigo_infinity` do cadastro; sem
  esse vínculo a linha dá erro (nada é deduzido pelo nome).
- A erva vem de "Produto (Descrição)" ("Agrião Desidratado em Processo",
  "Camomila Desidratada"…): a descrição começa pelo nome (ou código) da erva
  cadastrada. O foco é OEE por erva, então o SKU ("Produto") não é lido.
- Dia do início da carga: com a coluna "Data Início do Processo" preenchida,
  é ela. Sem ela, é deduzido do registro: "Data" e "Hora" são o momento em que
  o formulário foi preenchido, depois do início. Se o início fica mais de
  TOLERANCIA_REGISTRO depois da "Hora", a carga começou na véspera (ex.: Data
  20/10, Hora 00:49, início 21:00 → 19/10 às 21:00). Quando não dá para ter
  certeza (sem "Hora", ou registro mais de LIMITE_REGISTRO depois do início:
  pode ser do mesmo dia ou da véspera), a linha dá erro pedindo a data do
  início. Nada é chutado.
- O comentário é só observação: a fazenda limpa antes de exportar o que não
  deve entrar.
- Duplicidade: o mesmo secador começando uma carga no mesmo horário, repetido
  no arquivo ou já importado antes. A linha repetida é ignorada (não é erro).
- "Funcionário" não é lido: o nome do operador é dado pessoal.
"""

import csv
import logging
from datetime import date, datetime, time, timedelta
from decimal import Decimal, InvalidOperation
from io import StringIO
from pathlib import Path

from openpyxl import load_workbook
from sqlalchemy import select

from app.importacao.contexto import ContextoImportacao, ErroImportacao
from app.models import ApontamentoSecagem, Erva, Secador
from app.texto import normalizar

# campo → nomes aceitos no cabeçalho (comparados sem acento e sem caixa).
# O export real do formulário de secagem (ii9A18) usa os nomes longos: "Quantidade
# Alimentada" é o fresco que entrou na carga ("Quantidade Envasada", o seco, não é lida).
COLUNAS = {
    "processo": ("Processo",),
    "turno": ("Turno",),
    "data": ("Data",),
    "hora_registro": ("Hora",),
    "data_inicio": ("Data Início do Processo", "Data Início", "Data Inicial"),
    "produto": ("Produto (Descrição)",),
    "lote": ("Produto (Lote)", "Lote"),
    "batch": ("Batch-SB", "Batch"),
    "quantidade": ("Quantidade", "Quantidade Alimentada"),
    "temperatura": ("Temperatura", "Temperatura Secador ºC"),
    "hora_inicial": ("Hora Inicial", "Hora Início do Processo"),
    "hora_final": ("Hora Final", "Hora Final do Processo"),
    "duracao": ("Duração", "Duração Processo Secador mn"),
    "observacao": ("Observações", "Observação", "Obs", "Comentário"),
}
OBRIGATORIAS = ("processo", "data", "produto", "quantidade", "hora_inicial", "hora_final")
ROTULO = {campo: nomes[0] for campo, nomes in COLUNAS.items()}

# Folga para quem preenche o formulário um pouco antes de iniciar a carga: só um
# início mais de 1 h depois do preenchimento é lido como "começou na véspera"
TOLERANCIA_REGISTRO = timedelta(hours=1)
# Registro mais de 12 h depois do início: tanto pode ser do mesmo dia quanto da
# véspera (ex.: carga das 09:00 registrada às 22:00, ou às 22:00 do dia seguinte)
LIMITE_REGISTRO = timedelta(hours=12)

# Até onde procurar o cabeçalho numa planilha (pode haver título antes)
LINHAS_CABECALHO = 20

# Precisão e teto das colunas numéricas de apontamento_secagem
# (quantidade_kg Numeric(12,3), duracao_min Numeric(8,2), temperatura Numeric(6,2))
FAIXAS = {
    "quantidade": (Decimal("0.001"), Decimal("999999999.999")),
    "duracao": (Decimal("0.01"), Decimal("999999.99")),
    "temperatura": (Decimal("0.01"), Decimal("9999.99")),
}

log = logging.getLogger(__name__)


# --- Leitura do arquivo -------------------------------------------------------


def _linhas_csv(caminho: Path) -> list[list]:
    bruto = caminho.read_bytes()
    try:
        texto = bruto.decode("utf-8-sig")
    except UnicodeDecodeError:
        texto = bruto.decode("cp1252")  # export do Excel em português
    try:
        delimitador = csv.Sniffer().sniff(texto[:4096], delimiters=";,\t").delimiter
    except csv.Error:
        delimitador = ";"  # padrão do Excel em português
    return list(csv.reader(StringIO(texto), delimiter=delimitador))


def _linhas_xlsx(caminho: Path) -> list[list]:
    try:
        livro = load_workbook(caminho, read_only=True, data_only=True)
    except Exception as erro:
        raise ErroImportacao("Não foi possível abrir a planilha. Envie em .xlsx ou .csv.") from erro
    try:
        return [list(linha) for linha in livro.worksheets[0].iter_rows(values_only=True)]
    finally:
        livro.close()


def _localizar_cabecalho(linhas: list[list]) -> tuple[int, dict[str, int]]:
    """Índice da linha do cabeçalho e a coluna de cada campo conhecido."""
    for i, linha in enumerate(linhas[:LINHAS_CABECALHO]):
        nomes = {normalizar(v): j for j, v in enumerate(linha) if v not in (None, "")}
        if "processo" not in nomes:
            continue
        colunas = {}
        for campo, aceitos in COLUNAS.items():
            for nome in aceitos:
                if normalizar(nome) in nomes:
                    colunas[campo] = nomes[normalizar(nome)]
                    break
        faltando = [ROTULO[c] for c in OBRIGATORIAS if c not in colunas]
        if faltando:
            raise ErroImportacao(f"Faltam colunas no arquivo do Infinity: {', '.join(faltando)}")
        if "hora_registro" not in colunas and "data_inicio" not in colunas:
            raise ErroImportacao(
                "Precisamos saber em que dia cada carga começou: o export do Infinity deve "
                "trazer a coluna 'Hora' (hora do registro) ou 'Data Início do Processo'"
            )
        return i, colunas
    raise ErroImportacao("Não encontrei o cabeçalho do Infinity (coluna 'Processo')")


# --- Conversão das células ----------------------------------------------------


def _data(valor) -> date:
    if isinstance(valor, datetime):
        return valor.date()
    if isinstance(valor, date):
        return valor
    texto = str(valor).strip()
    for formato in ("%d/%m/%Y", "%d/%m/%y", "%Y-%m-%d"):
        try:
            return datetime.strptime(texto, formato).date()
        except ValueError:
            continue
    raise ValueError(f"Data inválida: {valor!r}")


def _hora(valor) -> time:
    if isinstance(valor, datetime):
        return valor.time()
    if isinstance(valor, time):
        return valor
    if isinstance(valor, timedelta):  # alguns exports guardam a hora como duração
        return (datetime.min + valor).time()
    texto = str(valor).strip()
    for formato in ("%H:%M", "%H:%M:%S"):
        try:
            return datetime.strptime(texto, formato).time()
        except ValueError:
            continue
    raise ValueError(f"Hora inválida: {valor!r}")


def _numero(valor) -> Decimal:
    """Número da célula. Com vírgula, lê no formato brasileiro ('1.234,5')."""
    if isinstance(valor, bool):
        raise ValueError(f"Número inválido: {valor!r}")
    if isinstance(valor, (int, float, Decimal)):
        return Decimal(str(valor))
    texto = str(valor).strip().replace(" ", "")
    if "," in texto:
        texto = texto.replace(".", "").replace(",", ".")
    try:
        numero = Decimal(texto)
    except InvalidOperation as erro:
        raise ValueError(f"Número inválido: {valor!r}") from erro
    if not numero.is_finite():  # 'NaN', 'Infinity', float('inf')
        raise ValueError(f"Número inválido: {valor!r}")
    return numero


def _na_faixa(numero: Decimal, campo: str) -> Decimal:
    """Arredonda para a precisão da coluna e confere o teto depois de arredondar."""
    precisao, maximo = FAIXAS[campo]
    arredondado = numero.quantize(precisao)
    if abs(arredondado) > maximo:
        raise ValueError(f"{ROTULO[campo]} grande demais: {numero}")
    return arredondado


def _palavras(texto: object) -> str:
    """Normalizado e com hífen virando espaço: 'Picão-preto ' → 'picao preto'."""
    return " ".join(normalizar(texto).replace("-", " ").split())


def _erva_da_descricao(descricao: str, ervas: dict[str, Erva]) -> Erva | None:
    """Erva cujo nome (ou código) abre a descrição, palavra inteira; o mais longo vence.

    'Agrião Desidratado em Processo' → Agrião. Se dois cadastros empatarem no
    nome mais longo, não escolhe (None vira erro da linha).
    """
    texto = _palavras(descricao)
    achadas = {
        chave: erva for chave, erva in ervas.items()
        if texto == chave or texto.startswith(chave + " ")
    }
    if not achadas:
        return None
    maior = max(len(chave) for chave in achadas)
    candidatas = {erva.id: erva for chave, erva in achadas.items() if len(chave) == maior}
    return next(iter(candidatas.values())) if len(candidatas) == 1 else None


def _horas_txt(intervalo: timedelta) -> str:
    horas, minutos = divmod(int(intervalo.total_seconds() // 60), 60)
    return f"{horas}h{minutos:02d}"


class _ErroCampo(Exception):
    def __init__(self, coluna: str, mensagem: str):
        super().__init__(mensagem)
        self.coluna = coluna


def _texto(valor, tamanho: int) -> str | None:
    if valor in (None, ""):
        return None
    return str(valor).strip()[:tamanho] or None


# --- Importação ---------------------------------------------------------------


def importar_infinity(ctx: ContextoImportacao) -> int:
    if ctx.formato == "csv":
        linhas = _linhas_csv(ctx.arquivo)
    elif ctx.formato == "xlsx":
        linhas = _linhas_xlsx(ctx.arquivo)
    else:
        raise ErroImportacao("O export do Infinity deve vir em .csv ou .xlsx.")
    inicio_dados, colunas = _localizar_cabecalho(linhas)

    secadores = {
        normalizar(s.codigo_infinity): s
        for s in ctx.db.scalars(select(Secador).where(Secador.codigo_infinity.is_not(None)))
    }
    ervas: dict[str, Erva] = {}
    for erva in ctx.db.scalars(select(Erva)):
        ervas.setdefault(_palavras(erva.nome), erva)
        ervas.setdefault(_palavras(erva.codigo), erva)

    def celula(linha: list, campo: str):
        j = colunas.get(campo)
        return linha[j] if j is not None and j < len(linha) else None

    lidos: list[ApontamentoSecagem] = []
    total = 0
    for i in range(inicio_dados + 1, len(linhas)):
        linha = linhas[i]
        numero = i + 1  # como o usuário vê no arquivo
        if not any(v not in (None, "") and str(v).strip() for v in linha):
            continue
        total += 1

        faltando = [ROTULO[c] for c in OBRIGATORIAS if celula(linha, c) in (None, "")]
        if faltando:
            ctx.erro_linha(numero, f"Campo obrigatório vazio: {', '.join(faltando)}", coluna=faltando[0])
            continue

        processo = str(celula(linha, "processo")).strip()
        secador = secadores.get(normalizar(processo))
        if secador is None:
            ctx.erro_linha(
                numero,
                f"Processo {processo!r} não está ligado a nenhum secador: informe o "
                "código do Infinity no cadastro do secador (Matriz de Capacidade)",
                coluna=ROTULO["processo"],
            )
            continue
        produto = str(celula(linha, "produto")).strip()
        erva = _erva_da_descricao(produto, ervas)
        if erva is None:
            ctx.erro_linha(
                numero,
                f"Produto {produto!r} não começa pelo nome de uma erva cadastrada",
                coluna=ROTULO["produto"],
            )
            continue

        def ler(campo: str, conversor):
            valor = celula(linha, campo)
            try:
                return conversor(valor)
            except (ValueError, ArithmeticError) as erro:  # InvalidOperation, OverflowError…
                raise _ErroCampo(ROTULO[campo], str(erro) or f"Valor inválido: {valor!r}") from erro

        try:
            dia = ler("data", _data)
            hora_inicial = ler("hora_inicial", _hora)
            hora_final = ler("hora_final", _hora)
            hora_registro = (
                None if celula(linha, "hora_registro") in (None, "")
                else ler("hora_registro", _hora)
            )
            data_inicio = (
                None if celula(linha, "data_inicio") in (None, "")
                else ler("data_inicio", _data)
            )
            if data_inicio is None and hora_registro is None:
                raise _ErroCampo(
                    ROTULO["hora_registro"],
                    "Sem a Hora do registro não dá para saber em que dia a carga começou: "
                    "preencha a Hora ou a coluna 'Data Início do Processo'",
                )
            try:
                if data_inicio is not None:
                    inicio = datetime.combine(data_inicio, hora_inicial)
                else:
                    registro = datetime.combine(dia, hora_registro)
                    inicio = datetime.combine(dia, hora_inicial)
                    if inicio - registro > TOLERANCIA_REGISTRO:
                        inicio -= timedelta(days=1)  # preenchido depois da meia-noite
                    if registro - inicio > LIMITE_REGISTRO:
                        raise _ErroCampo(
                            ROTULO["data_inicio"],
                            f"Não dá para saber em que dia a carga começou: o registro "
                            f"({registro:%d/%m/%Y %H:%M}) foi feito {_horas_txt(registro - inicio)} depois "
                            f"do início às {hora_inicial:%H:%M}, que pode ser do mesmo dia ou da véspera. "
                            "Precisamos da data do início: preencha a coluna 'Data Início do Processo' nesta linha",
                        )
                dia = inicio.date()
                fim = datetime.combine(dia, hora_final)
                if fim <= inicio:  # carga que passa da meia-noite
                    fim += timedelta(days=1)
            except OverflowError as erro:  # 31/12/9999 virando o dia (ou 01/01/0001 voltando)
                raise _ErroCampo(ROTULO["data"], f"Data inválida: {dia:%d/%m/%Y}") from erro
            quantidade = ler("quantidade", lambda v: _na_faixa(_numero(v), "quantidade"))
            if celula(linha, "duracao") in (None, ""):
                duracao = _na_faixa(Decimal((fim - inicio).total_seconds() / 60), "duracao")
            else:
                duracao = ler("duracao", lambda v: _na_faixa(_numero(v), "duracao"))
            temperatura = (
                None if celula(linha, "temperatura") in (None, "")
                else ler("temperatura", lambda v: _na_faixa(_numero(v), "temperatura"))
            )
        except _ErroCampo as erro:
            ctx.erro_linha(numero, str(erro), coluna=erro.coluna)
            continue
        except Exception:  # não previsto: aponta a linha em vez de derrubar o arquivo
            log.exception("Erro inesperado na linha %s do Infinity", numero)
            ctx.erro_linha(numero, "Não foi possível ler esta linha; confira os valores")
            continue
        if quantidade < 0 or duracao < 0:
            ctx.erro_linha(numero, "Quantidade e duração não podem ser negativas")
            continue

        lidos.append(ApontamentoSecagem(
            importacao_id=ctx.importacao_id,
            secador_id=secador.id,
            erva_id=erva.id,
            data=dia,
            inicio=inicio,
            fim=fim,
            duracao_min=duracao,
            quantidade_kg=quantidade,
            temperatura=temperatura,
            turno=_texto(celula(linha, "turno"), 30),
            lote=_texto(celula(linha, "lote"), 50),
            batch=_texto(celula(linha, "batch"), 50),
            observacao=_texto(celula(linha, "observacao"), 500),
            linha=numero,
        ))

    if total == 0:
        raise ErroImportacao("O arquivo não tem nenhuma linha de apontamento.")
    if ctx.total_erros or not lidos:
        return total  # com erro o worker desfaz tudo: não adianta gravar

    # Duplicidade: mesmo secador e mesmo início, no arquivo ou já importado
    ja_importados = {
        (secador_id, inicio)
        for secador_id, inicio in ctx.db.execute(
            select(ApontamentoSecagem.secador_id, ApontamentoSecagem.inicio).where(
                ApontamentoSecagem.secador_id.in_({a.secador_id for a in lidos}),
                ApontamentoSecagem.inicio >= min(a.inicio for a in lidos),
                ApontamentoSecagem.inicio <= max(a.inicio for a in lidos),
            )
        )
    }
    for apontamento in lidos:
        chave = (apontamento.secador_id, apontamento.inicio)
        if chave in ja_importados:
            ctx.ignorar_linha()
            continue
        ja_importados.add(chave)
        ctx.db.add(apontamento)
    return total
