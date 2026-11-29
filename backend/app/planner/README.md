# Motor de planejamento (`app/planner`)

Cruza a demanda com a oferta prevista e a capacidade dos secadores (SCB01, SCB02, SCB03) e gera uma proposta de plano de secagem.

É **lógica pura em Python**: não importa SQLAlchemy nem FastAPI. A API converte os models do banco nos dataclasses de `types.py`, chama `simular()` e persiste o resultado.

```python
from app.planner import simular

resultado = simular(entrada)   # EntradaPlanejamento -> ResultadoPlano
resultado.necessidades         # kg de erva fresca por demanda
resultado.alocacoes            # erva × secador × dia
resultado.pendencias           # PARAM_AUSENTE, CAPACIDADE_EXCEDIDA, ATRASO...
resultado.viavel               # True se não houver pendências
```

## Arquivos

| Arquivo          | Responsabilidade                                                    | Status |
| ---------------- | ------------------------------------------------------------------- | ------ |
| `types.py`       | Contrato de entrada e saída (alterar só em conjunto)                | pronto |
| `conversion.py`  | Demanda (moído/desidratado) → kg de erva fresca                     | pronto |
| `validation.py`  | Parâmetros ausentes → `PARAM_AUSENTE` (nunca preencher valor padrão) | pronto |
| `capacity.py`    | Horas e kg disponíveis por secador/dia                              | pronto |
| `engine.py`      | Orquestra o fluxo, faz a alocação gulosa dia a dia e calcula KPIs   | pronto |

## Regras

- Massa em kg e tempo em horas. Campo `None` = não informado.
- A oferta agrícola não é reagendável: o motor aloca os lotes nas datas em que chegam.
- Lote não secado até `data_chegada + espera_maxima_dias` gera `CAPACIDADE_EXCEDIDA`.
- KPI com denominador zero vale `None` ("não aplicável"), nunca `0`.

## Premissas e parâmetros pendentes

Regras de capacidade adotadas no motor. Valores e premissas ainda **precisam ser validados pelo PCP**.

### Calendário

- `EntradaPlanejamento.dias_operacao`: dias da semana em que a fábrica opera (`0` = segunda … `6` = domingo). Ausente, vazio ou com valor fora de 0–6 → `PARAM_AUSENTE`.
- Um secador está indisponível em dia fora de `dias_operacao` ou coberto por um bloqueio. Bloqueios incluem as datas de início e fim.

### Modo de capacidade (`Capacidade.modo`)

| Modo | Campos exigidos | Kg no dia |
| ---- | --------------- | --------- |
| `CONTINUO` | `kg_fresco_por_hora` | horas úteis × kg/h |
| `POR_CARGA` | `kg_por_carga`, `horas_por_carga` (ambos > 0) | só cargas inteiras × kg por carga |

Os dois modos exigem `setup_inicial_h`, `setup_final_h`, `setup_diario_h` e `setup_dentro_do_regime`. Modo ausente → `PARAM_AUSENTE` (o motor não assume `CONTINUO`).

### Setups da campanha

- Setup inicial no 1º dia da campanha, setup diário em todo dia e setup final no dia em que a campanha encerra.
- Troca de erva no secador: o 1º dia da nova erva soma a limpeza (`setup_final_h`) da erva anterior. Nesse caso a erva anterior não paga a limpeza no seu último dia.
- Campanha de 1 dia paga inicial, diário e final no mesmo dia.

### Horas úteis

- Setup dentro do turno (`setup_dentro_do_regime=True`): `max(0, regime − setup)`.
- Setup fora do turno (`False`): `max(0, min(regime, 24 − setup))`.
- `None` é sempre ausência; `0` e `False` são valores informados.
- Parâmetro ausente → `ParametroAusenteError` (e `PARAM_AUSENTE` na validação), nunca zero.
- Só a erva incompleta sai da simulação: seus lotes e demandas não entram na alocação e as demais ervas seguem. Pendência sem erva (horizonte, dias de operação) interrompe tudo. O plano parcial não pode ser aprovado.
- Rendimento só é exigido de erva com demanda em desidratado ou moído; erva só com oferta ou com demanda em fresco não passa pelo cálculo reverso.

