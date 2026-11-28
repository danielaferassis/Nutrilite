// Formato das respostas da API (backend/app/schemas.py).
// Decimais do banco (kg, horas do cadastro) chegam como texto, ex.: "100.000".
// Valores calculados pelo motor (alocações, KPIs) chegam como número.

export type Estagio = 'fresco' | 'desidratado' | 'moido';
export type Origem = 'fazenda_propria' | 'procompete' | 'pd';
export type StatusPlano = 'rascunho' | 'aprovado' | 'substituido';
export type TipoPendencia = 'param_ausente' | 'capacidade_excedida' | 'atraso' | 'saldo_nao_alocado';

export interface UsuarioResumo {
  id: number;
  nome: string;
}

export interface SessaoAtual {
  usuario: Usuario;
  permissoes: string[];
}

// --- Controle de acesso ---

export interface Funcionalidade {
  id: number;
  codigo: string;
  nome: string;
  descricao: string | null;
  modulo: string | null;
  ativo: boolean;
}

export interface Grupo {
  id: number;
  nome: string;
  descricao: string | null;
  ativo: boolean;
  criado_em: string;
  atualizado_em: string;
  funcionalidades: Funcionalidade[];
}

export interface Usuario {
  id: number;
  nome: string;
  email: string;
  ativo: boolean;
  ultimo_login: string | null;
  criado_em: string;
  atualizado_em: string;
  grupos: { id: number; nome: string }[];
}

export interface Erva {
  id: number;
  codigo: string;
  nome: string;
  ativo: boolean;
  regime_horas_dia: string | null;
  espera_maxima_dias: number | null;
}

export interface Secador {
  id: number;
  codigo: string;
  nome: string;
  /** Texto da coluna "Processo" do Infinity para este secador; null = sem vínculo. */
  codigo_infinity: string | null;
  ativo: boolean;
}

export type StatusImportacao = 'pendente' | 'processando' | 'concluido' | 'erro' | 'cancelado';

/** Arquivo enviado para importação (processado em segundo plano pelo worker). */
export interface Importacao {
  id: number;
  tipo: string;
  nome_arquivo: string;
  tamanho_bytes: number;
  status: StatusImportacao;
  tentativas: number;
  linhas_total: number | null;
  linhas_com_erro: number | null;
  /** Válidas mas não gravadas (ex.: duplicadas). */
  linhas_ignoradas: number | null;
  mensagem_erro: string | null;
  arquivo_disponivel: boolean;
  usuario: UsuarioResumo | null;
  criado_em: string;
  finalizado_em: string | null;
}

export interface ErroImportacao {
  linha: number | null;
  coluna: string | null;
  mensagem: string;
}

/** Percentuais com 1 casa; null = não aplicável. Regras em backend/app/indicadores.py. */
export interface Indicadores {
  horas_disponiveis: number;
  horas_apontadas: number;
  cargas: number;
  /** Sem tempo padrão no cadastro: ficam fora da performance. */
  cargas_sem_padrao: number;
  disponibilidade_pct: number | null;
  performance_pct: number | null;
  /** Sempre null: o Infinity não traz refugo. */
  qualidade_pct: number | null;
  oee_pct: number | null;
  /** Disponibilidade × performance. */
  oee_sem_qualidade_pct: number | null;
  /** Secagem + setup do plano que vale em cada dia (só até hoje). */
  horas_planejadas: number;
  /** Dessas horas, as cumpridas com a erva planejada (até 100% de cada erva). */
  horas_cumpridas: number;
  /** Horas cumpridas ÷ planejadas. */
  aderencia_pct: number | null;
  /** Kg só se comparam dentro da mesma erva. */
  por_erva: AderenciaErva[];
}

export interface AderenciaErva {
  erva: string;
  kg_planejado: number;
  kg_apontado: number;
  /** null = nada planejado da erva. */
  aderencia_pct: number | null;
}

export interface IndicadoresSecagem {
  de: string;
  ate: string;
  total: Indicadores;
  secadores: (Indicadores & { secador: Resumo })[];
  dias: (Indicadores & { dia: string; secador_id: number })[];
  avisos: string[];
}

