import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Chegada, Cronograma } from '../tipos';
import CalendarioCronograma, { marcasDeChegada } from './CalendarioCronograma';

// Dados fictícios
const ERVA = { id: 1, codigo: 'ERVA-A', nome: 'Erva A' };

const entrega = (id: number, dia: string, kg: string, previsao_id: number | null = 1) => ({
  id,
  previsao_id,
  erva: ERVA,
  origem: 'procompete' as const,
  data_recebimento: dia,
  kg_fresco: kg,
  observacao: null,
  registrado_por: { id: 1, nome: 'Usuária Teste' },
});

const prevista = (campos: Partial<Chegada>): Chegada => ({
  previsao_id: 1,
  erva: ERVA,
  origem: 'procompete',
  data_prevista: '2026-12-02',
  kg_previsto: '500.000',
  recebimentos: [],
  kg_recebido: '0',
  desvio_kg: null,
  situacao: 'aguardando',
  ...campos,
});

const resumo = (chegadas: Chegada[]) => marcasDeChegada(chegadas).map((m) => [m.dia, m.marca, m.kg]);

describe('marcasDeChegada', () => {
  it('entregue no dia e no kg previstos: uma marca verde no dia', () => {
    expect(resumo([prevista({ recebimentos: [entrega(1, '2026-12-02', '500.000')], kg_recebido: '500.000', desvio_kg: '0.000', situacao: 'recebida' })]))
      .toEqual([['2026-12-02', 'recebida', '500.000']]);
  });

  it('entregue em outro dia: a entrega fica no dia real e o previsto fica tracejado', () => {
    expect(resumo([prevista({ recebimentos: [entrega(1, '2026-12-04', '500.000')], kg_recebido: '500.000', desvio_kg: '0.000', situacao: 'recebida' })]))
      .toEqual([
        ['2026-12-04', 'com_desvio', '500.000'],
        ['2026-12-02', 'previsto_entregue', '500.000'],
      ]);
  });

  it('dividida em duas entregas: uma marca em cada dia, com o kg de cada', () => {
    const c = prevista({
      recebimentos: [entrega(1, '2026-12-02', '300.000'), entrega(2, '2026-12-03', '200.000')],
      kg_recebido: '500.000', desvio_kg: '0.000', situacao: 'recebida',
    });
    expect(resumo([c])).toEqual([
      ['2026-12-02', 'recebida', '300.000'],
      ['2026-12-03', 'com_desvio', '200.000'],
    ]);
  });

  it('no dia, mas com outro kg: âmbar', () => {
    expect(resumo([prevista({ recebimentos: [entrega(1, '2026-12-02', '420.000')], kg_recebido: '420.000', desvio_kg: '-80.000', situacao: 'recebida' })]))
      .toEqual([['2026-12-02', 'com_desvio', '420.000']]);
  });

  it('ainda não recebida fica no dia previsto; passou do dia, atrasada', () => {
    expect(resumo([prevista({}), prevista({ data_prevista: '2026-11-30', situacao: 'atrasada' })])).toEqual([
      ['2026-12-02', 'aguardando', '500.000'],
      ['2026-11-30', 'atrasada', '500.000'],
    ]);
  });

  it('não prevista fica no dia em que chegou', () => {
    const c = prevista({
      previsao_id: null, data_prevista: null, kg_previsto: null,
      recebimentos: [entrega(9, '2026-12-05', '150.000', null)], kg_recebido: '150.000', situacao: 'nao_prevista',
    });
    expect(resumo([c])).toEqual([['2026-12-05', 'nao_prevista', '150.000']]);
  });
});

describe('CalendarioCronograma', () => {
  it('entrega de previsão de fora do período aparece no dia em que chegou', () => {
    // Previsão para 27/11 (fora da tela de dezembro), entregue em 02/12
    const dados: Cronograma = {
      de: '2026-12-01', ate: '2026-12-31', hoje: '2026-12-10', planos: [], vigencia: [], alocacoes: [],
      chegadas: [prevista({
        data_prevista: '2026-11-27', recebimentos: [entrega(1, '2026-12-02', '500.000')],
        kg_recebido: '500.000', desvio_kg: '0.000', situacao: 'recebida',
      })],
    };
    render(<CalendarioCronograma dados={dados} />);

    const marca = screen.getByTitle(/Recebidos 500 kg de Erva A \(500 kg previstos para 27\/11\/2026\): em outro dia/);
    expect(marca).toHaveAttribute('data-marca', 'com_desvio');
    expect(marca.closest('[class*="min-h-28"]')).toHaveTextContent('02/12');
  });
});