Exemplo (camomila fictícia: 12 h, setups 3/9/1): campanha de 1 dia = 0 h; de 3 dias = 8 + 11 + 2 h; por carga (4 h, 350 kg) num dia intermediário = 2 cargas / 700 kg; setup fora do turno em campanha de 1 dia = 11 h.

### Alocação (`engine._alocar`)

Guloso, dia a dia, do `inicio` ao `fim` do horizonte:

1. Lote com saldo após o vencimento (`data_chegada + espera_maxima_dias`) → `CAPACIDADE_EXCEDIDA`. Lote que vence no último dia do horizonte e sobra também é perda.
2. Enquanto houver secador disponível e erva com saldo disponível no dia:
   - escolhe primeiro a erva **mais urgente**: lote que **vence hoje** (senão vira perda) → menos secadores já usados por ela no dia → vencimento mais próximo → maior prioridade de demanda → maior saldo. A erva que vence hoje pode ocupar todos os secadores capazes; entre as demais, cada uma pega um secador antes de alguma reforçar. Em 2.000 cenários aleatórios, pôr "vence hoje" na frente reduziu a perda total em 2,5% (menor em 148, maior em 29); ordenar só pelo vencimento reduzia 2,8%, mas piorava mais cenários (40) e o atraso em 21.
   - ela vai para o secador livre com **menor `prioridade` cadastrada** na capacidade erva × secador. Sem prioridade (ou em empate), vai para o de **maior capacidade líquida no dia**: os kg que ele consegue secar, já descontados os setups, sem limitar ao saldo do lote. Continuar a campanha sai mais barato que trocar de erva.
   - **Troca de erva no mesmo dia** (PCP, 21/10): se a erva **encerra a campanha** no secador (secou todo o saldo e fez a limpeza) e sobram horas, o secador continua livre no dia, com as horas restantes, e outra erva pode entrar pagando o próprio setup inicial. Campanha que fica aberta (a erva tem lote chegando depois) segura o secador até o dia seguinte.
3. Os kg secos saem dos lotes que vencem primeiro e vão para as demandas ainda no prazo, por maior prioridade e prazo mais próximo. O que sobra fica na alocação sem demanda (`demanda_id=None`).
4. No fim: demanda não coberta até o prazo → `ATRASO`; necessidade maior que a oferta prevista no horizonte → `SALDO_NAO_ALOCADO` (por erva). Os kg ficam só nos `ATRASO` (o efeito, por demanda); o `SALDO_NAO_ALOCADO` é a causa, sem `kg`, e a mensagem diz quanto falta e quais demandas ele explica. As duas só valem para demandas com prazo **até o `fim`**. A demanda que vence depois também recebe kg secos (mesma ordem: prioridade, depois prazo), e o que falta para ela vai para o KPI `a_cobrir_apos_horizonte_kg`, sem pendência: a oferta para ela ainda pode chegar depois do horizonte.

A regra do PCP por código de secador (SCB03 maiores volumes, SCB01 picão, SCB02 menores volumes) **não** está fixa no código. Ela é cadastrada na tabela de capacidade (veja "Prioridade entre secadores" abaixo).

KPIs (`resultado.kpis`):

