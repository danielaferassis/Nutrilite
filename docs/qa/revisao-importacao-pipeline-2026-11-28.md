# Revisão: importações e fluxo fresco → plano → cronograma (28/11/2026)

Branch: `fix/revisao-importacao-pipeline`, criada a partir da `main` em `e4ee21f`.

## Escopo e método

Arquivos usados:

- **Planilha de acompanhamento** ("2026 Acompanhamento Produção de ERVAS"): foco nas colunas **In Natura kg**, que são o que os produtores informam de fato.
- **Export do Infinity** ("planilha-infinity", formulário ii9A18).

Os parsers do sistema rodaram contra os dois arquivos reais, só localmente. Nenhum valor real, nome de produtor, operador ou código de produto entra neste relatório nem no repositório.

Também foram revisados:

- a montagem da entrada (`simulacao.py`);
- o motor (`planner/engine.py`);
- planos, vigência e cronograma;
- recebimentos e previsões;
- indicadores;
- a tela do Plano de Secagem.

Suítes de teste:

- backend: `pytest` com **1.082 passando** (1 teste novo);
- frontend: `tsc` sem erros e Vitest com **78 passando**.

---

## Atualização de 30/11: previsão volta a ser diária

A planilha "Acompanhamento Produção de Ervas" é o **orçamento anual** (promessas do ano), não a previsão de entrega. A previsão de entrega é **diária**. Por isso:

- O modelo semanal descrito abaixo foi desfeito. A migration `9d4b7e2a1c58` desfaz a `f3a8c1d6e940` e leva junto o ajuste com motivo (`previsao_ajuste`), as regras da sexta e as situações da semana. O código de previsões, recebimentos, cronograma e simulação voltou ao que era antes de 28/11.
- A importação de previsões por planilha foi **removida**. As previsões são cadastradas na tela. A planilha deve voltar depois como **fonte de comparação** (orçado × previsto × recebido).
- Ficam do trabalho de 28/11:
  - as correções do Infinity;
  - a divisão das horas na meia-noite (F7);
  - F8 e F9;
  - datas em DD/MM/AAAA e a paginação da lista de previsões.

| Item | Status em 30/11 |
|---|---|
| B1, F1, F3 e F4 | **Sem efeito:** não há mais importação de previsões. |
| F2 (entrega parcial apaga o resto) | **Em aberto de novo** (P9): volta a premissa "o restante não é mais esperado". |

## Status (depois das decisões de 28/11, substituído em 30/11 na parte de previsões)

Decisões do Tales, a partir da conversa com o cliente:

- **Importador:** segue a planilha que o PCP já usa. O sistema vai substituí-la, sem trocar a rotina duas vezes.
- **Previsão:** é por **semana**.
  - O produtor promete kg para a semana, sem dia certo.
  - A previsão muda até o domingo anterior e trava na segunda-feira.
  - Depois de travada, só o PCP ajusta, com motivo.
- **Entrega:** é **diária** e conta para a semana em que acontece. Uma entrega em outra semana é não prevista.
- **Prazo e simulação:**
  - o produtor entrega até a **sexta** (regra fixa no código);
  - na simulação, o que ainda não chegou entra na sexta;
  - passada a sexta, o que falta não é mais esperado.
- **Desvio:** qualquer diferença entre recebido e previsto (em kg e %).
- **Infinity:** fica para depois.

| Item | Status |
|---|---|
| B1 (planilha não importa) | **Resolvido.** Novo leitor `importacao/planilha_acompanhamento.py`: coluna "In Natura kg"/"Volume (kg)", semana ISO pelo mês, data real nas semanas sem "W", linha sem mês deduzida pela vizinha e só abas visíveis. As quatro abas de erva da planilha real leem sem erro. |
| F1 (semana inteira num dia) | **Resolvido**: o saldo vai para a sexta, o prazo de entrega. Há aviso para ervas que esperam menos que a janela de segunda a sexta. |
| F2 (entrega parcial apaga o resto) | **Resolvido**: o saldo (previsto − recebido) continua esperado até a sexta. |
| F3 (manual + importada em dobro) | **Mitigado**: a prévia avisa quando há previsões da tela nas mesmas semanas. |
| F4 (importação apaga previsões de outros) | **Resolvido**: a sincronização só mexe nas previsões que vieram da planilha (`importada`). |
| F5 e F6 (aprovação) | **Em aberto** (P8). |
| I1 (produto → erva) | **Corrigido:** a erva vem de "Produto (Descrição)" (obrigatória). O SKU não é lido. |
| I3 ("Desconsiderar") | **Fora do sistema:** o comentário não é lido como instrução. A fazenda limpa o export antes de importar. |
| I2 (dia da carga) | **Corrigido:** início mais de 1 h depois da "Hora" do registro = começou na véspera. Sem "Hora", ou com o registro mais de 12 h depois do início, a linha dá erro pedindo a "Data Início do Processo" (coluna opcional). Pedir à fazenda que o export traga essa data. |
| F7 (carga dividida entre dois dias) | **Corrigido:** as horas apontadas são divididas entre os dias pelo relógio. Contagem, kg, performance e aderência ficam no dia do início. |
| I4 e I5 | **Adiados.** |
| F8 e F9 | **Corrigidos.** |

