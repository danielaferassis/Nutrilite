import { describe, expect, it } from 'vitest';

import { confiabilidadePorOrigem } from './indicadores';
import type { Chegada } from './tipos';

// Dados fictícios
// Semana de 30/11: prazo de entrega na sexta 04/12
const chegada = (erva: string, previsto: number, recebido: number, sexta = '2026-12-04'): Chegada => ({
  previsao_id: 1,
  erva: { id: erva === 'Erva A' ? 1 : 2, codigo: erva, nome: erva },
  origem: 'procompete',
  semana: '2026-11-30',
  prazo_entrega: sexta,
  kg_previsto: String(previsto),
  recebimentos: recebido ? [{ data_recebimento: '2026-12-02' } as Chegada['recebimentos'][number]] : [],
  kg_recebido: String(recebido),
  desvio_kg: String(recebido - previsto),
  desvio_pct: null,
  situacao: recebido === previsto ? 'cumprida' : 'fora_da_previsao',
  ajustada: false,
  talhao: null,
});

describe('confiabilidadePorOrigem', () => {
  it('separa por erva: kg de ervas diferentes não se somam', () => {
    const linhas = confiabilidadePorOrigem(
      [chegada('Erva A', 100, 100), chegada('Erva B', 900, 0), chegada('Erva A', 100, 50)],
      '2026-12-01',
      '2026-12-05'
    );

    expect(linhas.map((l) => [l.origem, l.erva, l.kgPrevisto, l.kgRecebido, l.aderenciaPct, l.cumpridasPct])).toEqual([
      ['procompete', 'Erva A', 200, 150, 75, 50],
      ['procompete', 'Erva B', 900, 0, 0, 0],
    ]);
  });

  it('semana que ainda não fechou (sexta não passou) fica de fora', () => {
    expect(confiabilidadePorOrigem([chegada('Erva A', 100, 0, '2026-12-11')], '2026-12-01', '2026-12-05')).toEqual([]);
    expect(confiabilidadePorOrigem([chegada('Erva A', 100, 0, '2026-12-05')], '2026-12-01', '2026-12-05')).toEqual([]);
  });
});