| Chave | Significado |
| ----- | ----------- |
| `horas_ocupadas` | por secador: horas de secagem + setup planejadas |
| `horas_disponiveis` | por secador: 24 h × dias disponíveis (operação sem bloqueio) |
| `ocupacao_planejada_pct` | por secador: ocupadas ÷ disponíveis × 100; `None` se não há dia disponível |
| `nao_atendido_no_prazo_kg` | por erva: kg de fresco das demandas com prazo até o `fim` não cobertos até o prazo (a soma dos `ATRASO` da erva). Antes se chamava `saldo_nao_alocado_kg`, nome que confundia com a pendência |
| `falta_de_oferta_kg` | por erva, só onde há `SALDO_NAO_ALOCADO`: necessidade com prazo no horizonte − oferta prevista. É a causa de parte dos atrasos: **não somar** com `nao_atendido_no_prazo_kg` |
| `a_cobrir_apos_horizonte_kg` | por erva: o que ainda falta para as demandas que vencem depois do `fim` (informativo; o próximo plano cobre) |
| `kg_perdido` | por erva com oferta: kg de erva fresca dos lotes que vencem sem secador até o `fim` (soma das `CAPACIDADE_EXCEDIDA`); `0` quando nada se perde |
| `perda_pct` | por erva: `kg_perdido` ÷ oferta da erva no horizonte; oferta zero → `None` |

### Prioridade entre secadores (`Capacidade.prioridade`)

- **Padrão (sem prioridade):** a erva vai para o secador com maior capacidade líquida no dia, isto é, os kg que ele consegue secar depois dos setups. A comparação não limita ao saldo: com um lote pequeno que os dois secadores dariam conta, ainda vence o mais rápido, e o mais lento fica livre. Assim o secador mais rápido fica com o volume maior.
- **Com prioridade:** campo opcional por erva × secador, em que o menor valor é o preferido. Quando informado, decide **antes** da capacidade líquida. A capacidade líquida só desempata secadores de mesma prioridade.
- Secador com prioridade informada vence secador sem prioridade.
- `None` significa "sem preferência" e não gera `PARAM_AUSENTE`: a prioridade é opcional por definição, e nenhum valor é inventado.
- A prioridade só define quem recebe a erva primeiro. Se o preferido não dá conta do volume, os outros secadores livres reforçam no mesmo dia. Secador que não seca nada no dia (0 kg) não é escolhido.
- Exemplo da política atual do PCP: picão × SCB01 com `prioridade=1`. "SCB03 para grandes volumes" já é o comportamento padrão quando o SCB03 é o mais rápido; para garantir, é possível cadastrar `prioridade=1` nas ervas de grande volume × SCB03.

### Premissas adotadas provisoriamente na alocação

- **Horas no dia com troca de erva:** cada erva no secador gasta setup + secagem das 24 h do dia. A erva que entra depois usa `min(regime, horas que sobram)`: a camomila (12 h) que entra depois de uma erva que usou 20 h só tem 4 h. A posição no relógio (dia ou noite) não é modelada.
- **A erva que entra no fim do dia pode deixar a campanha aberta** e continuar no dia seguinte (ex.: 1 h de setup + 1 h de secagem no fim da segunda, termina na terça). Efeito colateral conhecido do guloso: essa campanha aberta pode impedir, nos dias seguintes, uma erva que só seca naquele secador e cujo regime não comporta a limpeza da anterior. Em 2.000 cenários aleatórios, a troca no mesmo dia reduziu a perda total em 2,0% (menos perda em 166, igual em 1.830, mais em 4). Testamos a variante "no fim do dia só entra erva que também termina": ela reduziu só 0,2% e ainda piorou 2 cenários, por isso não foi adotada.
- **Campanha sem sucessora:** se não chega mais lote da erva e o saldo cabe no dia junto com a limpeza, a campanha encerra nesse dia e paga o setup final. Se não cabe, a campanha fica aberta e a limpeza só é cobrada se outra erva entrar depois (troca). Nesse caso, a limpeza não aparece nas horas ocupadas do horizonte.
- **Pausa no meio da campanha** (dia sem trabalho, fora de `dias_operacao` ou com bloqueio): a campanha continua aberta e não paga setup inicial de novo nem setup diário nos dias parados.
- **Demanda só recebe kg secos até o prazo.** O que é seco depois não reduz o `ATRASO`.
- **Horizonte:** lotes que chegam depois do `fim` ou vencem antes do `inicio` são ignorados. Lote que ainda tem prazo depois do `fim` não é perda. Demandas que vencem depois do `fim` entram (sem limite de antecedência: o desidratado vale 1 ano, segundo o PCP).
- Carga parcial (por carga) ocupa o tempo de uma carga cheia.
- **Denominador da ocupação:** 24 h de calendário × dias disponíveis do secador. A alternativa seria usar o regime da erva processada (por exemplo, 12 h/dia na camomila). Com 24 h, um secador que só seca camomila chega no máximo a 50% de ocupação, mesmo trabalhando o turno inteiro. Com o regime da erva, ele chegaria a 100%, mas o denominador mudaria conforme a erva, e dias sem erva alocada ficariam sem regime definido.