Migration `f3a8c1d6e940` (`data_chegada` → `semana`, `importada` e `previsao_ajuste`). Ela foi testada em MySQL 8.4 com upgrade, downgrade e upgrade de novo.

---

## 1. Bloqueadores: os arquivos reais não importam

### B1. A planilha de acompanhamento não está no formato que o importador espera [reproduzido]

O importador (`importacao/programacao_ervas.py`) foi feito para a "Programação Produção Ervas". Esse formato tem uma linha por **dia** (data completa) e uma coluna por **talhão**.

Na planilha de acompanhamento, **todas as abas** falham. As mensagens são "não tem as colunas de talhão" ou "não encontrei a coluna 'Mês'". O layout real é outro:

| Aba | Cabeçalho | Coluna de interesse | Granularidade |
|---|---|---|---|
| Agro - Camomila, Pesquisa - Picão, Pesquisa - Salsa, Fibra (oculta) | linha com `Mês \| Semana \| In Natura kg \| In Natura kg Acc \| Desid KG …` | `In Natura kg` | **semanal** |
| Agro-Proc - Agrião | `Mês \| Semana \| Volume (kg) \| Acumulado (kg) …` (título "2026 Agrião in Natura") | `Volume (kg)` | semanal; a partir de 2027 o formato muda (veja abaixo) |

Inconsistências que qualquer importador dessa planilha precisa tratar:

- **Não há data diária.**
  - "Mês" é o 1º dia do mês, repetido nas 4 ou 5 linhas do mês, e "Semana" é um rótulo (`W40`).
  - O mês nem sempre bate com a semana: há uma semana que começa no fim de agosto marcada como setembro.
- **A numeração das semanas difere entre abas.**
  - Uma aba segue a semana ISO (segunda-feira).
  - Outra está deslocada em uma semana, como o `WEEKNUM` padrão do Excel.
  - Há rótulos `W53/1`, `W07` × `W7` e a sequência pula de `W53/1` para `W2`.
- **Na aba do agrião, as linhas de 2027 mudam de formato:** a data real da segunda-feira fica em "Mês" e a semana vira número inteiro (`2`, sem "W").
- **Linhas sem data:** na salsa, há linhas com kg em "In Natura kg" e "Mês" vazio.
- **Fórmulas com vínculo externo:** na camomila, "In Natura kg" é um `VLOOKUP` para outra pasta de trabalho (`[1]Camomila 2026`). O importador lê o último valor calculado. Se a planilha for salva sem o arquivo vinculado, o valor pode vir desatualizado ou como `#REF!`.
- **Vazios e zeros misturados:** `None` e `0` se alternam. No bloco "Realizado", o vazio às vezes vem como o texto `-`. Há células `#NAME?` e `#DIV/0!` fora da coluna de interesse.
- **A primeira aba do arquivo é oculta** ("Produção de Agrião 2022"). É ela que o importador abre por padrão quando a aba não é informada.
- **Origem:**
  - o nome da aba sugere a origem ("Agro" = Fazenda, "Pesquisa" = P&D, "Agro-Proc" = Fazenda + Procompete);
  - o planejado In Natura é uma coluna só;
  - só o bloco "Realizado" separa "Volume Fazenda" e "Volume ProCompet".
- **A aba "AGRIÃO PROCOMPET" é mensal, por produtor, e tem nomes de pessoas** (dado pessoal). Não deve ir para teste, seed ou repositório.

**Decisão necessária (P1–P3 da seção 5).** Este item é grande demais para corrigir sem alinhar a intenção.