export interface Capacidade {
  id: number;
  erva_id: number;
  secador_id: number;
  modo: 'continuo' | 'por_carga' | null;
  kg_fresco_por_hora: string | null;
  kg_por_carga: string | null;
  horas_por_carga: string | null;
  setup_inicial_h: string | null;
  setup_final_h: string | null;
  setup_diario_h: string | null;
  setup_dentro_do_regime: boolean | null;
  prioridade: number | null;
}

export interface Rendimento {
  id: number;
  erva_id: number;
  /** Kg de fresco para 1 kg desidratado. */
  fresco_por_desidratado: string | null;
  /** Kg desidratado para 1 kg moído. */
  desidratado_por_moido: string | null;
}

type Resumo = Pick<Erva, 'id' | 'codigo' | 'nome'>;

export interface Demanda {
  id: number;
  erva: Resumo;
  kg: string;
  estagio: Estagio;
  prazo: string;
  reserva_kg: string;
  prioridade: number;
  observacao: string | null;
  criado_por: UsuarioResumo;
}

/** Ajuste do PCP no kg de uma previsão já travada (com motivo). */
export interface AjustePrevisao {
  id: number;
  kg_anterior: string;
  kg_novo: string;
  motivo: string;
  ajustado_por: UsuarioResumo;
  ajustado_em: string;
}

/**
 * Previsão SEMANAL de erva fresca: o produtor promete kg para a semana, sem dia certo.
 * Muda até o domingo anterior; a partir da segunda-feira fica travada (só o PCP ajusta, com motivo).
 */
export interface Previsao {
  id: number;
  erva: Resumo;
  origem: Origem;
  /** Segunda-feira da semana (YYYY-MM-DD). */
  semana: string;
  /** Sexta-feira: último dia para o produtor entregar. */
  prazo_entrega: string;
  kg_fresco: string;
  /** Talhão ou identificação livre do produtor. */
  talhao: string | null;
  observacao: string | null;
  /** Veio da planilha de acompanhamento (a reimportação sincroniza só estas). */
  importada: boolean;
  /** Já tem entrega registrada. */
  recebida: boolean;
  /** A semana já começou. */
  travada: boolean;
  ajustes: AjustePrevisao[];
  criado_por: UsuarioResumo;
}

/** Previsão semanal que a importação da planilha cria, altera ou remove. */
export interface LinhaImportacaoPrevisao {
  semana: string;
  origem: Origem;
  /** kg novo (null ao remover). */
  kg_fresco: string | null;
  /** kg que está no sistema (alterar/remover). */
  kg_atual: string | null;
  previsao_id: number | null;
  /** Linha da planilha (criar/alterar). */
  linha: number | null;
}

/** Prévia (aplicada = false) ou resultado da importação da planilha de acompanhamento. */
export interface ImportacaoPrevisoes {
  aplicada: boolean;
  /** Só as abas visíveis. */
  abas: string[];
  aba: string;
  /** As colunas em amarelo ("PREENCHER") lidas, cada uma com a sua origem (null = falta escolher). */
  colunas: { coluna: string; cabecalho: string; origem: Origem | null }[];
  erva_sugerida_id: number | null;
  /** Erva usada na comparação; null = falta escolher. */
  erva_id: number | null;
  /** Alguma coluna ("In Natura kg") não define a origem: vale a da aba ou a escolhida. */
  origem_necessaria: boolean;
  /** Pelo nome da aba ("Pesquisa" = P&D); null = a aba mistura origens ou não indica. */
  origem_sugerida: Origem | null;
  /** Usada nas colunas sem origem própria; null = falta escolher. */
  origem: Origem | null;
  de: string | null;
  ate: string | null;
  total_kg: string;
  criar: LinhaImportacaoPrevisao[];
  alterar: LinhaImportacaoPrevisao[];
  remover: LinhaImportacaoPrevisao[];
  avisos: string[];
  /** Com erro, nada é gravado. */
  erros: { linha: number | null; coluna: string | null; mensagem: string }[];
}

export interface Bloqueio {
  id: number;
  secador: Resumo;
  inicio: string;
  fim: string;
  motivo: string;
  criado_por: UsuarioResumo;
}

export interface Necessidade {
  demanda_id: string;
  erva: string;
  kg_meta: number;
  estagio_meta: Estagio;
  kg_fresco: number;
  prazo: string;
}