### Respostas do PCP (21/10/2026)

Só a regra; os valores da tabela oficial **não** entram no repositório (são reais e vão direto para o cadastro).

| Pergunta | Resposta | No sistema |
| --- | --- | --- |
| Contínuo ou por carga? | Por carga, com tempo fixo; tabela erva × secador com kg e horas por carga | Modo `POR_CARGA` (`kg_por_carga`, `horas_por_carga`) |
| Setup dentro do turno? | "Dentro da programação da campanha" | `setup_dentro_do_regime = True` |
| Trocar de erva no mesmo dia? | Sim | Suportado: depois que a erva encerra a campanha, outra entra no que sobra do dia |
| Dividir um lote entre secadores? | Sim, em paralelo quando passa da capacidade de um | Já suportado (reforço no mesmo dia) |
| Dias por semana? | Geralmente 6, depende da oferta | `dias_operacao` em cada simulação |

### Respostas do PCP (Eva, novembro/2026)

| Pergunta | Resposta | No sistema |
| --- | --- | --- |
| A coluna **"Interv"** é parada diária ou intervalo entre cargas? | Uma vez por dia, independente do número de cargas | `setup_diario_h` (já descontado uma vez por dia; o motor não muda) |
| Capacidade pode variar por SKU da mesma matéria-prima? | Os dois SKUs da fibra da tabela são iguais, mas existe outro código da mesma matéria-prima com tempos diferentes (fora da tabela; a Eva vai enviar) | **Em aberto**: hoje a capacidade é por erva. Ver abaixo |
| Limite de antecedência para secar antes da demanda? | Não há: o desidratado tem validade de 1 ano | Reforça a opção B de `docs/propostas/demandas-alem-do-horizonte.md` (sem janela `N`) |

**Capacidade por SKU (aguarda a tabela da Eva).** Se o mesmo fresco pode virar produtos com tempos de secagem diferentes, a capacidade deixa de ser só erva × secador. Antes de mexer no modelo, falta saber: a oferta chega como matéria-prima e o PCP decide o SKU na secagem, ou cada lote já chega destinado a um SKU? No segundo caso, basta cadastrar o código diferente como uma "erva" própria, sem mudar `types.py`.

### Pendentes de definição

- Validar com o PCP as premissas provisórias acima, principalmente a campanha sem sucessora e a pausa no meio da campanha.
- **Pergunta ao PCP:** a ocupação planejada deve usar 24 h de calendário (como hoje) ou o regime da erva como denominador? Se for o regime, qual valor usar nos dias em que o secador fica sem erva?
- Cadastrar os valores oficiais da tabela de capacidade (recebida em 21/10) pela tela Matriz de Capacidade, em produção (permissão `cadastro.gerenciar`). Matriz de trocas (custo de limpeza entre pares de ervas) ainda não recebida.

## Uso pela API (`POST /api/simulacoes`)

`app/simulacao.py` lê o banco e monta a `EntradaPlanejamento`; `app/cadastro.py` converte cada model no dataclass. O resultado volta na resposta e **não é gravado** (salvar e aprovar o plano é a próxima etapa).

```json
{"inicio": "2026-12-01", "fim": "2026-12-07", "dias_operacao": [0, 1, 2, 3, 4]}
```