### B2. O export do Infinity não passava do cabeçalho [reproduzido → **corrigido**]

O export real usa nomes longos:

- "Quantidade Alimentada";
- "Hora Início do Processo" e "Hora Final do Processo";
- "Duração Processo Secador mn";
- "Temperatura Secador ºC";
- "Comentário".

O parser só aceitava "Quantidade", "Hora Inicial" etc. e recusava o arquivo inteiro. Os nomes longos entraram em `COLUNAS`, com teste. "Quantidade Envasada" (o seco) **não** é lida.

Depois do cabeçalho, ainda há problemas que dependem de decisão:

| # | Problema | Efeito | Proposta |
|---|---|---|---|
| I1 | **"Produto" traz o código de SKU do produto desidratado.** "Produto (Descrição)" traz "<Erva> Desidratada" ou "… em Processo". Nenhum dos dois bate com o nome ou o código da erva. | Todas as linhas dão erro "não é uma erva cadastrada". A saída hoje é renomear o código da erva para o SKU, o que mistura conceitos. | `codigo_infinity` também na erva (migration, como no secador), ou uma tabela SKU → erva. A segunda conversa com a pergunta "capacidade por SKU" do README. |
| I2 | **"Data" é o dia do registro, não o do início do processo.** Uma carga que começou antes da meia-noite e foi registrada depois dela fica com o início no **dia seguinte**. | Três das 51 linhas da amostra. OEE e aderência saem errados no dia (somem num dia e sobram no outro). | Regra: se "Hora" (registro) < "Hora Início do Processo", o início foi na véspera. Confirmar com a fazenda. |
| I3 | **Linhas com "Desconsiderar…" em "Comentário" entram normalmente.** | Uma delas tem duração de ~24 h e infla as horas apontadas e a disponibilidade. | Ignorar com aviso (`linhas_ignoradas`) ou exigir que a fazenda corrija o export. |
| I4 | Batch repetido no mesmo lote, letras maiúsculas e minúsculas misturadas e lote com ano digitado errado. | Hoje não entra em cálculo. | Só aviso, se algum dia o lote for usado. |
| I5 | Chave de duplicidade = secador + início: uma reexportação com a linha corrigida é ignorada sem aviso (já listado no QA de 17/11). | A correção não entra. | — |

**Oportunidade:** o Infinity traz "Quantidade Envasada" e "Rendimento" (fresco ÷ seco) por carga. Esses dados permitem conferir o `Rendimento.fresco_por_desidratado` cadastrado, que está na lista de valores pendentes de validação.

---

## 2. Fluxo fresco → plano → cronograma

| # | Severidade | Achado | Onde |
|---|---|---|---|
| F1 | **Alta** (depende de P2) | **Uma previsão semanal num dia só.** Se cada linha semanal da planilha virar uma previsão num único dia, o motor recebe a colheita da semana inteira de uma vez. Isso causa `CAPACIDADE_EXCEDIDA` artificial quando a espera é curta, e o cronograma marca "atrasada" já no dia seguinte. | `engine.py` (vencimento por lote), `cronograma.py::_situacao` |
| F2 | **Alta** (depende de P2) | **Recebimento parcial apaga o resto da previsão.** Premissa documentada: com um recebimento, a previsão inteira sai da simulação. Com previsão semanal e várias entregas na semana, a 1ª entrega faz o restante da semana sumir da oferta do próximo plano. | `simulacao.py::montar_entrada` (`~recebimentos.any()`) |
| F3 | Média | **Previsão manual e importada contam em dobro.** A previsão sem talhão (digitada) nunca entra na comparação da importação. Se o PCP digitou a semana e depois importa a planilha, as duas entram na oferta. A prévia não avisa. | `previsoes_importacao.py::_comparar` |
| F4 | Média | **A importação remove previsões de outras pessoas.** Ela apaga previsões com talhão cadastradas por outros usuários, inclusive pela Fonte fornecedora (M16 do QA de 17/11, **ainda aberto**). | `previsoes_importacao.py::_comparar` |
| F5 | Média | **Rascunho antigo aprovado sem conferência** (M15, **ainda aberto**). Dados mudados desde a simulação não são conferidos. O desconto de M7 (`_descontar_ja_planejado`) casa as alocações pelo `lote_id`. Se a previsão foi removida e recriada entre a simulação e a aprovação, o id muda e o mesmo kg vira oferta de novo no plano seguinte. | `routers/planos.py::_aprovar`, `simulacao.py` |
| F6 | Média | **Aprovar um horizonte que já começou reescreve o passado.** Nos dias passados, o plano novo substitui o que vigorou. Isso muda a aderência retroativamente e o desconto "o plano aprovado foi cumprido" de M7. | `vigencia.py`, `routers/planos.py` |
| F7 | Média | **Indicadores agrupam a carga pelo campo `data` do Infinity** (dia do registro, veja I2). A carga que passa da meia-noite fica inteira no dia de início (M6, **ainda aberto**). | `indicadores.py` |
| F8 | Baixa | **Resultado da simulação desatualizado na tela.** Depois de mudar início, fim ou dias, o resultado antigo continuava visível (U4). | `PlanoSecagem.tsx` → **corrigido** |
| F9 | Baixa | **Excluir rascunho enquanto outro usuário o aprova** podia apagar o plano aprovado (M14). | `routers/planos.py::delete_plano` → **corrigido** |