export interface Alocacao {
  secador: string;
  erva: string;
  dia: string;
  kg_fresco: number;
  horas_secagem: number;
  horas_setup: number;
  lote_id: string;
  demanda_id: string | null;
}

export interface Pendencia {
  tipo: TipoPendencia;
  mensagem: string;
  erva: string | null;
  secador: string | null;
  lote_id: string | null;
  demanda_id: string | null;
  kg: number | null;
}

// Valores null = "não aplicável" (denominador zero), nunca 0
export interface Kpis {
  horas_ocupadas?: Record<string, number>;
  horas_disponiveis?: Record<string, number>;
  ocupacao_planejada_pct?: Record<string, number | null>;
  /** Por erva: kg de fresco das demandas com prazo no horizonte que não foram cobertos (soma dos atrasos). */
  nao_atendido_no_prazo_kg?: Record<string, number>;
  /** Por erva: quanto a oferta do horizonte fica abaixo da necessidade (a causa; não somar com o não atendido). */
  falta_de_oferta_kg?: Record<string, number>;
  /** Demandas que vencem depois do fim: o que ainda falta (informativo, não é pendência). */
  a_cobrir_apos_horizonte_kg?: Record<string, number>;
  /** Erva fresca que vence sem secador no horizonte, por erva (0 = sem perda). */
  kg_perdido?: Record<string, number>;
  /** Perda sobre a oferta da erva no horizonte; null = sem oferta. */
  perda_pct?: Record<string, number | null>;
}

export interface ResultadoSimulacao {
  inicio: string;
  fim: string;
  viavel: boolean;
  necessidades: Necessidade[];
  alocacoes: Alocacao[];
  pendencias: Pendencia[];
  kpis: Kpis;
  avisos: string[];
}

export interface PlanoResumo {
  id: number;
  versao: number;
  status: StatusPlano;
  inicio: string;
  fim: string;
  viavel: boolean;
  observacao: string | null;
  criado_por: UsuarioResumo;
  criado_em: string;
  aprovado_por: UsuarioResumo | null;
  aprovado_em: string | null;
}

export interface PlanoDetalhe extends PlanoResumo, ResultadoSimulacao {
  parametros: { dias_operacao: number[] | null; [chave: string]: unknown };
}

/**
 * Situação da previsão da semana: aberta (ainda não começou), em_andamento (até a sexta),
 * cumprida (recebido = previsto), fora_da_previsao (qualquer diferença), nao_prevista (entrega sem previsão).
 */
export type SituacaoChegada = 'aberta' | 'em_andamento' | 'cumprida' | 'fora_da_previsao' | 'nao_prevista';

export interface Recebimento {
  id: number;
  previsao_id: number | null;
  erva: Resumo;
  origem: Origem;
  data_recebimento: string;
  kg_fresco: string;
  observacao: string | null;
  registrado_por: UsuarioResumo;
}

/** A previsão de uma semana e as entregas diárias dela, ou uma chegada não prevista. */
export interface Chegada {
  previsao_id: number | null;
  erva: Resumo;
  origem: Origem;
  /** Segunda-feira; null = chegada não prevista. */
  semana: string | null;
  /** Sexta da semana. */
  prazo_entrega: string | null;
  kg_previsto: string | null;
  recebimentos: Recebimento[];
  kg_recebido: string;
  /** recebido − previsto; null sem previsão ou com a semana aberta e nada recebido. */
  desvio_kg: string | null;
  desvio_pct: number | null;
  situacao: SituacaoChegada;
  /** O PCP ajustou o kg depois de a semana travar. */
  ajustada: boolean;
  talhao: string | null;
}

/** Dias seguidos (inclusivos) em que um plano aprovado vale. */
export interface TrechoVigente {
  plano_id: number;
  versao: number;
  inicio: string;
  fim: string;
}

export interface Cronograma {
  de: string;
  ate: string;
  hoje: string;
  planos: PlanoResumo[];
  /** Em cada dia vale o aprovado mais recente que o cobre. */
  vigencia: TrechoVigente[];
  alocacoes: (Alocacao & { plano_id: number; versao: number })[];
  chegadas: Chegada[];
}