- `dias_operacao` omitido → `PARAM_AUSENTE` (o dado ainda não tem cadastro; vai no pedido).
- Entram só ervas e secadores ativos, e capacidades em que os dois estão ativos.
- Demandas: as com prazo a partir do `inicio`, inclusive as que vencem depois do `fim` (veja a regra 4 da alocação). Lotes: chegada até o `fim` e a partir de `inicio − maior espera cadastrada` (o motor descarta os vencidos).
- Demanda ou lote de erva inativa não some: vira `PARAM_AUSENTE`.
- Bloqueios (`/api/bloqueios`, tabela `bloqueio_secador`): entram os que tocam o horizonte, de secadores ativos. Datas inclusivas e motivo obrigatório.
- `avisos`: limitações que não viram pendência do motor. Hoje: plano parcial, quando alguma erva ficou de fora por `PARAM_AUSENTE` (as demais foram planejadas com os secadores livres dessa erva).
- **Previsão semanal, entrega diária** (regras em `app/semanas.py`, validadas com o cliente em 28/11/2026): veja a seção "Previsão semanal" abaixo. Cada recebimento entra como lote com data e kg reais (id `R<n>`); chegada não prevista também. Da previsão, só o **saldo** (previsto − recebido) continua esperado, como um lote na **sexta** da semana (id = id da previsão). Passada a sexta, o saldo não é mais esperado.
- "Hoje" (recebimento no futuro, semana travada, saldo ainda esperado) é o dia no fuso da fazenda (`FUSO_FAZENDA`, padrão `America/Fortaleza`), não o do servidor em UTC.

## Previsão semanal (`app/semanas.py`)

O produtor informa quantos kg de erva fresca vai entregar na **semana** (segunda a domingo), sem prometer o dia. O motor (`types.py`) não mudou: a semana vira lotes diários na montagem da entrada (`app/simulacao.py`).

| Regra | No sistema |
| --- | --- |
| A previsão muda até o domingo anterior | `POST`/`PATCH /api/previsoes` só aceitam semana que ainda não começou (`semana` = segunda-feira) |
| Na segunda-feira da semana ela trava | `travada = semana <= hoje`. Não se remove. Só o PCP (`previsao.gerenciar`) muda, só o kg, com `motivo`, gravado em `previsao_ajuste` (quem, quando, de/para) |
| A entrega real é diária | `recebimento`, no dia em que chegou; ligado a uma previsão, precisa cair na semana dela |
| Entrega em outra semana (atraso) | Chegada não prevista na semana em que chegou; a semana prometida fecha com desvio |
| O produtor entrega até a sexta | `DIA_LIMITE_ENTREGA = 4` (regra fixa, combinada com o cliente) |
| Na simulação, o que ainda não chegou | Um lote na sexta com o saldo: pior caso para os prazos, e o pico aparece quando todos entregam no limite. Aviso na simulação explica a premissa |
| Erva que espera menos que a janela (segunda a sexta) | Aviso: uma entrega no começo da semana pode vencer antes do que o plano supõe; registrar o recebimento e simular de novo |
| Desvio | Qualquer diferença entre recebido e previsto (em kg e %). Antes da sexta, faltar ainda não é desvio; receber a mais já é |

Situação da semana no cronograma: `aberta` (não começou), `em_andamento` (até a sexta), `cumprida` (recebido = previsto), `fora_da_previsao` (recebeu a mais, ou recebido ≠ previsto depois da sexta), `nao_prevista` (entrega sem previsão).

Desconto do plano anterior (QA M7): o recebido abate primeiro o que o plano aprovado já mandou secar da previsão; o que sobrar abate o saldo ainda esperado.
- IDs de demanda e lote saem como texto (`"12"`): é o `id` da tabela.

## Importação da planilha de acompanhamento (`/api/previsoes/importacao`)

Hoje o PCP acompanha a produção na planilha "Acompanhamento Produção de Ervas" (.xlsx). Em cada aba de erva, as colunas que os produtores/PCP preenchem estão **em amarelo**, com a nota "PREENCHER ESTA COLUNA" / "PREENCHER COLUNA EM AMARELO". A importação lê **só essas colunas** e transforma cada semana numa previsão semanal (`importada = true`). O sistema substitui a planilha aos poucos; a importação traz o que já está nela sem retrabalho.