Conferido e correto:

- recebido substitui previsto;
- a previsão recebida fica travada;
- o recebimento herda o que o plano destinou à previsão;
- a vigência é dia a dia;
- o cronograma mostra só o plano que vale em cada dia;
- a chegada atrasada fora do período aparece quando foi recebida dentro dele.

---

## 3. Correções feitas nesta branch (pequenas, sem mudar regra de negócio)

| Arquivo | Mudança |
|---|---|
| `.gitignore` | `*.xlsx`, `*.xlsm`, `*.xls` e `*.csv`. As duas planilhas reais estavam na raiz **sem** estar ignoradas: um `git add .` versionaria dados reais e nomes de produtores. |
| `backend/app/importacao/parsers/infinity.py` | Nomes longos do export real em `COLUNAS` (B2). |
| `backend/tests/test_importacao_infinity.py` | Teste com o cabeçalho do formulário real e valores fictícios. |
| `backend/app/planner/README.md` | Documenta os nomes aceitos. |
| `backend/app/routers/planos.py` | `delete_plano` trava a linha (`FOR UPDATE`) antes de conferir que ainda é rascunho (M14). |
| `frontend/src/components/PlanoSecagem.tsx` | Mudar início, fim ou dias limpa o resultado simulado (U4). O campo Fim ganhou `min={inicio}`. |

Nada foi commitado. As mudanças estão na branch, no working tree.

---

## 4. Itens do QA de 17/11 conferidos agora

- **Corrigidos:** M14 e U4 (nesta branch).
- **Ainda abertos:** M6, M15, M16 e U3.

Os demais não foram reconferidos nesta revisão.

---

## 5. Decisões para o Tales (antes de qualquer mudança maior)

1. **P1. Formato da importação de previsões:**
   - (a) adaptar o importador às abas por erva da planilha de acompanhamento (coluna "In Natura kg", semanal);
   - (b) manter o formato por talhão e pedir à fazenda que preencha esse modelo;
   - (c) oferecer um modelo próprio do sistema (data, erva, origem, kg).

   (a) é o que os produtores já usam, mas herda as inconsistências de B1.
2. **P2. Semana → dias:** como transformar o kg semanal em chegadas diárias? As opções são:
   - repartir em N dias de colheita (a planilha cita "kg/4 dias/sem" e "kg/5 dias/sem");
   - um dia fixo da semana;
   - um lote por semana com janela própria (exigiria mudar `types.py`).

   Essa decisão também resolve F1 e F2.
3. **P3. Semana → data:** as abas não concordam na numeração das semanas. Usar a segunda-feira da semana ISO, aceitar só linhas com data real ou pedir uma coluna de data?
4. **P4. Origem:** deduzir pelo nome da aba ou escolher na tela, como hoje?
5. **P5. Produto do Infinity → erva** (I1): `codigo_infinity` na erva (migration) ou tabela SKU → erva?
6. **P6. Data do Infinity** (I2): aplicar a regra "registro antes do início = começou na véspera"?
7. **P7. Linhas "Desconsiderar"** (I3): ignorar com aviso ou recusar o arquivo?
8. **P8. Aprovação** (F5 e F6):
   - exigir nova simulação se os dados mudaram (hash da entrada);
   - impedir que a aprovação substitua dias que já passaram.
9. **P9. Recebimento parcial** (F2): manter a premissa "o restante não é mais esperado" ou manter o saldo previsto até o fim da janela da previsão?
