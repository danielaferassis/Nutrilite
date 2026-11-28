// Indicadores de confiabilidade das fontes, calculados a partir do cronograma.
// Regra do projeto: denominador zero → null ("não aplicável"), nunca 0.

import type { Chegada, Origem } from './tipos';

const chaveDe = (c: { origem: Origem; erva: string }) => `${c.origem}|${c.erva}`;

/** Por origem × erva: kg de ervas diferentes não se somam. */
export interface ConfiabilidadeOrigem {
  origem: Origem;
  erva: string;
  /** Previsões semanais com o prazo de entrega (sexta) já passado. */
  previsoes: number;
  kgPrevisto: number;
  kgRecebido: number;
  /** kg recebidos ÷ kg previstos, em %. */
  aderenciaPct: number | null;
  /** Semanas entregues exatamente como previsto ÷ semanas fechadas, em %. */
  cumpridasPct: number | null;
}

const pct = (parte: number, total: number) => (total > 0 ? (100 * parte) / total : null);

/** Semana fechada: o prazo de entrega (sexta) ficou entre `de` e ontem. */
const fechada = (c: Chegada, de: string, hoje: string) =>
  !!c.prazo_entrega && !!c.kg_previsto && c.prazo_entrega >= de && c.prazo_entrega < hoje;

/**
 * Só semanas fechadas: a semana em andamento ainda pode receber entregas e
 * distorceria os números. Chegada não prevista fica fora (não tem previsto
 * para comparar).
 */
export function confiabilidadePorOrigem(chegadas: Chegada[], de: string, hoje: string) {
  const porOrigem = new Map<string, ConfiabilidadeOrigem & { cumpridas: number }>();
  for (const c of chegadas) {
    if (!fechada(c, de, hoje)) continue;
    const chave = chaveDe({ origem: c.origem, erva: c.erva.nome });
    const item = porOrigem.get(chave) ?? {
      origem: c.origem, erva: c.erva.nome, previsoes: 0, kgPrevisto: 0, kgRecebido: 0,
      aderenciaPct: null, cumpridasPct: null, cumpridas: 0,
    };
    item.previsoes += 1;
    item.kgPrevisto += Number(c.kg_previsto);
    item.kgRecebido += Number(c.kg_recebido);
    if (c.situacao === 'cumprida') item.cumpridas += 1;
    porOrigem.set(chave, item);
  }
  const ordenados = [...porOrigem.values()].sort((a, b) => chaveDe(a).localeCompare(chaveDe(b)));
  return ordenados.map(({ cumpridas, ...item }) => ({
    ...item,
    aderenciaPct: pct(item.kgRecebido, item.kgPrevisto),
    cumpridasPct: pct(cumpridas, item.previsoes),
  }));
}

/** Previsões semanais com desvio: recebido diferente do previsto (regra: qualquer diferença). */
export const foraDaPrevisao = (chegadas: Chegada[]) => chegadas.filter((c) => c.situacao === 'fora_da_previsao');