| Aba | Coluna(s) em amarelo | Origem |
| --- | --- | --- |
| Agro - Camomila, Pesquisa - Picão, Pesquisa - Salsa | "In Natura kg" (bloco Planejado) | pelo nome da aba ("Agro" = Fazenda Própria, "Pesquisa" = P&D) ou escolhida |
| Agro-Proc - Agrião | "Volume Fazenda" e "Volume ProCompet" (bloco à direita) | pelo cabeçalho: uma previsão por origem |

O "Volume (kg)" do Planejado do agrião (sem amarelo) é o plano antigo e **não** é lido: em dez/2026 ele mostrava 4.015 kg e zeros onde as colunas amarelas trazem 6.200, 5.600, 9.200… kg (QA de 28/11).

- **Leitura** (`app/importacao/planilha_acompanhamento.py`): acha a linha com "Semana"; entre as colunas de kg in natura ("In Natura kg", "Volume (kg)", "Volume Fazenda", "Volume ProCompet"), lê as que têm fundo amarelo (`FFFFFFCC`). Cada coluna usa o "Mês" e a "Semana" do próprio bloco. Sem nenhuma coluna amarela, lê a 1ª "In Natura kg"/"Volume (kg)" e avisa. Só abas visíveis. `-` na célula = nada.
- **Semana → data:** num bloco de datas reais (a maioria das datas de "Mês" não cai no dia 1, como o do agrião), vale a segunda-feira da data, **não** o rótulo: no agrião a coluna "Semana" está uma semana atrás da ISO. Num bloco de marcadores ("Mês" = dia 1 e rótulo `W40`, `W07`, `W53/1`), vale a segunda-feira da semana **ISO** no ano mais perto do mês (a `W1` marcada em dezembro é do ano seguinte). Semana sem "W" usa a data real em "Mês". Linha sem mês herda o ano da vizinha mais próxima, com aviso. Semana repetida, fora da ordem ou longe do mês informado é erro da célula.
- **Prévia** (`POST …/previa`): devolve as colunas lidas (com a origem de cada uma), o que seria criado, alterado e removido, avisos e erros por célula (ex.: `D31: Valor não numérico: '#REF!'`). Não grava nada. Sugere a erva pelo nome da aba; a origem só é pedida quando alguma coluna ("In Natura kg") não a define.
- **Aplicar** (`POST …/importacao`): recalcula e grava tudo numa transação. Com qualquer erro de célula, nada é gravado.
- **Sincronização** (por erva + origem de cada coluna, nas semanas dela, só previsões `importada`): chave = semana. Semana nova → cria; kg diferente → altera; semana que sumiu ou ficou com 0 → remove. Semana **já começada** nunca é criada, alterada nem removida pela planilha (vira aviso: o PCP ajusta com motivo na tela), e erro de célula numa semana travada também vira aviso. Previsões cadastradas na tela nunca são tocadas; se houver alguma nas mesmas semanas, a prévia avisa de possível duplicidade.
- Permissão `previsao.gerenciar` (PCP). Testes com planilhas fictícias montadas no próprio teste: nenhuma planilha real entra no repositório.
- **Dados reais:** a planilha nunca entra no repositório (`.gitignore` cobre `*.xlsx`); os testes montam planilhas fictícias no mesmo layout.

## Plano salvo (`/api/planos`)

`POST /api/planos` recebe o mesmo pedido da simulação (mais `observacao`), roda o motor no servidor e grava o resultado como **rascunho**. O cliente nunca envia o resultado pronto.

- **Rastreabilidade:** `parametros` guarda a `EntradaPlanejamento` inteira em JSON (cadastro, demandas, lotes, dias de operação). Junto ficam `criado_por`, `aprovado_por` e `aprovado_em`.
- **Fotografia:** alocações e pendências guardam códigos e ids como texto, sem FK. Alterar o cadastro depois não muda um plano salvo.
- **Versão:** conta os planos do mesmo horizonte (`inicio`, `fim`): v1, v2, v3…
- **Status:** `rascunho` → `aprovado` (`POST /api/planos/{id}/aprovar`) → `substituido`. Só rascunho pode ser removido.
- **Vigência dia a dia** (`app/vigencia.py`): em cada dia vale o aprovado **mais recente** que cobre aquele dia. Um plano novo só tira de vigor os dias que ele cobre; nos outros dias o anterior continua valendo (ex.: aprovado de 01 a 14 e novo de 08 a 21 → o antigo vale de 01 a 07). O anterior só vira `substituido` quando não sobra nenhum dia em que ele valha, mesmo que isso aconteça pela soma de vários planos novos.
- **Concorrência:** a aprovação trava (`SELECT … FOR UPDATE`) o plano e todos os que se sobrepõem a ele. Duas aprovações sobrepostas ao mesmo tempo acontecem uma depois da outra; deadlock ou espera longa responde 409 ("tente de novo") sem gravar nada.
- Plano com `PARAM_AUSENTE` não pode ser aprovado. Com `ATRASO` ou `SALDO_NAO_ALOCADO` pode: o PCP aprova ciente, e as pendências ficam gravadas.
- `plano.consultar` (Produção) só vê aprovados e substituídos.
- `GET /api/planos?dia=` lista primeiro o aprovado mais recente: é o que vale no dia (o Dashboard usa).

## Cronograma (`GET /api/cronograma?de=&ate=`)

Para o período: linha do tempo dos planos aprovados e substituídos, `vigencia` (trechos de dias seguidos em que cada aprovado vale), as alocações do plano que vale em cada dia e as previsões semanais com as entregas diárias, a situação da semana (veja "Previsão semanal") e o desvio (recebido − previsto, em kg e %). Na tela, aprovar um plano mostra antes quais aprovados ele substitui, se por inteiro ou só em parte dos dias, e se estão em andamento; a linha do tempo destaca os trechos vigentes.

## Apontamentos do Infinity (`/api/importacoes`, tipo `infinity_csv`)

O export do Infinity (CSV ou .xlsx) traz uma linha por **carga** de secador: Processo, Turno, Data, Produto (SKU), Produto (Descrição), Produto (Lote), Batch-SB, Quantidade, Temperatura, Hora Inicial, Hora Final, Duração, Observações. A importação passa pela fila do worker (tudo ou nada) e grava em `apontamento_secagem`, base dos indicadores de OEE e da aderência ao plano.

- **Colunas:** os nomes aceitos estão em `COLUNAS`, em `app/importacao/parsers/infinity.py`. Se o export mudar, o ajuste é só ali. O export real do formulário de secagem (ii9A18) usa nomes longos ("Quantidade Alimentada", "Hora Início do Processo", "Hora Final do Processo", "Duração Processo Secador mn", "Temperatura Secador ºC", "Comentário"), já aceitos. "Quantidade Envasada" (seco) não é lida.
- **Processo → secador:** pelo campo `codigo_infinity` do cadastro do secador (Matriz de Capacidade → editar secador). Sem vínculo, a linha dá erro: nada é deduzido pelo nome.
- **Produto → erva:** pela coluna **"Produto (Descrição)"** (obrigatória; sem ela o arquivo é recusado). A descrição tem de **começar** pelo nome ou código da erva cadastrada, palavra inteira, sem acento/caixa e com hífen valendo espaço: "Agrião Desidratado em Processo" → Agrião. Se dois cadastros casarem, vale o nome mais longo. O SKU ("Produto") não é lido: o foco é OEE por erva, não por código de produto.
- **Dia do início:** o export só traz a hora do início, sem data. Com a coluna opcional **"Data Início do Processo"** preenchida, vale ela. Sem ela, o dia é deduzido do registro: "Data" e "Hora" são o momento em que o formulário foi preenchido, depois do início da carga. Início = Data + Hora Inicial; se ele fica **mais de 1 h depois** da Hora (`TOLERANCIA_REGISTRO`), o formulário foi preenchido depois da meia-noite e a carga começou na **véspera** (Data 20/10, Hora 00:49, início 21:00 → 19/10 às 21:00). A folga de 1 h cobre quem preenche um pouco antes de iniciar.
- **Sem chute:** se não dá para ter certeza do dia, a linha dá **erro** pedindo a "Data Início do Processo" (e, como a importação é tudo ou nada, nada é gravado): sem "Hora" na linha, ou registro feito **mais de 12 h** depois do início (`LIMITE_REGISTRO`: pode ser do mesmo dia ou da véspera). Sem as colunas "Hora" e "Data Início do Processo", o arquivo é recusado. O dia da carga (`data`) é o do início. Fim = mesmo dia + Hora Final; fim antes do início = passou da meia-noite. Sem Duração, ela é calculada pelo horário.
- **Comentário:** guardado como observação, sem efeito. O que não deve entrar a fazenda tira do export antes de importar.
- **Duplicidade:** o mesmo secador começando uma carga no mesmo horário, repetida no arquivo ou já importada. A linha é **ignorada** (não é erro) e contada em `importacao.linhas_ignoradas`.
- **Dado pessoal:** "Funcionário" não é lido nem gravado (não entra nos indicadores). "Hora" é lida só para achar o dia do início, não é gravada.
- **Pedir à fazenda:** que o export do Infinity traga a data do início do processo. Com ela, a dedução e esses erros deixam de existir.
- **A confirmar com a fazenda:** unidade da Quantidade (assumido: kg de erva fresca da carga) e se existe registro de refugo (sem ele, a qualidade do OEE fica "não informada").

## Indicadores da secagem (`GET /api/indicadores/secagem?de=&ate=`)

OEE e aderência ao plano por secador, por dia e da fábrica, com os apontamentos do Infinity (`app/indicadores.py`). Tela: Importação Infinity, painel no topo (também para quem só consulta planos).

| Indicador | Cálculo |
| --- | --- |
| Disponibilidade | horas apontadas ÷ horas disponíveis (24 h por dia sem bloqueio e dentro dos dias de operação do plano que vale no dia; sem plano, o dia conta). Carga que passa da meia-noite tem as horas divididas entre os dias pelo relógio (23:10–01:40 → 50 min + 1h40); contagem, kg, performance e aderência ficam no dia do início |
| Performance | tempo padrão ÷ tempo real das cargas. Padrão: `horas_por_carga` (por carga) ou kg ÷ `kg_fresco_por_hora` (contínuo). Carga sem esse parâmetro fica de fora e é contada em `cargas_sem_padrao` |
| Qualidade | `None` ("não informada"): o Infinity não traz refugo |
| OEE | `None` sem qualidade; `oee_sem_qualidade_pct` = disponibilidade × performance |
| Aderência | kg apontados ÷ kg planejados nas alocações do plano que vale em cada dia |

Denominador zero → `None` ("n/a"), nunca 0%. Secador disponível que não secou nada tem disponibilidade 0% (é um valor real, não ausência). Pendente com a fazenda: validar a fórmula local de OEE e o denominador da disponibilidade (o mesmo da ocupação planejada: 24 h de calendário).

## Testes

```bash
docker compose exec backend pytest tests/planner -v
```

`test_invariantes.py` sorteia 300 cenários (semente fixa) e confere em cada um regras que valem para qualquer plano:

- até 24 h por secador no dia e o regime de cada erva;
- cargas inteiras e vazão;
- nada em dia bloqueado ou sem operação;
- todo lote é seco ou declarado perdido;
- a demanda não recebe além da necessidade nem depois do prazo;
- os KPIs fecham com as alocações, e a perda fecha com as pendências `CAPACIDADE_EXCEDIDA`;
- o resultado é determinístico;
- lote perdido não cede secador a uma erva que podia esperar.

Se um teste falhar, a mensagem traz a semente, e `cenario(semente)` refaz a entrada.

Os valores dos testes (rendimentos 6:1 e 23,3:1, setups da camomila etc.) vêm do relatório da etapa 1 e ainda **não foram validados pelo PCP**.
